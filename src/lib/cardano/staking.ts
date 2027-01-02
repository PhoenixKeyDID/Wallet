/**
 * Staking — pool search, delegation, and reward withdrawal (pure JS via
 * @stricahq/typhonjs). Same "review before sign" contract as `tx.ts`: this
 * module only assembles unsigned transactions; the connected CIP-30 extension
 * holds the stake key and signs.
 *
 * Native Cardano delegates ONE stake key to ONE pool at a time — see the
 * MULTI-POOL note in the panel/report for why "Lace-style" multi-pool
 * delegation (multiple stake keys, one per pool) is out of scope for a single
 * connected CIP-30 account.
 *
 * EXPERIMENTAL / UNAUDITED, same caveat as `tx.ts`.
 */
import "../node-globals";
import { Buffer } from "buffer";
import BigNumber from "bignumber.js";
import { Transaction, address as tyAddress, types as tyTypes, utils as tyUtils } from "@stricahq/typhonjs";
import { TX_TTL_SLOTS } from "./expiry";
import { koios, koiosContains, type PhoenixNetwork, type BuiltTx } from "@/lib/cardano";

type RewardAddress = InstanceType<typeof tyAddress.RewardAddress>;

// ─── Reward-address / pool-id credential helpers ──────────────────────────────

/**
 * Parse a CIP-30 `getRewardAddresses()[0]` hex string into a typhon
 * `RewardAddress`. This is the stake key credential the connected wallet
 * actually controls and will sign for — never invent a stake key.
 */
export function rewardAddressFromHex(hex: string): RewardAddress {
  const addr = tyUtils.getAddressFromHex(Buffer.from(hex, "hex"));
  if (!(addr instanceof tyAddress.RewardAddress)) {
    throw new Error("Not a reward (stake) address");
  }
  return addr;
}

/** bech32 `pool1...` → 28-byte pool key hash (hex), the shape `StakeDelegationCertificate.cert.poolHash` expects. */
export function poolHashFromBech32(poolId: string): string {
  const { prefix, value } = tyUtils.decodeBech32(poolId.trim());
  if (prefix !== "pool") throw new Error(`Not a pool id: "${poolId}"`);
  if (value.length !== 28) throw new Error(`Unexpected pool hash length: ${value.length} bytes`);
  return value.toString("hex");
}

// ─── Koios reads ───────────────────────────────────────────────────────────────

export type PoolSummary = {
  poolId: string;
  ticker: string;
  name: string;
  liveStakeLovelace: bigint;
  saturationPct: number;
  marginPct: number;
  fixedCostLovelace: bigint;
  pledgeLovelace: bigint;
};

type PoolListRow = { pool_id_bech32?: string; pool_status?: string };
type PoolInfoRow = {
  pool_id_bech32: string;
  ticker?: string | null;
  pool_status?: string;
  meta_json?: { ticker?: string | null; name?: string | null } | null;
  live_stake?: string | null;
  live_saturation?: string | number | null;
  margin?: number | null;
  fixed_cost?: string | null;
  pledge?: string | null;
};

/** Most matches one search shows — one `/pool_info` request's worth. */
const MAX_RESULTS = 50;

/**
 * Search registered pools by ticker, or by pool id when the query is one
 * (`pool1…`). The match runs on the server — `/pool_list` carries `ticker` and
 * PostgREST filters on it — and `/pool_info` then fills in stake, margin and
 * name for the matches only. Empty query → no results (avoid fetching
 * everything just to show it unfiltered).
 *
 * Not by name: the name lives only in `/pool_info`, which takes ids, and the
 * list is past the 1000-row cap (Preview 1295, mainnet 6171, measured
 * 2026-11-02), so the old "fetch the list, filter here" read was refused as
 * truncated and searched nothing at all.
 *
 * THROWS on indexer failure — deliberately. Returning `[]` reads as "no such
 * pool", so a 503 would tell the user their pool does not exist and they would
 * go looking for another one. Only the caller can tell "found nothing" from
 * "could not look".
 */
