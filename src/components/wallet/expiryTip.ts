import { fetchTipSlot, type PhoenixNetwork } from "@/lib/cardano";

/**
 * The slot a transaction's expiry is counted from, with the one refusal a person
 * can act on (this device's clock is behind) said in their own language.
 */
export async function fetchExpiryTip(network: PhoenixNetwork, t: (key: string) => string): Promise<number> {
  try {
    return await fetchTipSlot(network);
  } catch (err) {
    if (err instanceof Error && err.message === "device_clock_behind") throw new Error(t("device_clock_behind"));
    throw err;
  }
}
