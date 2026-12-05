/**
 * The grant record the worker checks and the popup's Settings revokes from.
 *
 * Revoking one site must leave every other site's grant where it was: a revoke
 * that rewrote the record from scratch would disconnect sites the user never
 * touched, and one that wrote nothing would leave the site connected while the
 * screen said otherwise.
 *
 * And a revoke and a grant arriving together must both land. The record is one
 * key, so each is a read–modify–write; run side by side, the later write
 * carries the earlier read and puts back what the other one changed.
 */
import { describe, it, expect } from "vitest";
import {
  connectedSitesOver,
  createGrantStore,
  isRevokeGrant,
  listGrants,
  readGrants,
  REVOKE_GRANT,
  revokeThroughWorker,
  watchGrants,
  type SessionArea,
  type StorageEvents,
} from "../grants";

/**
 * An in-memory `chrome.storage.session`, deep-copied the way the real one is.
 * Every call yields to the event loop before it answers, as the real one does
 * — so two read–modify–writes started together do interleave.
 */
function memoryArea(): SessionArea & { raw: Record<string, unknown>; sets: number } {
  const raw: Record<string, unknown> = {};
  const copy = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  const area = {
    raw,
    sets: 0,
    get: async (keys: string | string[] | null) => {
      await tick();
      const names = keys === null ? Object.keys(raw) : Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(names.filter((k) => k in raw).map((k) => [k, copy(raw[k])]));
    },
    set: async (items: Record<string, unknown>) => {
      await tick();
      area.sets += 1;
      for (const [k, v] of Object.entries(items)) raw[k] = copy(v);
    },
  };
  return area;
}

describe("grants", () => {
  it("lists nothing before any grant", async () => {
    expect(await listGrants(memoryArea())).toEqual([]);
  });

  it("lists granted origins, sorted", async () => {
    const area = memoryArea();
    const store = createGrantStore(area);
    await store.grant("https://b.example");
    await store.grant("https://a.example");
    expect(await listGrants(area)).toEqual(["https://a.example", "https://b.example"]);
  });

  it("revoking one origin leaves every other origin granted", async () => {
    const area = memoryArea();
    const store = createGrantStore(area);
    await store.grant("https://a.example");
    await store.grant("https://b.example");
    await store.grant("https://c.example");
    await store.revoke("https://b.example");
    expect(await listGrants(area)).toEqual(["https://a.example", "https://c.example"]);
    // What the worker checks on each request, read back from storage.
    const record = await readGrants(area);
    expect(record["https://b.example"]).toBeUndefined();
    expect(record["https://a.example"]).toBe(true);
    expect(record["https://c.example"]).toBe(true);
  });

  it("revoking an origin that was never granted changes nothing", async () => {
    const area = memoryArea();
    const store = createGrantStore(area);
    await store.grant("https://a.example");
    await store.revoke("https://z.example");
    expect(await listGrants(area)).toEqual(["https://a.example"]);
  });
});

describe("grants: a revoke and a grant at the same moment both land", () => {
  // The user disconnects A in Settings while approving C's `enable` in a
  // wallet window. Before the worker became the only writer, each page read
  // the record, changed its own entry and wrote the whole thing back.
  it("revoke first, grant second: A stays revoked and C is granted", async () => {
    const area = memoryArea();
    const store = createGrantStore(area);
    await store.grant("https://a.example");
    await store.grant("https://b.example");
    await Promise.all([store.revoke("https://a.example"), store.grant("https://c.example")]);
    expect(await listGrants(area)).toEqual(["https://b.example", "https://c.example"]);
  });

  it("grant first, revoke second: C is granted and A stays revoked", async () => {
    const area = memoryArea();
    const store = createGrantStore(area);
    await store.grant("https://a.example");
    await Promise.all([store.grant("https://c.example"), store.revoke("https://a.example")]);
    expect(await listGrants(area)).toEqual(["https://c.example"]);
  });

  it("a read asked for after a revoke sees the revoke", async () => {
    const area = memoryArea();
    const store = createGrantStore(area);
    await store.grant("https://a.example");
    const revoked = store.revoke("https://a.example");
    const seen = await store.read();
    await revoked;
    expect(seen["https://a.example"]).toBeUndefined();
  });

  it("a write that fails reaches its caller and does not stall the next one", async () => {
    const area = memoryArea();
    const store = createGrantStore(area);
    const set = area.set;
    area.set = async () => {
      throw new Error("quota");
    };
    await expect(store.grant("https://a.example")).rejects.toThrow("quota");
    area.set = set;
    await store.grant("https://b.example");
    expect(await listGrants(area)).toEqual(["https://b.example"]);
  });
});

describe("grants: the popup asks the worker, it does not write", () => {
  function runtime(answer: unknown) {
    const sent: unknown[] = [];
    return {
      sent,
      sendMessage: async (m: unknown) => {
        sent.push(m);
        return answer;
      },
    };
  }

  it("Disconnect sends the worker one revoke message and never writes the record", async () => {
    const area = memoryArea();
    await createGrantStore(area).grant("https://a.example");
    const setsBefore = area.sets;
    const rt = runtime({ ok: true });
    await connectedSitesOver(area, rt).revoke("https://a.example");
    expect(rt.sent).toEqual([{ type: REVOKE_GRANT, origin: "https://a.example" }]);
    expect(isRevokeGrant(rt.sent[0])).toBe(true);
    expect(area.sets).toBe(setsBefore);
  });

  for (const answer of [undefined, { ok: false, error: "refused" }, { ok: "yes" }, "ok"]) {
    it(`a worker answer of ${JSON.stringify(answer) ?? "undefined"} is a failed revoke, not a done one`, async () => {
      await expect(revokeThroughWorker(runtime(answer), "https://a.example")).rejects.toThrow(
        /did not revoke https:\/\/a\.example/,
      );
    });
  }

  it("does not take a message of another type, or one with no origin, for a revoke", () => {
    expect(isRevokeGrant({ type: "phoenix.grant", origin: "https://a.example" })).toBe(false);
    expect(isRevokeGrant({ type: REVOKE_GRANT })).toBe(false);
    expect(isRevokeGrant(null)).toBe(false);
  });
});

describe("grants: hearing of a change made elsewhere", () => {
  function events() {
    const listeners = new Set<(c: Record<string, unknown>, a: string) => void>();
    const ev: StorageEvents & { fire(c: Record<string, unknown>, a: string): void; count(): number } = {
      onChanged: {
        addListener: (cb) => void listeners.add(cb),
        removeListener: (cb) => void listeners.delete(cb),
      },
      fire: (c, a) => {
        for (const l of listeners) l(c, a);
      },
      count: () => listeners.size,
    };
    return ev;
  }

  it("calls back for the grant record in session storage only, and stops when told", async () => {
    const ev = events();
    const area = memoryArea();
    let calls = 0;
    const stop = watchGrants(ev, () => (calls += 1));
    // The key itself, read back from what the store writes.
    await createGrantStore(area).grant("https://a.example");
    const key = Object.keys(area.raw)[0]!;
    ev.fire({ [key]: {} }, "session");
    ev.fire({ [key]: {} }, "local");
    ev.fire({ other: {} }, "session");
    expect(calls).toBe(1);
    stop();
    expect(ev.count()).toBe(0);
    ev.fire({ [key]: {} }, "session");
    expect(calls).toBe(1);
  });
});
