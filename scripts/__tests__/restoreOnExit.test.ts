/**
 * The mutation runner writes mutants into real source files. Stopped by a
 * signal, it must put them back: before this, only Ctrl-C was meant to, and
 * even that handler never ran while a test run was in progress, because the
 * runner waited in `spawnSync` and Node runs a signal handler only when its
 * event loop is free.
 *
 * Each case starts a real Node process that writes a "mutated" file, registers
 * the restore, and then either sits idle or waits on a child the way the runner
 * waits on vitest; the test sends the signal and reads the file.
 */
import { describe, it, expect, afterEach } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { RESTORE_SIGNALS, RESTORE_FAILED_EXIT } from "../lib/restore-on-exit.mjs";

const MODULE = resolve(__dirname, "../lib/restore-on-exit.mjs");
const RUNNER = resolve(__dirname, "../mutants.mjs");
const ORIGINAL = "export const guard = true;\n";
const MUTATED = "export const guard = false; /* MUT */\n";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Wait = "idle" | "child";
type Outcome = { code: number | null; text: string; ms: number; stderr: string };

function runAndSignal(
  signal: NodeJS.Signals,
  { wait = "idle", group = false, restoreThrows = false, sleepFor = "0" }: {
    wait?: Wait;
    group?: boolean;
    restoreThrows?: boolean;
    sleepFor?: string;
  } = {},
): Promise<Outcome> {
  const dir = mkdtempSync(join(tmpdir(), "restore-on-exit-"));
  dirs.push(dir);
  const file = join(dir, "guarded.ts");
  writeFileSync(file, ORIGINAL);
  const restore = restoreThrows
    ? `() => { throw new Error("disk is read-only"); }`
    : `() => writeFileSync(file, ${JSON.stringify(ORIGINAL)})`;
  // "child": waits on a long child through `runCollected`, as the runner waits
  // on a vitest run. The child is a shell that leaves its `sleep` running in the
  // background, as `npx` leaves vitest's worker forks: ending the shell alone
  // orphans the `sleep`, so only ending the whole run clears it.
  const waitCode =
    wait === "child"
      ? `const r = await runCollected("sh", ["-c", ${JSON.stringify(`sleep ${sleepFor} & wait`)}]);
         console.log("child ended on its own: " + r.status + " " + r.signal);`
      : `setTimeout(() => {}, 60_000);`;
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { writeFileSync } from "node:fs";
       import { restoreOnExit, runCollected } from ${JSON.stringify(MODULE)};
       const file = ${JSON.stringify(file)};
       restoreOnExit(${restore});
       writeFileSync(file, ${JSON.stringify(MUTATED)});
       console.log("ready");
       ${waitCode}`,
    ],
    { stdio: ["ignore", "pipe", "pipe"], detached: group },
  );
  let stderr = "";
  child.stderr.on("data", (b: Buffer) => {
    stderr += b.toString();
  });
  let sentAt = 0;
  return new Promise((done, fail) => {
    child.stdout.on("data", (chunk: Buffer) => {
      if (!chunk.toString().includes("ready")) return;
      // The mutant is on disk before the signal, or the case proves nothing.
      if (readFileSync(file, "utf8") !== MUTATED) return fail(new Error("mutant was not written"));
      const send = () => {
        sentAt = Date.now();
        if (group) process.kill(-child.pid!, signal);
        else child.kill(signal);
      };
      // Let the child reach its wait before the signal lands. Mid-run cases
      // wait until the `sleep` is seen running, or a slow machine could signal
      // before the run starts and the case would pass without testing it.
      if (wait === "idle") return void setTimeout(send, 300);
      const t0 = Date.now();
      const poll = setInterval(() => {
        if (pgrep(sleepFor) !== "") {
          clearInterval(poll);
          setTimeout(send, 100);
        } else if (Date.now() - t0 > 10_000) {
          clearInterval(poll);
          fail(new Error("the test run never started"));
        }
      }, 50);
    });
    child.on("error", fail);
    child.on("exit", (code) =>
      done({ code, text: readFileSync(file, "utf8"), ms: Date.now() - sentAt, stderr }),
    );
  });
}

const EXIT: Record<string, number> = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
// `pgrep` exits 0 with matches, 1 with none, and higher when it could not look.
// The last must not read as "no such process": on macOS under a UTF-8 locale it
// gives up ("illegal byte sequence") as soon as any process on the machine has
// bytes in its arguments that are not valid text. LC_ALL=C has no such bytes.
const pgrepPattern = (pattern: string) => {
  const r = spawnSync("pgrep", ["-f", pattern], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  if (r.status !== 0 && r.status !== 1) throw new Error(`pgrep could not look: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout.trim();
};
const pgrep = (arg: string) => pgrepPattern(`sleep ${arg}`);
// A signal is delivered at once but a process takes a moment to go; allow 1 s.
const sleeping = async (arg: string) => {
  for (let i = 0; i < 20 && pgrep(arg) !== ""; i++) await new Promise((r) => setTimeout(r, 50));
  return pgrep(arg);
};
// A duration no other run uses, so `pgrep` finds this case's child and not a
// leftover from another run of this file.
const uniqueSleep = () => `40.${process.pid}${Math.floor(Math.random() * 1e6)}`;

