import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, posix } from "node:path";

/**
 * Every icon file the manifest names, in `icons` and in `action.default_icon`
 * (a map or a single path), once each.
 *
 * The build copies exactly these (`copyManifestIcons`), and the package-gate
 * tests stage exactly these, so adding a size to `manifest.json` is the only edit a new icon needs.
 * Two hand-written lists beside the manifest were a third and fourth place to
 * forget it.
 *
 * A path the package gate would refuse is refused here as well, in the gate's
 * words, so the build stops where the cause is named rather than copying a file
 * from outside `extension/`, or dying inside `copyFileSync` on an empty path.
 * The gate is plain Node and cannot import this file, so it keeps its own copy
 * of the rule; the gate's test runs both over one table of paths.
 */
export function manifestIconFiles(manifest: unknown): string[] {
  const m = manifest as { icons?: unknown; action?: { default_icon?: unknown } } | null;
  const out = new Set<string>();
  const take = (path: string, where: string) => {
    if (path === "") throw new Error(`manifest ${where} is an empty path`);
    const problem = iconPathProblem(path);
    if (problem) throw new Error(`manifest ${where} names "${path}", ${problem}`);
    out.add(path);
  };
  const add = (value: unknown, field: string, allowString: boolean) => {
    // Absent and null both mean "no icon", as they do for the gate.
    if (value === undefined || value === null) return;
    if (allowString && typeof value === "string") {
      take(value, field);
      return;
    }
    if (typeof value === "object" && !Array.isArray(value)) {
      for (const [size, path] of Object.entries(value)) {
        if (typeof path !== "string") throw new Error(`manifest ${field}["${size}"] is not a path`);
        take(path, `${field}["${size}"]`);
      }
      return;
    }
    throw new Error(`manifest ${field} is not a ${allowString ? "path or a " : ""}name-to-path map`);
  };
  // `action.default_icon` may be a single path; `icons` may not.
  add(m?.icons, "icons", false);
  add(m?.action?.default_icon, "action.default_icon", true);
  return [...out];
}

/**
 * Why a non-empty manifest path cannot name a file inside the package, or
 * `null` when it can.
 *
 * Mirrors `packagePathProblem` in `scripts/check-extension-package.mjs`,
 * sentence for sentence.
 */
export function iconPathProblem(path: string): string | null {
  // Chrome reads "/" as the only separator; "icons\\a.png" would be copied as a
  // flat file with a backslash in its name, so the spelling is refused instead.
  if (path.includes("\\")) return 'which uses "\\" — separate folders with "/"';
  const p = path;
  // Chrome happens to strip one leading "/" when it loads a resource, but the
  // path still reads as the root of the disk to every other tool that sees it.
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) {
    return "which starts at the root of the disk — write it relative to the package";
  }
  const norm = posix.normalize(p);
  if (norm === ".." || norm.startsWith("../")) return "which points outside the package";
  if (p.split("/").includes("..")) return 'which climbs through ".." — name the file directly';
  if (norm === "." || norm === "./") return "which is the package itself, not a file";
  return null;
}

/**
 * Copies every icon the manifest names from `fromDir` into `toDir`, at the same
 * relative path, and returns those paths.
 *
 * A path that names a subdirectory (`icons/icon16.png`) gets that directory
 * made first: `copyFileSync` does not, and its raw ENOENT is the error this
 * file exists to replace. A source that is absent, or is a directory, stops the
 * build with the path named.
 */
export function copyManifestIcons(manifest: unknown, fromDir: string, toDir: string): string[] {
  const icons = manifestIconFiles(manifest);
  for (const icon of icons) {
    const from = join(fromDir, icon);
    if (!existsSync(from) || !statSync(from).isFile()) {
      throw new Error(`[phoenix] manifest names icon "${icon}", which is not a file in extension/`);
    }
    const to = join(toDir, icon);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
  return icons;
}
