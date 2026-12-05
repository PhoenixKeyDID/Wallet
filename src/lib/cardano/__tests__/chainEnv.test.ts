/**
 * The build-time endpoint, and the ways it can be wrong without looking wrong.
 *
 * Every case here is one where the wallet still runs and still shows numbers —
 * which is why none of them would be caught by opening the page. A build that
 * reads the wrong chain, or silently reads none, looks exactly like a build that
 * works.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ChainBaseMissingError, chainSourceFromEnv, readBuildEnv } from "../chainEnv";
import { getChainSource, setChainSource, resetChainSources, validateChainSource } from "../chainSource";
import { chainReadHost } from "../provider";

describe("chainSourceFromEnv > nothing set is a normal build, not a failure", () => {
  it("returns null on an empty environment", () => {
    expect(chainSourceFromEnv(0, {})).toBeNull();
  });

  it("treats a blank string as unset, because a shell exports those by accident", () => {
    expect(chainSourceFromEnv(0, { VITE_BLOCKFROST_PROJECT_ID_PREPROD: "   " })).toBeNull();
  });
});

describe("chainSourceFromEnv > each network reads its own variable", () => {
  const env = {
    VITE_BLOCKFROST_PROJECT_ID_MAINNET: "id-main",
    VITE_BLOCKFROST_PROJECT_ID_PREPROD: "id-preprod",
    VITE_BLOCKFROST_PROJECT_ID_PREVIEW: "id-preview",
    VITE_CHAIN_BASE_MAINNET: "https://main.example/api/v0",
    VITE_CHAIN_BASE_PREPROD: "https://preprod.example/api/v0",
    VITE_CHAIN_BASE_PREVIEW: "https://preview.example/api/v0",
  };

  it("mainnet takes the mainnet id and the mainnet base", () => {
    expect(chainSourceFromEnv(1, env)).toEqual({ kind: "blockfrost", base: "https://main.example/api/v0", projectId: "id-main" });
  });

  it("preprod takes the preprod id and the preprod base", () => {
    expect(chainSourceFromEnv(0, env)).toEqual({ kind: "blockfrost", base: "https://preprod.example/api/v0", projectId: "id-preprod" });
  });

  it("preview takes the preview id and the preview base", () => {
    expect(chainSourceFromEnv(2, env)).toEqual({ kind: "blockfrost", base: "https://preview.example/api/v0", projectId: "id-preview" });
  });

  it("a mainnet-only build leaves preprod alone rather than borrowing the key", () => {
    // The failure this blocks is silent: a preprod read answered by a mainnet
    // node returns a confident, entirely wrong balance, not an error.
    expect(
      chainSourceFromEnv(0, { VITE_BLOCKFROST_PROJECT_ID_MAINNET: "id-main", VITE_CHAIN_BASE_MAINNET: "https://main.example/api/v0" }),
    ).toBeNull();
  });
});

/**
 * A key with no base used to resolve to the vendor's own host. That service
 * closes Preview 2026-12-15, Preprod 2026-12-30, Mainnet 2027-01-31; a build
 * keeping the fallback would succeed and then read nothing. Both quiet answers
 * — guessing a host, or returning `null` so the wallet reads Koios instead of
 * the endpoint the operator meant — are refused.
 */
describe("chainSourceFromEnv > a key with no base is refused by name", () => {
  it.each([
    [0, "PREPROD"],
    [1, "MAINNET"],
    [2, "PREVIEW"],
  ] as const)("network %i: throws naming VITE_CHAIN_BASE_%s", (network, net) => {
    let err: unknown;
    try {
      chainSourceFromEnv(network, { [`VITE_BLOCKFROST_PROJECT_ID_${net}`]: "id" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ChainBaseMissingError);
    expect((err as ChainBaseMissingError).baseVariable).toBe(`VITE_CHAIN_BASE_${net}`);
    expect((err as Error).message).toMatch(new RegExp(`VITE_BLOCKFROST_PROJECT_ID_${net} is set but VITE_CHAIN_BASE_${net} is not`));
  });

  it("names Next's variable when the key came in under Next's prefix", () => {
    expect(() => chainSourceFromEnv(0, { NEXT_PUBLIC_BLOCKFROST_PROJECT_ID_PREPROD: "id" })).toThrow(
      /NEXT_PUBLIC_CHAIN_BASE_PREPROD is not/,
    );
  });

  it("the message names no host", () => {
    expect(() => chainSourceFromEnv(0, { VITE_BLOCKFROST_PROJECT_ID_PREPROD: "id" })).toThrow(/^(?![\s\S]*https?:\/\/)/);
  });

  it("this file carries no vendor host to fall back to", () => {
    // The refusal above could be deleted and a fallback re-added in one line;
    // the case that would catch the second half is a read of the source.
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "chainEnv.ts"), "utf8");
    expect(src).not.toMatch(/blockfrost\.io/i);
  });
});

describe("chainSourceFromEnv > both bundlers, one meaning", () => {
  it("reads Next's prefix", () => {
    expect(
      chainSourceFromEnv(0, {
        NEXT_PUBLIC_BLOCKFROST_PROJECT_ID_PREPROD: "id",
        NEXT_PUBLIC_CHAIN_BASE_PREPROD: "https://chain.example/api/v0",
      }),
    ).toMatchObject({ projectId: "id" });
  });

  it("prefers Vite's when a build somehow carries both", () => {
    const src = chainSourceFromEnv(0, {
      VITE_BLOCKFROST_PROJECT_ID_PREPROD: "from-vite",
      NEXT_PUBLIC_BLOCKFROST_PROJECT_ID_PREPROD: "from-next",
      VITE_CHAIN_BASE_PREPROD: "https://chain.example/api/v0",
    });
    expect(src).toMatchObject({ projectId: "from-vite" });
  });
});

