/**
 * A web page must not be able to talk itself into being an extension.
 *
 * `chrome.storage.local` is an object. Any script on any page can define one,
 * and until the origin check landed, defining one was enough to (a) take
 * delivery of the encrypted vault and (b) turn off the banner that tells the
 * user an unlocked key is reachable from the page. Both of those are decided
 * by `isExtensionContext()`, so both are pinned here.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { isExtensionContext, vaultStore } from "../storage";

type Mutable = Record<string, unknown>;
const g = globalThis as Mutable;

function withGlobals(protocol: string | undefined, chrome: unknown) {
  const hadLocation = "location" in g;
  const oldLocation = g.location;
  const hadChrome = "chrome" in g;
  const oldChrome = g.chrome;

  if (protocol === undefined) delete g.location;
  else Object.defineProperty(g, "location", { value: { protocol }, configurable: true });
  if (chrome === undefined) delete g.chrome;
  else g.chrome = chrome;

  return () => {
    if (hadLocation) Object.defineProperty(g, "location", { value: oldLocation, configurable: true });
    else delete g.location;
    if (hadChrome) g.chrome = oldChrome;
    else delete g.chrome;
  };
}

const fakeStorage = {
  storage: { local: { get: vi.fn(), set: vi.fn(), remove: vi.fn() } },
};

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

describe("isExtensionContext", () => {
  it("refuses a web page that has defined its own chrome.storage.local", () => {
    restore = withGlobals("https:", fakeStorage);
    expect(isExtensionContext()).toBe(false);
  });

  it("refuses a web page that also fakes chrome.runtime.id", () => {
    restore = withGlobals("https:", { ...fakeStorage, runtime: { id: "aaaabbbbccccdddd" } });
    expect(isExtensionContext()).toBe(false);
  });

  it("refuses http and file pages too", () => {
    for (const proto of ["http:", "file:", "blob:", "data:"]) {
      restore?.();
      restore = withGlobals(proto, fakeStorage);
      expect(isExtensionContext(), proto).toBe(false);
    }
  });

  it("accepts a real extension page", () => {
    restore = withGlobals("chrome-extension:", fakeStorage);
    expect(isExtensionContext()).toBe(true);
  });

  it("accepts Firefox and Safari extension schemes", () => {
    for (const proto of ["moz-extension:", "safari-web-extension:"]) {
      restore?.();
      restore = withGlobals(proto, fakeStorage);
      expect(isExtensionContext(), proto).toBe(true);
    }
  });

  it("is false on an extension scheme with no storage API", () => {
    restore = withGlobals("chrome-extension:", undefined);
    expect(isExtensionContext()).toBe(false);
  });

  it("is false where there is no location at all (server render)", () => {
    restore = withGlobals(undefined, fakeStorage);
    expect(isExtensionContext()).toBe(false);
  });
});

/**
 * Every wallet lives in one record. Two saves that each read it before either
 * wrote would leave only the second one's wallet, and the first one's seed
 * would be gone with it.
 */
describe("two saves at once", () => {
  function slowArea() {
    let data: Record<string, unknown> = {};
    const tick = () => new Promise((r) => setTimeout(r, 1));
    return {
      get: async (key: string) => {
        const seen = structuredClone(data);
        await tick();
        return { [key]: seen[key] };
      },
      set: async (items: Record<string, unknown>) => {
        await tick();
        data = { ...data, ...structuredClone(items) };
      },
      remove: async () => {},
    };
  }
  const record = (id: string) => ({ id, label: id, firstAddress: id, network: 0, createdAt: "" }) as never;
  const ids = async () => (await vaultStore().list()).map((w) => w.id).sort();

  afterEach(() => vi.unstubAllGlobals());

  it("both wallets are kept, and a removal beside a save loses neither", async () => {
    vi.stubGlobal("navigator", undefined);
    restore = withGlobals("chrome-extension:", { storage: { local: slowArea() } });
    await Promise.all([vaultStore().put(record("a")), vaultStore().put(record("b"))]);
    expect(await ids()).toEqual(["a", "b"]);
    await Promise.all([vaultStore().remove("a"), vaultStore().put(record("c"))]);
    expect(await ids()).toEqual(["b", "c"]);
  });

  it("two edits that each add the same wallet: one writes, the other finds it there", async () => {
    vi.stubGlobal("navigator", undefined);
    restore = withGlobals("chrome-extension:", { storage: { local: slowArea() } });
    const add = () => vaultStore().edit("a", (now) => (now ? undefined : record("a")));
    expect(await Promise.all([add(), add()])).toEqual([true, false]);
    expect(await ids()).toEqual(["a"]);
  });

  it("removes a record only while it passes the test", async () => {
    vi.stubGlobal("navigator", undefined);
    restore = withGlobals("chrome-extension:", { storage: { local: slowArea() } });
    await vaultStore().put(record("a"));
    expect(await vaultStore().removeIf("a", () => false)).toBe(false);
    expect(await ids()).toEqual(["a"]);
    expect(await vaultStore().removeIf("a", (now) => now.label === "a")).toBe(true);
    expect(await ids()).toEqual([]);
    expect(await vaultStore().removeIf("a", () => true)).toBe(false);
  });

  it("refuses an edit that turns one wallet into another", async () => {
    vi.stubGlobal("navigator", undefined);
    restore = withGlobals("chrome-extension:", { storage: { local: slowArea() } });
    await expect(vaultStore().edit("a", () => record("b"))).rejects.toThrow(/may not change/);
    expect(await ids()).toEqual([]);
  });

  it("the turn is taken through the browser's lock, which other windows see too", async () => {
    const held: string[] = [];
    const request = async (name: string, write: () => Promise<void>) => {
      held.push(name);
      await write();
    };
    vi.stubGlobal("navigator", { locks: { request } });
    restore = withGlobals("chrome-extension:", { storage: { local: slowArea() } });
    await vaultStore().put(record("a"));
    await vaultStore().remove("a");
    expect(held).toHaveLength(2);
    expect(new Set(held).size).toBe(1);
  });
});
