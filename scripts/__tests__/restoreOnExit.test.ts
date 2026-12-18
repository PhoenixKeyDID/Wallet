/**
 * The mutation runner writes mutants into real source files. Stopped by a
 * signal, it must put them back: before this, only Ctrl-C did, and a `kill`,
 * a cancelled CI job or a closed terminal left the last mutant on disk.
 *
 * Each case starts a real Node process that writes a "mutated" file, registers
 * the restore, and waits; the test then sends the signal and reads the file.
 */
import { describe, it, expect, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { RESTORE_SIGNALS } from "../lib/restore-on-exit.mjs";

const MODULE = resolve(__dirname, "../lib/restore-on-exit.mjs");
const ORIGINAL = "export const guard = true;\n";
const MUTATED = "export const guard = false; /* MUT */\n";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function runAndSignal(signal: NodeJS.Signals): Promise<{ code: number | null; text: string }> {
  const dir = mkdtempSync(join(tmpdir(), "restore-on-exit-"));
  dirs.push(dir);
  const file = join(dir, "guarded.ts");
  writeFileSync(file, ORIGINAL);
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { writeFileSync } from "node:fs";
       import { restoreOnExit } from ${JSON.stringify(MODULE)};
       const file = ${JSON.stringify(file)};
       restoreOnExit(() => writeFileSync(file, ${JSON.stringify(ORIGINAL)}));
       writeFileSync(file, ${JSON.stringify(MUTATED)});
       console.log("ready");
       setTimeout(() => {}, 60_000);`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  return new Promise((done, fail) => {
    child.stdout.on("data", (chunk: Buffer) => {
      if (!chunk.toString().includes("ready")) return;
      // The mutant is on disk before the signal, or the case proves nothing.
      if (readFileSync(file, "utf8") !== MUTATED) return fail(new Error("mutant was not written"));
      child.kill(signal);
    });
    child.on("error", fail);
    child.on("exit", (code) => done({ code, text: readFileSync(file, "utf8") }));
  });
}

const EXIT: Record<string, number> = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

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
});