describe("chainSourceFromEnv > a base with no key is the self-hosted case", () => {
  it("carries no projectId at all rather than an empty one", () => {
    const src = chainSourceFromEnv(0, { VITE_CHAIN_BASE_PREPROD: "https://chain.example/api/v0" });
    expect(src).toEqual({ kind: "blockfrost", base: "https://chain.example/api/v0" });
    expect(src && "projectId" in src).toBe(false);
  });

  it("a base overrides the vendor host while keeping the key", () => {
    const src = chainSourceFromEnv(0, {
      VITE_CHAIN_BASE_PREPROD: "https://chain.example/api/v0",
      VITE_BLOCKFROST_PROJECT_ID_PREPROD: "id",
    });
    expect(src).toEqual({ kind: "blockfrost", base: "https://chain.example/api/v0", projectId: "id" });
  });
});

describe("readBuildEnv > runs in a browser-shaped world without throwing", () => {
  it("returns an object even where neither bundler inlined anything", () => {
    expect(typeof readBuildEnv()).toBe("object");
  });
});

describe("getChainSource > the build environment is a fallback, never an override", () => {
  beforeEach(() => resetChainSources());
  afterEach(() => {
    resetChainSources();
    vi.unstubAllEnvs();
  });

  it("defaults to Koios when the build was given nothing", () => {
    expect(getChainSource(0)).toEqual({ kind: "koios" });
  });

  it("an explicit setChainSource wins over the build environment", () => {
    vi.stubEnv("VITE_BLOCKFROST_PROJECT_ID_PREPROD", "from-build");
    setChainSource(0, { kind: "blockfrost", base: "https://explicit.example/api/v0" });
    expect(getChainSource(0)).toEqual({ kind: "blockfrost", base: "https://explicit.example/api/v0" });
  });

  it("picks up a build-time endpoint when no host configured one", () => {
    vi.stubEnv("VITE_BLOCKFROST_PROJECT_ID_PREPROD", "from-build");
    vi.stubEnv("VITE_CHAIN_BASE_PREPROD", "https://gateway.example/api/v0");
    expect(getChainSource(0)).toEqual({ kind: "blockfrost", base: "https://gateway.example/api/v0", projectId: "from-build" });
  });

  it("a build-time key with no base is reported, not quietly turned into Koios", () => {
    // The wallet cannot stop the page over a build mistake, so it reads the
    // default — but the console line has to name the variable that is missing,
    // or the operator sees Koios and never learns the key was ignored.
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("VITE_BLOCKFROST_PROJECT_ID_PREPROD", "from-build");
    expect(getChainSource(0)).toEqual({ kind: "koios" });
    expect(spy).toHaveBeenCalledOnce();
    expect(String(spy.mock.calls[0][0])).toMatch(/VITE_CHAIN_BASE_PREPROD is not/);
    spy.mockRestore();
  });

  it("a malformed build value falls back to the default instead of taking the wallet down", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("VITE_CHAIN_BASE_PREPROD", "http://chain.example/api/v0");
    expect(getChainSource(0)).toEqual({ kind: "koios" });
    // And it must say so — a wallet that silently ignores the endpoint its
    // operator configured is the same failure as reading the wrong one.
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});

/**
 * `chainReadHost` is a claim about who sees the user's addresses.
 *
 * It is rendered on the receive screen under a sentence saying whoever runs
 * that host can see the addresses being queried, so somebody reads it and
 * decides whether to paste an address there. A claim like that is worth nothing
 * if it can drift from the endpoint actually in use — and it could: forcing the
 * function to return a constant left all 498 cases green.
 */
describe("chainReadHost > the screen names the host that really receives the query", () => {
  beforeEach(() => resetChainSources());
  afterEach(() => {
    vi.unstubAllEnvs();
    resetChainSources();
  });

  it("names the Koios host for the network on a default build", () => {
    expect(chainReadHost(0)).toBe("preprod.koios.rest");
    expect(chainReadHost(1)).toBe("api.koios.rest");
    expect(chainReadHost(2)).toBe("preview.koios.rest");
  });

  it("names the host a host app configured, not the default", () => {
    setChainSource(0, { kind: "blockfrost", base: "https://chain.example/api/v0" });
    expect(chainReadHost(0)).toBe("chain.example");
  });

  it("names the host compiled in at build time", () => {
    vi.stubEnv("VITE_CHAIN_BASE_PREPROD", "https://my-node.example/api/v0");
    expect(chainReadHost(0)).toBe("my-node.example");
  });

  it("does not let one network's endpoint rename another network's host", () => {
    setChainSource(0, { kind: "blockfrost", base: "https://chain.example/api/v0" });
    expect(chainReadHost(1)).toBe("api.koios.rest");
  });
});

describe("validateChainSource > refuses what fetch would refuse, but legibly", () => {
  it("rejects a base URL carrying credentials", () => {
    // `fetch` throws a TypeError for these, and throws the same TypeError when
    // a server never answers. Letting one through turns a config mistake into
    // "the endpoint is unreachable", which sends the operator to inspect a
    // machine that is answering fine. A key for an endpoint goes in a header.
    expect(() =>
      validateChainSource({ kind: "blockfrost", base: "https://u:p@chain.example/api/v0" }),
    ).toThrow(/username or password/);
    expect(() =>
      validateChainSource({ kind: "blockfrost", base: "https://u@chain.example/api/v0" }),
    ).toThrow(/username or password/);
  });

  it("still accepts the ordinary form", () => {
    expect(() =>
      validateChainSource({ kind: "blockfrost", base: "https://chain.example/api/v0" }),
    ).not.toThrow();
  });
});
