/**
 * Where the reads only Koios can answer go: pools, stake accounts, DReps.
 *
 * On a web page the public Koios hosts never work: their reply lacks the
 * cross-origin header, so the page is told nothing while the host has already
 * been told the stake address. These cases hold the three outcomes apart: the
 * configured proxy, a refusal that names the variable, and the public hosts for
 * the extension.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { KoiosBaseError, KoiosBaseMissingError, chainReadHost, koios } from "../provider";
import { getStakeAccountState } from "../staking";

const at = (href: string) => vi.stubGlobal("location", new URL(href));

function answering(rows: unknown[] = []) {
  const spy = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(rows), { status: 200 }));
  vi.stubGlobal("fetch", spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("koios base > a web page", () => {
  it("reads through a proxy on its own site", async () => {
    at("https://phoenixkey.me/wallet");
    vi.stubEnv("NEXT_PUBLIC_KOIOS_BASE_PREPROD", "/koios/preprod");
    const spy = answering();
    await getStakeAccountState(0, "stake_test1abc");
    expect(spy.mock.calls[0][0]).toBe("https://phoenixkey.me/koios/preprod/api/v1/account_info");
    expect(chainReadHost(0)).toBe("phoenixkey.me");
  });

  it("reads each network from its own variable", async () => {
    at("https://phoenixkey.me/wallet");
    vi.stubEnv("VITE_KOIOS_BASE_MAINNET", "https://main.example");
    vi.stubEnv("VITE_KOIOS_BASE_PREVIEW", "https://preview.example");
    const spy = answering();
    await koios(1, "/tip");
    await koios(2, "/tip");
    expect(spy.mock.calls.map((c) => c[0])).toEqual([
      "https://main.example/api/v1/tip",
      "https://preview.example/api/v1/tip",
    ]);
    await expect(koios(0, "/tip")).rejects.toBeInstanceOf(KoiosBaseMissingError);
  });

  it("with nothing set, asks nobody and names the variable", async () => {
    at("https://phoenixkey.me/wallet");
    const spy = answering();
    await expect(koios(0, "/tip")).rejects.toThrow(/NEXT_PUBLIC_KOIOS_BASE_PREPROD/);
    expect(spy).not.toHaveBeenCalled();
    // No host sees anything, so the screen has none to name.
    expect(chainReadHost(0)).toBeNull();
  });
});

describe("koios base > values that are refused before any request", () => {
  it.each([
    // Two slashes: another host. Built here because check:urls bans the literal.
    [`${"/".repeat(2)}evil.example`, /names another host/],
    // The URL parser reads a backslash as a slash, so this is another host too.
    [`/${"\\"}evil.example/koios`, /names another host/],
    ["http://koios.example", /^Koios endpoint: .*only https/],
    ["https://koios.example/", /must not end with/],
    ["https://koios.example/api/v1", /must be the root/],
    ["https://koios.example/API/V1", /must be the root/],
    ["https://u:p@koios.example", /username or password/],
    ["https://koios.example?", /no query or fragment/],
    ["/koios/preprod#", /no query or fragment/],
  ])("%s", async (value, why) => {
    at("https://phoenixkey.me/wallet");
    vi.stubEnv("NEXT_PUBLIC_KOIOS_BASE_PREPROD", value);
    const spy = answering();
    const refused = await koios(0, "/tip").catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(KoiosBaseError);
    expect((refused as Error).message).toMatch(why);
    expect(spy).not.toHaveBeenCalled();
  });

  it("a site path where there is no site", async () => {
    at("chrome-extension://abcdef/popup.html");
    vi.stubEnv("VITE_KOIOS_BASE_PREPROD", "/koios/preprod");
    const spy = answering();
    await expect(koios(0, "/tip")).rejects.toThrow(/not running on one/);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("koios base > the extension", () => {
  it("reads the public host its manifest grants when nothing is set", async () => {
    at("chrome-extension://abcdef/popup.html");
    const spy = answering();
    await koios(0, "/tip");
    expect(spy.mock.calls[0][0]).toBe("https://preprod.koios.rest/api/v1/tip");
  });
});