export async function searchPools(network: PhoenixNetwork, query: string): Promise<PoolSummary[]> {
  const q = query.trim().toLowerCase().replace(/[*%]/g, "");
  if (!q) return [];

  const list = await koios<PoolListRow[]>(network, "/pool_list", undefined, {
    limit: MAX_RESULTS,
    order: "ticker.asc,pool_id_bech32.asc",
    filters: {
      pool_status: "eq.registered",
      ...(q.startsWith("pool1") ? { pool_id_bech32: koiosContains(q) } : { ticker: koiosContains(q) }),
    },
  });
  const ids = list.map((p) => p.pool_id_bech32).filter((id): id is string => Boolean(id));
  if (ids.length === 0) return [];

  const rows = await koios<PoolInfoRow[]>(network, "/pool_info", { _pool_bech32_ids: ids });
  const results: PoolSummary[] = [];
  for (const r of rows) {
    if (r.pool_status && r.pool_status !== "registered") continue;
    results.push({
      poolId: r.pool_id_bech32,
      ticker: r.ticker ?? r.meta_json?.ticker ?? "",
      name: r.meta_json?.name ?? "",
      liveStakeLovelace: BigInt(r.live_stake ?? "0"),
      saturationPct: Number(r.live_saturation ?? 0) * 100,
      marginPct: Number(r.margin ?? 0) * 100,
      fixedCostLovelace: BigInt(r.fixed_cost ?? "0"),
      pledgeLovelace: BigInt(r.pledge ?? "0"),
    });
  }
  return results;
}

export type StakeAccountState = {
  registered: boolean;
  delegatedPoolId: string | null;
  rewardsAvailable: bigint;
  /**
   * The account's vote delegation: a `drep1…` id, `drep_always_abstain`,
   * `drep_always_no_confidence`, or null when it has none. Since the Conway
   * hard fork a key-based account with no vote delegation cannot withdraw its
   * rewards — the node rejects the whole transaction — so the withdraw button
   * reads this before it builds anything.
   */
  delegatedDRep: string | null;
};

type AccountInfoRow = {
  stake_address?: string;
  status?: string; // "registered" | "not registered"
  delegated_pool?: string | null;
  delegated_drep?: string | null;
  rewards_available?: string | null;
};

/**
 * Registration / delegation / claimable-rewards state of one reward address.
 *
 * THROWS on indexer failure — deliberately, and this one matters most. The old
 * catch returned `registered: false`, which `StakingPanel` turns into
 * `needsRegistration = true`; the next transaction then carries a
 * STAKE_KEY_REGISTRATION certificate for an already-registered key and the node
 * rejects the WHOLE transaction. A 503 from Koios must never be able to answer
 * "this key is not registered".
 *
 * An empty row set is different: that is a successful answer meaning the chain
 * has never seen this stake address, so the not-registered default stands.
 */
export async function getStakeAccountState(
  network: PhoenixNetwork,
  rewardAddressBech32: string,
): Promise<StakeAccountState> {
  const rows = await koios<AccountInfoRow[]>(network, "/account_info", {
    _stake_addresses: [rewardAddressBech32],
  });
  const r = rows[0];
  if (!r) {
    return { registered: false, delegatedPoolId: null, rewardsAvailable: BigInt("0"), delegatedDRep: null };
  }
  // Absent is not the same as null. An indexer that does not report the field
  // must not be read as "no DRep": that would send a user who already chose
  // one into a second, paid vote-delegation transaction.
  if (r.delegated_drep === undefined) {
    throw new Error("Indexer response has no delegated_drep field");
  }
  // null means "no vote delegation"; a string is a DRep id or label. Anything
  // else (a number, an object) is a shape the type did not promise — reading it
  // as "has a DRep" would hide a malformed row and offer a doomed withdrawal.
  if (r.delegated_drep !== null && typeof r.delegated_drep !== "string") {
    throw new Error("Indexer delegated_drep is neither a string nor null");
  }
  // A missing rewards field must not pad to 0. The withdraw gate reads this
  // value directly, so a padded 0 would show "no rewards to withdraw yet" as if
  // the chain said so — hiding a balance the user could claim. Surface it, the
  // same way the DRep field above does. Koios always reports "0" when there are
  // none, so an absent field is a broken answer, not an empty wallet.
  if (r.rewards_available == null) {
    throw new Error("Indexer response has no rewards_available field");
  }
  return {
    registered: r.status === "registered",
    delegatedPoolId: r.delegated_pool ?? null,
    rewardsAvailable: BigInt(r.rewards_available),
    delegatedDRep: r.delegated_drep,
  };
}

