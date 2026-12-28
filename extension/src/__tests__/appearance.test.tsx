// @vitest-environment happy-dom
/**
 * The popup's look: light until the user picks otherwise, whatever the computer
 * is set to, and the pick survives closing the window.
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppearanceCard } from "../../../src/components/wallet/AppearanceCard";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

const look = () => document.documentElement.dataset.theme;
/** A fresh copy of the module is what opening the window again amounts to. */
async function openWindow() {
  vi.resetModules();
  const m = await import("../appearance");
  m.startAppearance();
  return m.appearance;
}

let system: { matches: boolean; change: () => void };
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  const listeners: Array<() => void> = [];
  system = { matches: true, change: () => listeners.forEach((l) => l()) };
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return system.matches;
    },
    addEventListener: (_: string, l: () => void) => listeners.push(l),
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("appearance", () => {
  it("opens light on a computer set to dark", async () => {
    await openWindow();
    expect(look()).toBe("light");
  });

  it("keeps the pick after the window closes", async () => {
    (await openWindow()).choose("dark");
    expect(look()).toBe("dark");
    delete document.documentElement.dataset.theme;
    expect((await openWindow()).read()).toBe("dark");
    expect(look()).toBe("dark");
  });

  it("follows the computer only when told to", async () => {
    const a = await openWindow();
    a.choose("system");
    expect(look()).toBe("dark");
    system.matches = false;
    system.change();
    expect(look()).toBe("light");
    a.choose("light");
    system.matches = true;
    system.change();
    expect(look()).toBe("light");
  });

  it("applies the button pressed in Settings and marks it", async () => {
    const a = await openWindow();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(<AppearanceCard appearance={a} />));
    const pressed = () => host.querySelector('[aria-pressed="true"]')?.textContent;
    expect(pressed()).toBe("popup_appearance_light");
    await act(async () => host.querySelectorAll("button")[1].click());
    expect(pressed()).toBe("popup_appearance_dark");
    expect(look()).toBe("dark");
    await act(async () => root.unmount());
  });

  it("takes on a choice made in the other window, button included", async () => {
    const a = await openWindow();
    a.choose("light");
    const key = localStorage.key(0)!;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(<AppearanceCard appearance={a} />));
    const pressed = () => host.querySelector('[aria-pressed="true"]')?.textContent;
    const fromElsewhere = (k: string | null) => act(async () => void dispatchEvent(new StorageEvent("storage", { key: k })));

    localStorage.setItem(key, "dark");
    await fromElsewhere("something.else");
    expect(look()).toBe("light");
    await fromElsewhere(key);
    expect(look()).toBe("dark");
    expect(pressed()).toBe("popup_appearance_dark");

    // `null` is what clearing the whole store sends.
    localStorage.clear();
    await fromElsewhere(null);
    expect(look()).toBe("light");
    expect(pressed()).toBe("popup_appearance_light");
    await act(async () => root.unmount());
  });
});
