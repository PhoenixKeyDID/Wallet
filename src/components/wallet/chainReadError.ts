import type { TFunction } from "i18next";
import { KoiosBaseMissingError } from "@/lib/cardano/provider";

/**
 * What to tell the owner about a failed chain read.
 *
 * A page built without a Koios root fails with a sentence for whoever builds the
 * page: it names environment variables. That one goes to the console, and the
 * owner reads that this site is not set up. Anything else passes through.
 */
export function chainReadError(err: unknown, t: TFunction<"wallet">): unknown {
  if (!(err instanceof KoiosBaseMissingError)) return err;
  console.error("[wallet]", err);
  return new Error(t("chain_read_not_set_up"));
}
