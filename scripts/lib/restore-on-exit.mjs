// Put the source tree back however a mutation run is stopped.
//
// `scripts/mutants.mjs` writes each mutant into a real source file before it
// runs the tests. A run that ends with a mutant still on disk leaves a
// corrupted working tree that looks like an ordinary edit, and the next commit
// can carry it. A thrown error is covered by the runner's own `finally`; this
// covers the signals that end a process without running `finally`:
//
//   SIGINT  — Ctrl-C in a terminal
//   SIGTERM — `kill`, a CI job being cancelled, a timeout wrapper
//   SIGHUP  — the terminal that started the run is closed
//
// Each handler restores, then stops the test run in progress, then exits with
// 128 + the signal's number, the code a shell reports for a process the signal
// killed, so a caller still sees that the run was stopped rather than finished.
//
// Node runs a signal handler only when its event loop is free. A runner that
// waits in `spawnSync` never frees it, so the handler never ran: a `kill` was
// swallowed for the whole run, and a signal to the whole group killed only the
// test run, which was then graded and followed by the next mutant. So the
// runner waits through `runCollected` below, which leaves the loop free, and
// this module holds the child it started so a handler can end it.
//
// The child is started in a process group of its own and the handler ends the
// whole group: ending only `npx` left vitest's worker forks running as
// orphans, still testing a tree that had just been put back and competing with
// the next run for the machine (measured: three `node (vitest N)` left after a
// SIGTERM, and the next run's baseline came back red).
//
// If restoring fails, the error is printed and the exit code is
// `RESTORE_FAILED_EXIT`: a tree still mutated must not look like one put back.
import { spawn } from "node:child_process";
import { constants } from "node:os";

export const RESTORE_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
export const RESTORE_FAILED_EXIT = 70;

let running = null;

/**
 * Runs `command` without blocking the event loop and collects its output.
 * Resolves with `{ status, signal, stdout, stderr, error }`, the fields
 * `spawnSync` returns. While it runs, a signal handler from `restoreOnExit`
 * ends it.
 */
export function runCollected(command, args, options = {}) {
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let error = null;
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"], detached: true });
    running = child;
    child.stdout.on("data", (b) => out.push(b));
    child.stderr.on("data", (b) => err.push(b));
    child.on("error", (e) => {
      error = e;
    });
    // The run's own process may end while its workers live on — killed from
    // outside, or crashed. End whatever is left of its group, so no run
    // outlives its result. On "exit", not "close": the workers hold the output
    // pipes open, so "close" would wait on the very processes it should end.
    // A group already empty is not an error.
    child.on("exit", () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch (e) {
        if (e?.code !== "ESRCH") error ??= e;
      }
    });
    child.on("close", (status, signal) => {
      if (running === child) running = null;
      resolve({
        status,
        signal,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        error,
      });
    });
  });
}

// Ends the running child's whole process group. A group already gone (the
// signal reached it first) is not an error.
function stopRunning() {
  if (running === null || running.pid === undefined) return;
  try {
    process.kill(-running.pid, "SIGTERM");
  } catch (e) {
    if (e?.code !== "ESRCH") throw e;
  }
}

/**
 * Registers `restore` for every signal in `RESTORE_SIGNALS`. Returns a function
 * that removes the handlers again.
 */
export function restoreOnExit(restore, { exit = (code) => process.exit(code) } = {}) {
  const handlers = RESTORE_SIGNALS.map((signal) => {
    const handler = () => {
      let code = 128 + constants.signals[signal];
      // Restore first, apart from stopping the run: a failure to end the run
      // must not cost the tree. The run sees the original source a moment
      // longer, which grades nothing — this process exits right after.
      try {
        restore();
      } catch (e) {
        console.error(`Stopped by ${signal}, and the source tree could NOT be restored — check \`git status\`:\n  ${e?.stack ?? e}`);
        code = RESTORE_FAILED_EXIT;
      }
      try {
        stopRunning();
      } catch (e) {
        console.error(`Stopped by ${signal}; the test run in progress could not be ended:\n  ${e?.stack ?? e}`);
      }
      exit(code);
    };
    process.on(signal, handler);
    return [signal, handler];
  });
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  };
}