describe("restoreOnExit", () => {
  it("covers Ctrl-C, kill and a closed terminal", () => {
    expect(RESTORE_SIGNALS).toEqual(["SIGINT", "SIGTERM", "SIGHUP"]);
  });

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    it(`puts the file back on ${signal} and exits as killed by it`, async () => {
      const { code, text } = await runAndSignal(signal);
      expect(text).toBe(ORIGINAL);
      expect(code).toBe(EXIT[signal]);
    });
  }

  it("a kill sent to the runner alone, mid test run, restores at once and ends that run", async () => {
    const sleepFor = uniqueSleep();
    const { code, text, ms } = await runAndSignal("SIGTERM", { wait: "child", sleepFor });
    expect(text).toBe(ORIGINAL);
    expect(code).toBe(EXIT.SIGTERM);
    // Not after the child's 40 s: the handler ran while the runner waited.
    expect(ms).toBeLessThan(10_000);
    expect(await sleeping(sleepFor)).toBe("");
  });

  // The test run has a process group of its own, so the group signal does not
  // reach it: the runner's handler ends it.
  it("a signal to the runner's whole group (a closed terminal), mid test run, restores and ends the run", async () => {
    const sleepFor = uniqueSleep();
    const { code, text, ms } = await runAndSignal("SIGHUP", { wait: "child", group: true, sleepFor });
    expect(text).toBe(ORIGINAL);
    expect(code).toBe(EXIT.SIGHUP);
    expect(ms).toBeLessThan(10_000);
    expect(await sleeping(sleepFor)).toBe("");
  });

  it("a restore that fails says so and does not exit as if it had worked", async () => {
    const { code, text, stderr } = await runAndSignal("SIGTERM", { restoreThrows: true });
    expect(text).toBe(MUTATED);
    expect(code).toBe(RESTORE_FAILED_EXIT);
    expect(code).not.toBe(EXIT.SIGTERM);
    expect(stderr).toContain("could NOT be restored");
    expect(stderr).toContain("disk is read-only");
  });

  it("a test run killed from outside leaves none of its workers behind", async () => {
    // As when `npx` alone is killed while vitest's workers run: the shell is
    // killed, its background `sleep` (the "worker") must not outlive it.
    const sleepFor = uniqueSleep();
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { runCollected } from ${JSON.stringify(MODULE)};
         const r = await runCollected("sh", ["-c", ${JSON.stringify(`sleep ${sleepFor} & wait`)}]);
         console.log(JSON.stringify({ status: r.status, signal: r.signal }));`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    child.stdout.on("data", (b: Buffer) => (out += b.toString()));
    const exited = new Promise<number | null>((done) => child.on("exit", done));
    const t0 = Date.now();
    // Anchored: the parent's own command line holds the same words, so an
    // unanchored look is satisfied before the shell exists.
    const running = () => [`^sh -c sleep ${sleepFor}`, `^sleep ${sleepFor}`].map(pgrepPattern);
    while (running().includes("") && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 50));
    const [shell, worker] = running();
    expect(worker).toMatch(/^\d+$/);
    expect(shell).toMatch(/^\d+$/);
    process.kill(Number(shell), "SIGTERM");
    expect(await exited).toBe(0);
    expect(JSON.parse(out)).toEqual({ status: null, signal: "SIGTERM" });
    expect(await sleeping(sleepFor)).toBe("");
  });

  it("the runner waits on its test runs without blocking the event loop", () => {
    // `spawnSync` is what kept every handler above from running mid-run.
    expect(readFileSync(RUNNER, "utf8")).not.toMatch(/\bspawnSync\s*\(/);
  });
});
