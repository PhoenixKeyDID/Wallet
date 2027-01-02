/**
 * The web-page vault store answers when the browser has KEPT the write, not
 * when it has merely accepted it.
 *
 * A request's `success` fires inside a transaction that can still abort — a
 * full quota is the ordinary case — and the abort comes after. The fake below
 * is the smallest IndexedDB that lets a test choose what the commit does, so
 * each case says which of the two events the store is trusting.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { vaultStore, type StoredWallet } from "../storage";

type Outcome = "complete" | "abort" | "request-error" | "write-error" | "throw";

type FakeReq = {
  result?: unknown;
  error?: unknown;
  onsuccess?: () => void;
  onerror?: () => void;
  addEventListener?: (type: "success", heard: () => void) => void;
};

function fakeIndexedDB(outcome: Outcome) {
  const closed: number[] = [];
  let opened = 0;
  const data = new Map<string, unknown>();
  const indexedDB = {
    open() {
      const id = ++opened;
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore() {},
        close: () => closed.push(id),
        transaction() {
          const t: {
            error: unknown;
            oncomplete?: () => void;
            onabort?: () => void;
            onerror?: (event: { target: FakeReq }) => void;
            abort: () => void;
            objectStore: () => unknown;
          } = {
            error: null,
            abort: () => {
              aborted = true;
              t.onabort?.();
            },
            objectStore: () => ({
              transaction: t,
              put: (w: StoredWallet) => {
                // structured clone runs synchronously inside put()
                if (outcome === "throw") throw new Error("DataCloneError");
                return request(() => (data.set(w.id, w), w.id), outcome === "write-error" || undefined);
              },
              get: (k: string) => request(() => data.get(k)),
              getAll: () => request(() => [...data.values()]),
              delete: (k: string) => request(() => (data.delete(k), undefined)),
            }),
          };
          // A transaction commits once every request made in it has been answered.
          let open = 0;
          let aborted = false;
          const request = (op: () => unknown, fails = outcome === "request-error") => {
            const listeners: (() => void)[] = [];
            const r: FakeReq = { addEventListener: (_type, heard) => listeners.push(heard) };
            open += 1;
            setTimeout(() => {
              if (fails) {
                // Spec order (IndexedDB §5.10 then §5.5): the error event
                // reaches the request and bubbles to the transaction while
                // `transaction.error` is still null; only the abort that
                // follows sets it.
                r.error = new Error("ConstraintError");
                r.onerror?.();
                t.onerror?.({ target: r });
                t.error = r.error;
                t.onabort?.();
                return;
              }
              r.result = op();
              r.onsuccess?.();
              for (const heard of listeners) heard();
              open -= 1;
              if (open > 0 || aborted) return;
              // The commit is a separate, later step.
              setTimeout(() => {
                if (outcome === "abort") {
                  t.error = new Error("QuotaExceededError");
                  t.onabort?.();
                } else {
                  t.oncomplete?.();
                }
              }, 0);
            }, 0);
            return r;
          };
          return t;
        },
      };
      const req: FakeReq & { onupgradeneeded?: () => void } = { result: db };
      setTimeout(() => req.onsuccess?.(), 0);
      return req;
    },
  };
  return { indexedDB, closed, opened: () => opened };
}

const wallet = { id: "w1" } as StoredWallet;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("idb vault store", () => {
  it("a put the browser commits resolves, and the database is closed", async () => {
    const f = fakeIndexedDB("complete");
    vi.stubGlobal("indexedDB", f.indexedDB);
    await expect(vaultStore().put(wallet)).resolves.toBeUndefined();
    expect(f.closed).toEqual([1]);
  });

  it("a put whose commit aborts after the request succeeded rejects", async () => {
    const f = fakeIndexedDB("abort");
    vi.stubGlobal("indexedDB", f.indexedDB);
    await expect(vaultStore().put(wallet)).rejects.toThrow("QuotaExceededError");
    expect(f.closed).toEqual([1]);
  });

  it("a put whose request fails rejects and still closes the database", async () => {
    const f = fakeIndexedDB("request-error");
    vi.stubGlobal("indexedDB", f.indexedDB);
    await expect(vaultStore().put(wallet)).rejects.toThrow("ConstraintError");
    expect(f.closed).toEqual([1]);
  });

  it("a put that throws before any request exists rejects and still closes the database", async () => {
    const f = fakeIndexedDB("throw");
    vi.stubGlobal("indexedDB", f.indexedDB);
    await expect(vaultStore().put(wallet)).rejects.toThrow("DataCloneError");
    expect(f.closed).toEqual([1]);
  });

  it("a read hands out the value read inside the transaction", async () => {
    const f = fakeIndexedDB("complete");
    vi.stubGlobal("indexedDB", f.indexedDB);
    const store = vaultStore();
    await store.put(wallet);
    await expect(store.get("w1")).resolves.toEqual(wallet);
    await expect(store.list()).resolves.toEqual([wallet]);
    expect(f.closed).toEqual([1, 2, 3]);
  });

  it("an edit reads and writes in one transaction, and says whether it wrote", async () => {
    const f = fakeIndexedDB("complete");
    vi.stubGlobal("indexedDB", f.indexedDB);
    const store = vaultStore();
    const ifNew = (label: string) => store.edit("w1", (now) => (now ? undefined : ({ id: "w1", label } as StoredWallet)));
    await expect(ifNew("first")).resolves.toBe(true);
    await expect(ifNew("second")).resolves.toBe(false);
    expect(f.opened()).toBe(2);
    await expect(store.get("w1")).resolves.toMatchObject({ label: "first" });
  });

  it("an edit whose commit aborts rejects", async () => {
    const f = fakeIndexedDB("abort");
    vi.stubGlobal("indexedDB", f.indexedDB);
    await expect(vaultStore().edit("w1", () => wallet)).rejects.toThrow("QuotaExceededError");
  });

  it("an edit whose write is refused says why, not that the read went well", async () => {
    const f = fakeIndexedDB("write-error");
    vi.stubGlobal("indexedDB", f.indexedDB);
    await expect(vaultStore().edit("w1", () => wallet)).rejects.toThrow("ConstraintError");
  });

  it("an edit that turns one wallet into another writes nothing and says why", async () => {
    const f = fakeIndexedDB("complete");
    vi.stubGlobal("indexedDB", f.indexedDB);
    const store = vaultStore();
    await expect(store.edit("w0", () => wallet)).rejects.toThrow(/may not change/);
    await expect(store.list()).resolves.toEqual([]);
  });

  it("a conditional remove looks and removes in one transaction", async () => {
    const f = fakeIndexedDB("complete");
    vi.stubGlobal("indexedDB", f.indexedDB);
    const store = vaultStore();
    await store.put(wallet);
    await expect(store.removeIf("w1", () => false)).resolves.toBe(false);
    await expect(store.get("w1")).resolves.toEqual(wallet);
    await expect(store.removeIf("w1", (now) => now.id === "w1")).resolves.toBe(true);
    await expect(store.get("w1")).resolves.toBeUndefined();
    expect(f.opened()).toBe(5);
  });

  it("a remove whose commit aborts rejects", async () => {
    const f = fakeIndexedDB("abort");
    vi.stubGlobal("indexedDB", f.indexedDB);
    await expect(vaultStore().remove("w1")).rejects.toThrow("QuotaExceededError");
  });
});
