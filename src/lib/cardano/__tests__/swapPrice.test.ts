import { describe, it, expect } from "vitest";
import { Buffer } from "buffer";
import { utils as tyUtils } from "@stricahq/typhonjs";
import { swapPriceFromSummary } from "../swapPrice";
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
    expiresAtSlot: null,
    validFromSlot: null,
    attachedData: null,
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
  const swap = (to: Recipient) =>
    summary({
      net: [change("", "", "", BigInt(5_200_000)), change(TOKEN_UNIT, TOKEN.policyId, TOKEN.assetNameHex, -BigInt(4_493_387))],
      toOthers: [to],
    });

  it("never prices a trade from the pool output the website itself supplied", () => {
    // A script output holding an NFT minted under its own hash: what a real pool
    // looks like, and what any website can build in one transaction with
    // reserves that make its own price look fair.
    expect(swapPriceFromSummary(swap(pool(BigInt(160_569_127), BigInt(140_227_148))))).toBe("unchecked");
  });

  it("says the same for a script output without that NFT", () => {
    expect(swapPriceFromSummary(swap(pool(BigInt(160_569_127), BigInt(140_227_148), [])))).toBe("unchecked");
  });

  it("says nothing about price when a transaction with other people's inputs pays a key address", () => {
    const key = tyUtils.getAddressFromHex(Buffer.from(`60${"12".repeat(28)}`, "hex")).getBech32();
    expect(swapPriceFromSummary(swap({ ...pool(BigInt(2_000_000), BigInt(1)), address: key }))).toBe("none");
  });

  it("leaves an ordinary payment alone", () => {
    expect(swapPriceFromSummary(summary({ foreignInputs: 0, foreignInputList: [] }))).toBe("none");
  });
});
