/**
 * Light, dark, or whatever the computer is set to — chosen in Settings.
 *
 * Light is what a new install shows. The choice is a display preference and
 * nothing else, so it sits in `localStorage`: that read is synchronous, and the
 * wallet's own screens never appear in the wrong colours. (The empty page may:
 * this runs once the bundle has loaded.) The popup and the
 * approval window share the extension's origin, so they share the choice.
 *
 * The stylesheet knows two looks only: `:root` (light) and
 * `:root[data-theme="dark"]`. "System" is resolved here, not there, so the dark
 * colours are written once.
 */
import type { Appearance, AppearanceChoice } from "../../src/components/wallet/AppearanceCard";

const KEY = "phoenix.appearance";
const systemDark = () => globalThis.matchMedia?.("(prefers-color-scheme: dark)");

export function readAppearance(): AppearanceChoice {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === "dark" || saved === "system" ? saved : "light";
  } catch {
    // Storage switched off: the wallet still has to draw.
    return "light";
  }
}

let current: AppearanceChoice = "light";
const watchers = new Set<() => void>();

function paint(): void {
  const dark = current === "dark" || (current === "system" && systemDark()?.matches === true);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

/** Paint the saved choice now, and follow later changes. Call before rendering. */
export function startAppearance(): void {
  current = readAppearance();
  paint();
  systemDark()?.addEventListener("change", paint);
  // The other extension window changed it.
  addEventListener("storage", (e) => {
    if (e.key !== KEY && e.key !== null) return;
    current = readAppearance();
    paint();
    watchers.forEach((w) => w());
  });
}

export const appearance: Appearance = {
  read: () => current,
  subscribe(onChange) {
    watchers.add(onChange);
    return () => watchers.delete(onChange);
  },
  choose(next) {
    current = next;
    paint();
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // Not saved: it holds until this window closes.
    }
    watchers.forEach((w) => w());
  },
};
