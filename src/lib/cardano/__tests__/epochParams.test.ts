/**
 * Protocol parameters on a network with more than 1000 epochs.
 *
 * Preview passed 1000 epochs (1470 on 2026-11-02). Reading the whole
 * `/epoch_params` table came back cut at Koios' 1000-row cap, the truncation
 * guard refused it, and no transaction could be built on that network. The fake
 * below answers the way PostgREST does: an unbounded request gets 1000 rows and
 * a `206`, a bounded one gets exactly what it asked for.
 */
import { fetchExpiryTip } from "@/components/wallet/expiryTip";
import { describe, it, expect, vi, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  clampTipToClock,
  fetchGovDeposit,
  fetchLatestEpochParams,
  fetchProtocolParams,
  fetchTipSlot,
} from "../provider";

const EPOCHS = 1470;
const row = (epoch_no: number) => ({
  epoch_no,
  min_fee_a: 44,
  min_fee_b: 155381,
  key_deposit: "2000000",
  coins_per_utxo_size: "4310",
  collateral_percent: 150,
  price_step: 0.0000721,
  price_mem: 0.0577,
  max_tx_size: 16384,
  max_val_size: "5000",
  min_fee_ref_script_cost_per_byte: 15,
  drep_deposit: epoch_no === EPOCHS - 1 ? "500000000" : "1",
  gov_action_deposit: epoch_no === EPOCHS - 1 ? "100000000000" : "2",
});

const urls: string[] = [];
const postgrest = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (u: string) => {
      urls.push(u);
      const q = new URL(u).searchParams;
      const desc = q.get("order") === "epoch_no.desc";
      const all = Array.from({ length: EPOCHS }, (_, i) => row(desc ? EPOCHS - 1 - i : i));
      const n = Math.min(Number(q.get("limit") ?? 1000), 1000);
      const body = all.slice(0, n);
      return {
        ok: true,
        status: n < EPOCHS && !q.get("limit") ? 206 : 200,
        headers: {
          get: (k: string) =>
            k.toLowerCase() === "content-range" ? `0-${n - 1}/${EPOCHS}` : null,
        },
        json: async () => body,
      };
    }),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  urls.length = 0;
});

describe("epoch params past 1000 epochs", () => {
  it("builds protocol parameters instead of failing on the row cap", async () => {
    postgrest();
    const p = await fetchProtocolParams(2);
    expect(p.minFeeA.toString()).toBe("44");
    expect(urls).toHaveLength(1);
  });

  it("reads the newest epoch, not the first one in the table", async () => {
    postgrest();
    const p = await fetchLatestEpochParams<{ epoch_no: number; drep_deposit: string }>(2);
    expect(p?.epoch_no).toBe(EPOCHS - 1);
    expect(p?.drep_deposit).toBe("500000000");
  });

  it("asks for one row ordered newest first", async () => {
    postgrest();
    await fetchLatestEpochParams(2);
    const q = new URL(urls[0]).searchParams;
    expect(q.get("limit")).toBe("1");
    expect(q.get("order")).toBe("epoch_no.desc");
  });
});

describe("governance deposits past 1000 epochs", () => {
  it.each([
    ["drep_deposit", "500000000"],
    ["gov_action_deposit", "100000000000"],
  ] as const)("%s comes from the newest epoch in one bounded read", async (kind, want) => {
    postgrest();
    const dep = await fetchGovDeposit(2, kind);
    expect(dep?.toString()).toBe(want);
    expect(urls).toHaveLength(1);
    const q = new URL(urls[0]).searchParams;
    expect(q.get("limit")).toBe("1");
    expect(q.get("order")).toBe("epoch_no.desc");
  });
});

