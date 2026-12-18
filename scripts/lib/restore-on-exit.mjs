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
// Each handler restores, then exits with 128 + the signal's number, the code a
// shell reports for a process the signal killed, so a caller still sees that
// the run was stopped rather than finished.
//
// While the runner is blocked in `spawnSync` (a test run), Node only gets to
// the handler once that child returns. A signal sent to the whole process
// group — Ctrl-C, closing the terminal — ends the child as well, so the
// handler runs at once; a signal sent to this process alone runs it when the
// current test run finishes. Either way the tree is restored before exit.
import { constants } from "node:os";

export const RESTORE_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Registers `restore` for every signal in `RESTORE_SIGNALS`. Returns a function
 * that removes the handlers again.
 */
export function restoreOnExit(restore, { exit = (code) => process.exit(code) } = {}) {
  const handlers = RESTORE_SIGNALS.map((signal) => {
    const handler = () => {
      try {
        restore();
      } finally {
        exit(128 + constants.signals[signal]);
      }
    };
    process.on(signal, handler);
    return [signal, handler];
  });
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  };
}
