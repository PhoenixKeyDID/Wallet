/**
 * The grant record the worker checks and the popup's Settings revokes from.
 *
 * Revoking one site must leave every other site's grant where it was: a revoke
 * that rewrote the record from scratch would disconnect sites the user never
 * touched, and one that wrote nothing would leave the site connected while the
 * screen said otherwise.
 */
import { describe, it, expect } from "vitest";
import { grantOrigin, listGrants, readGrants, revokeOrigin, type SessionArea } from "../grants";

/** An in-memory `chrome.storage.session`, deep-copied the way the real one is. */
function memoryArea(): SessionArea & { raw: Record<string, unknown> } {
  const raw: Record<string, unknown> = {};
  const copy = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  return {
    raw,
    get: async (keys) => {
      const names = keys === null ? Object.keys(raw) : Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(names.filter((k) => k in raw).map((k) => [k, copy(raw[k])]));
    },
    set: async (items) => {
      for (const [k, v] of Object.entries(items)) raw[k] = copy(v);
    },
  };
}

describe("grants", () => {
  it("lists nothing before any grant", async () => {
    expect(await listGrants(memoryArea())).toEqual([]);
  });

  it("lists granted origins, sorted", async () => {
    const area = memoryArea();
    await grantOrigin(area, "https://b.example");
    await grantOrigin(area, "https://a.example");
    expect(await listGrants(area)).toEqual(["https://a.example", "https://b.example"]);
  });

  it("revoking one origin leaves every other origin granted", async () => {
    const area = memoryArea();
    await grantOrigin(area, "https://a.example");
    await grantOrigin(area, "https://b.example");
    await grantOrigin(area, "https://c.example");
    await revokeOrigin(area, "https://b.example");
    expect(await listGrants(area)).toEqual(["https://a.example", "https://c.example"]);
    // What the worker checks on each request, read back from storage.
    const record = await readGrants(area);
    expect(record["https://b.example"]).toBeUndefined();
    expect(record["https://a.example"]).toBe(true);
    expect(record["https://c.example"]).toBe(true);
  });

  it("revoking an origin that was never granted changes nothing", async () => {
    const area = memoryArea();
    await grantOrigin(area, "https://a.example");
    await revokeOrigin(area, "https://z.example");
    expect(await listGrants(area)).toEqual(["https://a.example"]);
  });
});