// ─── Builders ───────────────────────────────────────────────────────────────

export type BuildDelegationParams = {
  /** hex, from `api.getRewardAddresses()[0]` — the wallet's own stake key, never invented. */
  rewardAddress: string;
  /** bech32 `pool1...`. */
  poolId: string;
  /** true when the stake key has never been registered (Koios `account_info.status !== "registered"`). */
  needsRegistration: boolean;
  inputs: tyTypes.Input[];
  changeAddress: tyTypes.ShelleyAddress;
  protocolParams: tyTypes.ProtocolParams;
  tip: number;
};

/**
 * Build a delegation tx: optional stake-key registration certificate (only
 * when `needsRegistration`) followed by a stake-delegation certificate to
 * `poolId`.
 */
export function buildDelegation(params: BuildDelegationParams): BuiltTx {
  const { rewardAddress, poolId, needsRegistration, inputs, changeAddress, protocolParams, tip } = params;
  const stakeCredential = rewardAddressFromHex(rewardAddress).stakeCredential;
  const poolHash = poolHashFromBech32(poolId);

  const tx = new Transaction({ protocolParams });
  tx.setTTL(tip + TX_TTL_SLOTS);

  if (needsRegistration) {
    const regCert: tyTypes.StakeKeyRegistrationCertificate = {
      type: tyTypes.CertificateType.STAKE_KEY_REGISTRATION,
      cert: { stakeCredential, deposit: protocolParams.stakeKeyDeposit },
    };
    tx.addCertificate(regCert);
  }

  const delegCert: tyTypes.StakeDelegationCertificate = {
    type: tyTypes.CertificateType.STAKE_DELEGATION,
    cert: { stakeCredential, poolHash },
  };
  tx.addCertificate(delegCert);

  const prepared = tx.prepareTransaction({ inputs, changeAddress });
  const built = prepared.buildTransaction();
  return { transaction: prepared, unsignedCbor: built.payload, hash: built.hash, fee: prepared.getFee().toString() };
}

export type BuildWithdrawalParams = {
  /** hex, from `api.getRewardAddresses()[0]`. */
  rewardAddress: string;
  /** lovelace — must be the full claimable balance (Cardano requires a full withdrawal). */
  amount: bigint;
  inputs: tyTypes.Input[];
  changeAddress: tyTypes.ShelleyAddress;
  protocolParams: tyTypes.ProtocolParams;
  tip: number;
};

/**
 * Validity window, in slots, of a reward withdrawal: `ttl = tip +` this. One
 * slot is one second on mainnet, preprod and preview, so the Staking tab's
 * "just withdrew" hold is derived from it.
 */
export const WITHDRAWAL_TTL_SLOTS = TX_TTL_SLOTS;

/** Build a reward-withdrawal tx. */
export function buildWithdrawal(params: BuildWithdrawalParams): BuiltTx {
  const { rewardAddress, amount, inputs, changeAddress, protocolParams, tip } = params;
  if (amount <= BigInt("0")) throw new Error("Withdrawal amount must be greater than zero");
  const rewardAccount = rewardAddressFromHex(rewardAddress);

  const tx = new Transaction({ protocolParams });
  tx.setTTL(tip + WITHDRAWAL_TTL_SLOTS);
  tx.addWithdrawal({ rewardAccount, amount: new BigNumber(amount.toString()) });

  const prepared = tx.prepareTransaction({ inputs, changeAddress });
  const built = prepared.buildTransaction();
  return { transaction: prepared, unsignedCbor: built.payload, hash: built.hash, fee: prepared.getFee().toString() };
}
