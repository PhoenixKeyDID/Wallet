/**
 * How long a transaction this wallet builds can still get into a block:
 * `ttl = tip +` this, in slots, one second each on mainnet, preprod and preview.
 *
 * One constant, because the clock check in `provider.ts` and the "still on its
 * way" holds on the Staking and Governance tabs are all counted from it.
 */
export const TX_TTL_SLOTS = 7200;