// Every caller has to go through `fetchLatestEpochParams`. A component that
// reads `/epoch_params` itself would bring back the full-table read and the
// failure on Preview, and nothing above would notice.
describe("only fetchLatestEpochParams reads /epoch_params", () => {
  const root = resolve(__dirname, "../../../..");
  // Tracked files only: build output (extension/smoke/out, dist-*) bundles
  // provider.ts and would name the endpoint too.
  const tracked = execFileSync("git", ["-C", root, "ls-files", "src", "extension"], {
    encoding: "utf8",
  })
    .split("\n")
    .filter((p) => /\.(ts|tsx|js|mjs)$/.test(p) && !p.includes("__tests__"));

  it("no other source file names the endpoint", () => {
    expect(tracked.length).toBeGreaterThan(50);
    const hits = tracked.filter((p) => readFileSync(join(root, p), "utf8").includes("epoch_params"));
    expect(hits).toEqual(["src/lib/cardano/provider.ts"]);
  });

  it("inside provider.ts, only fetchLatestEpochParams does", () => {
    const src = readFileSync(join(root, "src/lib/cardano/provider.ts"), "utf8");
    const calls = [...src.matchAll(/koios<[^>]*>\(\s*network,\s*"\/epoch_params"/g)];
    expect(calls).toHaveLength(1);
    const owner = src.lastIndexOf("export async function", calls[0].index);
    expect(src.slice(owner, owner + 60)).toContain("fetchLatestEpochParams");
  });
});

const answer = (rows: unknown[]) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => rows,
    })),
  );

describe("a governance deposit no network charges", () => {
  // The deposit is taken from the wallet on the indexer's word alone.
  it.each([
    ["drep_deposit", "5500000000"],
    ["gov_action_deposit", "1100000000000"],
    ["drep_deposit", "-1"],
    ["drep_deposit", "1.5"],
    ["drep_deposit", "abc"],
  ] as const)("%s = %s is refused", async (kind, value) => {
    answer([{ epoch_no: 1, [kind]: value }]);
    await expect(fetchGovDeposit(1, kind)).rejects.toThrow(`implausible ${kind}`);
  });

  it("a missing deposit stays undefined, not zero", async () => {
    answer([{ epoch_no: 1, drep_deposit: null }]);
    expect(await fetchGovDeposit(1, "drep_deposit")).toBeUndefined();
  });
});

describe("the chain tip against this device's clock", () => {
  // Mainnet slot 174_000_000 is 2025-12-09T03:58:11Z.
  const NOW = (174_000_000 + 1_591_566_291) * 1000;

  it("a tip a little ahead of the clock is brought back to it, on every network", () => {
    expect(clampTipToClock(174_000_600, 1, NOW)).toBe(174_000_000);
    // A clock set an hour slow still sends; ten minutes of validity is the least left.
    expect(clampTipToClock(174_003_600, 1, NOW)).toBe(174_000_000);
    expect(clampTipToClock(174_006_600, 1, NOW)).toBe(174_000_000);
    expect(clampTipToClock(700, 0, (100 + 1_655_683_200) * 1000)).toBe(100);
    expect(clampTipToClock(700, 2, (100 + 1_666_656_000) * 1000)).toBe(100);
  });

  it("a tip far ahead of the clock builds nothing: a slow clock would give an expired transaction", () => {
    expect(() => clampTipToClock(174_006_601, 1, NOW)).toThrow("device_clock_behind");
    expect(() => clampTipToClock(174_000_000 + 3 * 3600, 1, NOW)).toThrow("device_clock_behind");
    expect(() => clampTipToClock(9_999_999_999, 0, (100 + 1_655_683_200) * 1000)).toThrow("device_clock_behind");
  });

  it("the refusal reaches the person in their language, and other failures are left alone", async () => {
    answer([{ abs_slot: 9_999_999_999 }]);
    await expect(fetchExpiryTip(1, (k) => `said:${k}`)).rejects.toThrow("said:device_clock_behind");
    answer([]);
    await expect(fetchExpiryTip(1, (k) => `said:${k}`)).rejects.toThrow("Koios returned no tip slot");
  });

  it("a tip at or behind the clock is kept", () => {
    expect(clampTipToClock(174_000_000, 1, NOW)).toBe(174_000_000);
    expect(clampTipToClock(173_999_940, 1, NOW)).toBe(173_999_940);
  });

  it("the slot a transaction's expiry is counted from goes through it", async () => {
    const now = Math.floor(Date.now() / 1000) - 1_591_566_291;
    answer([{ abs_slot: now + 300 }]);
    const slot = await fetchTipSlot(1);
    expect(slot).toBeGreaterThanOrEqual(now);
    expect(slot).toBeLessThan(now + 60);
    answer([{ abs_slot: 9_999_999_999 }]);
    await expect(fetchTipSlot(1)).rejects.toThrow("device_clock_behind");
  });
});
