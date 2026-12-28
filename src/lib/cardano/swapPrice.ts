/**
 * Whether a website's transaction trades with a contract, so the screen can say
 * that the price was not checked.
 *
 * No price is printed, on purpose. The only pool data the wallet has at signing
 * time is the output the website itself put in the transaction. A website can
 * deploy its own script, mint an identity NFT under that script's hash and set
 * whatever reserves make its price look fair, so a number computed from that
 * output would be the website's claim under the wallet's name. Printing one
 * needs a pinned list of pool scripts the wallet vouches for; there is none yet.
 */
import "../node-globals";
import { utils as tyUtils } from "@stricahq/typhonjs";
import { isScriptAddress } from "./address";
import type { TxSummary } from "./txSummary";

export type SwapPrice = "none" | "unchecked";

const addressHex = (bech32: string): string | null => {
  try {
    return (tyUtils.getAddressFromString(bech32) as { getHex(): string }).getHex().toLowerCase();
  } catch {
    return null;
  }
};

export function swapPriceFromSummary(summary: TxSummary): SwapPrice {
  // A swap must spend someone else's (the pool's) input. An ordinary payment
  // has none, and the screen stays as it was.
  if (summary.foreignInputs === 0) return "none";
  const paysScript = summary.toOthers.some((r) => {
    const hex = addressHex(r.address);
    return hex !== null && isScriptAddress(hex);
  });
  return paysScript ? "unchecked" : "none";
}
