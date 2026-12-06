import { describe, it, expect } from "vitest";
import { Buffer } from "buffer";
import { utils as tyUtils } from "@stricahq/typhonjs";
import { HIGH_PRICE_IMPACT_BPS, swapPriceFromSummary } from "../swapPrice";
import type { NetChange, Recipient, TxSummary } from "../txSummary";

const POOL_HASH = "39".repeat(28);
const TOKEN = { policyId: "49".repeat(28), assetNameHex: "744c414d50" };
const TOKEN_UNIT = TOKEN.policyId + TOKEN.assetNameHex;
const NFT = { policyId: POOL_HASH, assetNameHex: "aa" };
const NFT_UNIT = NFT.policyId + NFT.assetNameHex;

/** An enterprise script address: header 0x70 (script payment, testnet). */
const poolAddress = tyUtils
  .getAddressFromHex(Buffer.from(`70${POOL_HASH}`, "hex"))
  .getBech32();

const change = (unit: string, policyId: string, assetNameHex: string, amount: bigint): NetChange => ({
  unit,
  policyId,
  assetNameHex,
  amount,
});

function summary(over: Partial<TxSummary> = {}): TxSummary {
  return {
    net: [],
    toOthers: [],
    toSelfWithDatum: [],
    fee: BigInt(200_000),
    ownInputs: 1,
    totalInputs: 2,
    foreignInputs: 1,
    foreignInputList: [{ txId: "11".repeat(32), index: 0, redeemer: false }],
    withdrawals: 0,
    foreignWithdrawals: 0,
    foreignWithdrawalList: [],
    redeemers: [],
    scriptDataCommitted: false,
    ownRewardKeyHashes: [],
    burns: [],
    foreignMintList: [],
    collateral: null,
    withdrawalLovelace: BigInt(0),
    ...over,
  };
}

function pool(ada: bigint, token: bigint, assets: NetChange[] = [change(NFT_UNIT, NFT.policyId, NFT.assetNameHex, BigInt(1))]): Recipient {
  return {
    address: poolAddress,
    lovelace: ada,
    assets: [...assets, change(TOKEN_UNIT, TOKEN.policyId, TOKEN.assetNameHex, token)],
    mine: false,
    datum: false,
  };
}

describe("swapPriceFromSummary", () => {
  it("prices a buy against the pool's pre-swap reserves and warns above the threshold", () => {
    // Pool held 155.569127 ADA / 144.720535 tLAMP; the swap pays 5 ADA for
    // 4.493387 tLAMP, i.e. 1.112747 against a pool price of 1.074963 (~351 bps).
    const s = summary({
      net: [change("", "", "", BigInt(5_200_000)), change(TOKEN_UNIT, TOKEN.policyId, TOKEN.assetNameHex, -BigInt(4_493_387))],
      toOthers: [pool(BigInt(160_569_127), BigInt(140_227_148))],
    });
    const p = swapPriceFromSummary(s);
    expect(p.kind).toBe("checked");
    if (p.kind !== "checked") return;
    expect(p.effective).toBeCloseTo(1.112747, 5);
    expect(p.pre).toBeCloseTo(1.074963, 5);
    expect(p.impactBps).toBeCloseTo(351, 0);
    expect(p.impactBps).toBeGreaterThan(HIGH_PRICE_IMPACT_BPS);
    expect(p.high).toBe(true);
  });

  it("prices a low-impact buy without warning", () => {
    // Pool 1000 ADA / 1000 token, swap 10 ADA for 9.9 token: 1.0101 vs 1.0.
    const s = summary({
      net: [change("", "", "", BigInt(10_200_000)), change(TOKEN_UNIT, TOKEN.policyId, TOKEN.assetNameHex, -BigInt(9_900_000))],
      toOthers: [pool(BigInt(1_010_000_000), BigInt(990_100_000))],
    });
    const p = swapPriceFromSummary(s);
    expect(p.kind).toBe("checked");
    if (p.kind !== "checked") return;
    expect(p.impactBps).toBeCloseTo(101, 0);
    expect(p.high).toBe(false);
  });

  it("says a pool it does not recognise is not checked, not that it passed", () => {
    // A script output with no pool-identity NFT is not a pool this wallet can price.
    const s = summary({
      net: [change("", "", "", BigInt(5_200_000)), change(TOKEN_UNIT, TOKEN.policyId, TOKEN.assetNameHex, -BigInt(4_493_387))],
      toOthers: [pool(BigInt(160_569_127), BigInt(140_227_148), [])],
    });
    expect(swapPriceFromSummary(s)).toEqual({ kind: "unchecked" });
  });

  it("leaves an ordinary payment alone", () => {
    const s = summary({ foreignInputs: 0, foreignInputList: [] });
    expect(swapPriceFromSummary(s)).toEqual({ kind: "none" });
  });
});
