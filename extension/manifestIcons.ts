/**
 * Every icon file the manifest names, in `icons` and in `action.default_icon`
 * (a map or a single path), once each.
 *
 * The build copies exactly these, and the package-gate tests stage exactly
 * these, so adding a size to `manifest.json` is the only edit a new icon needs.
 * Two hand-written lists beside the manifest were a third and fourth place to
 * forget it.
 */
export function manifestIconFiles(manifest: unknown): string[] {
  const m = manifest as { icons?: unknown; action?: { default_icon?: unknown } } | null;
  const out = new Set<string>();
  const add = (value: unknown, field: string) => {
    if (value === undefined) return;
    if (typeof value === "string") {
      out.add(value);
      return;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [size, path] of Object.entries(value)) {
        if (typeof path !== "string") throw new Error(`manifest ${field}["${size}"] is not a path`);
        out.add(path);
      }
      return;
    }
    throw new Error(`manifest ${field} is neither a path nor a size-to-path map`);
  };
  add(m?.icons, "icons");
  add(m?.action?.default_icon, "action.default_icon");
  return [...out];
}
