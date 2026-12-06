/**
 * The price a website's swap is asking, measured against the pool it trades
 * with.
 *
 * The confirmation screen already shows what leaves and what arrives, and both
 * numbers can be correct while the price is terrible: a service can quote a
 * swap far from the pool's own reserves, and the wallet would sign it without a
 * word. This module recomputes the price from the pool output the transaction
 * itself carries, so the person sees the effective price and how far it is from
 * the pool's pre-swap price before they sign.
 *
 * ## Why the pool output is enough
 *
 * A swap spends the pool's UTxO and returns it with changed reserves. The
 * transaction names the post-swap reserves (the output), and `TxSummary.net`
 * names this wallet's side of the trade. Adding the wallet's side back onto the
 * post-swap reserves gives the pre-swap reserves, so the pool input does not
 * have to be read from the chain at signing time. The arithmetic is only valid
 * for the ordinary case this check exists for: the wallet is the only
 * counterparty. When the numbers do not line up, the answer is "not checked",
 * never a pass.
 *
 * ## What "recognised" means
 *
 * A pool is a UTxO at a script address that carries a one-off NFT whose policy
 * id is that script's hash — the identity every Cardano AMM pool carries, and
 * the thing that stops a look-alike script address being mistaken for it. An
 * output at a script address with no such NFT, or with more than one traded
 * asset, is not a pool this module can price; the screen says so instead of
 * implying the price was checked.
 */
import "../node-globals";
import { utils as tyUtils } from "@stricahq/typhonjs";
import type { TxSummary } from "./txSummary";

/** Warn from this price impact upward. 200 bps = 2 % away from the pool price. */
export const HIGH_PRICE_IMPACT_BPS = 200;

export type SwapPrice =
  | { kind: "none" }
  | { kind: "unchecked" }
  | {
      kind: "checked";
      /** `policyId + assetNameHex` of the token the pool trades against ADA. */
      unit: string;
      policyId: string;
      assetNameHex: string;
      /** ADA per token the swap actually pays. */
      effective: number;
      /** ADA per token the pool held before the swap. */
      pre: number;
      /** Positive = worse than the pool price, in basis points. */
      impactBps: number;
      high: boolean;
    };

const addressHex = (bech32: string): string | null => {
  try {
    return (tyUtils.getAddressFromString(bech32) as { getHex(): string }).getHex().toLowerCase();
  } catch {
    return null;
  }
};

/** The payment credential of a Shelley address, or null when it is not a script. */
function scriptHashOf(hex: string): string | null {
  if (!/^[0-9a-f]{2}/i.test(hex)) return null;
  const type = parseInt(hex.slice(0, 2), 16) >> 4;
  // Odd header types carry a script payment credential (0, 2, 4, 6 are keys).
  if (type === 0 || type === 2 || type === 4 || type === 6) return null;
  // base/pointer/enterprise script addresses: 28-byte hash after the header.
  if (hex.length >= 58) return hex.slice(2, 58);
  return null;
}

const amountOf = (summary: TxSummary, unit: string): bigint =>
  summary.net.find((n) => n.unit === unit)?.amount ?? BigInt(0);

/**
 * Price the one pool output this transaction returns to, or say that it could
 * not be priced.
 */
export function swapPriceFromSummary(summary: TxSummary): SwapPrice {
  // A swap must spend someone else's (the pool's) input. An ordinary payment
  // has none, and the screen stays as it was.
  if (summary.foreignInputs === 0) return { kind: "none" };

  const pools: { output: TxSummary["toOthers"][number]; identityUnit: string }[] = [];
  let scriptOutputs = 0;
  for (const r of summary.toOthers) {
    const hex = addressHex(r.address);
    const hash = hex ? scriptHashOf(hex) : null;
    if (!hex || !hash) continue;
    scriptOutputs += 1;
    // The pool's identity: an NFT minted under the script's own hash. A script
    // output without one is not a pool this wallet recognises.
    const identity = r.assets.find(
      (a) => a.amount === BigInt(1) && a.policyId === hash && a.assetNameHex !== "",
    );
    if (identity) pools.push({ output: r, identityUnit: identity.unit });
  }

  // No script output at all: nothing pool-shaped, so the screen stays as it was.
  // A script output this wallet cannot identify is a pool it does not
  // recognise, and saying "not checked" is the point — silence would read as a
  // pass. More than one recognised pool: it cannot tell which one the price is
  // against, so it does not guess.
  if (pools.length === 0) return scriptOutputs > 0 ? { kind: "unchecked" } : { kind: "none" };
  if (pools.length > 1) return { kind: "unchecked" };
  const { output, identityUnit } = pools[0]!;

  // The traded token is the one reserve that is neither ADA nor the identity
  // NFT. Exactly one, or the output is not a two-asset pool.
  const traded = output.assets.filter(
    (a) => a.unit !== identityUnit && a.policyId !== "" && a.amount > BigInt(0),
  );
  if (traded.length !== 1) return { kind: "unchecked" };
  const token = traded[0]!;

  const netAda = amountOf(summary, "");
  const netToken = amountOf(summary, token.unit);
  const postAda = output.lovelace;
  const postToken = token.amount;

  // `net` is inputs − outputs, so ADA includes the fee this wallet pays. Remove
  // it to get the amount that actually crossed to (or from) the pool.
  const fee = summary.fee;
  let effective: number;
  let pre: number;
  if (netAda > fee && netToken < BigInt(0)) {
    // Buying the token with ADA.
    const adaIn = netAda - fee;
    const tokenOut = -netToken;
    if (adaIn <= BigInt(0) || tokenOut <= BigInt(0)) return { kind: "unchecked" };
    const preAda = postAda - adaIn;
    const preToken = postToken + tokenOut;
    if (preAda <= BigInt(0) || preToken <= BigInt(0)) return { kind: "unchecked" };
    effective = Number(adaIn) / Number(tokenOut);
    pre = Number(preAda) / Number(preToken);
    if (!(effective > 0) || !(pre > 0)) return { kind: "unchecked" };
    return checked(token, effective, pre, (effective / pre - 1) * 10_000);
  }
  if (netToken > BigInt(0) && netAda < BigInt(0)) {
    // Selling the token for ADA.
    const tokenIn = netToken;
    const adaOut = fee - netAda;
    if (adaOut <= BigInt(0) || tokenIn <= BigInt(0)) return { kind: "unchecked" };
    const preAda = postAda + adaOut;
    const preToken = postToken - tokenIn;
    if (preAda <= BigInt(0) || preToken <= BigInt(0)) return { kind: "unchecked" };
    effective = Number(adaOut) / Number(tokenIn);
    pre = Number(preAda) / Number(preToken);
    if (!(effective > 0) || !(pre > 0)) return { kind: "unchecked" };
    return checked(token, effective, pre, (pre / effective - 1) * 10_000);
  }
  return { kind: "unchecked" };
}

function checked(
  token: { unit: string; policyId: string; assetNameHex: string },
  effective: number,
  pre: number,
  impactBps: number,
): SwapPrice {
  const impact = Number.isFinite(impactBps) ? impactBps : Number.POSITIVE_INFINITY;
  return {
    kind: "checked",
    unit: token.unit,
    policyId: token.policyId,
    assetNameHex: token.assetNameHex,
    effective,
    pre,
    impactBps: impact,
    high: impact > HIGH_PRICE_IMPACT_BPS,
  };
}
