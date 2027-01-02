/**
 * Read a transaction a website handed us, and say what it does — or refuse.
 *
 * This exists for one screen: the one asking a person to sign something they
 * did not build. Everywhere else in this wallet the transaction was assembled
 * here, from a form the user filled in, so the review screen can describe it
 * from the inputs it already has. A dApp hands over opaque CBOR instead, and
 * the only honest options are to explain it or to decline.
 *
 * ## Refusing is a feature, and the default
 *
 * Every function below fails closed. An unknown field, an output shape this
 * decoder has not seen, a certificate type it cannot name — all of them stop
 * the signature. That is deliberately stricter than "sign it anyway and show
 * the hex": a hex string on an approval dialog is not information, it is the
 * appearance of information, and it trains people to click through. A wallet
 * that says *"this transaction does something I cannot describe, so I will not
 * sign it"* is one a user can actually act on.
 *
 * ## Net change, not the output total
 *
 * The number that matters is what leaves **this wallet**, and it is not the sum
 * of the outputs. A transaction spending 100 ADA and returning 95 as change has
 * an output total near 100 and costs the user 5. Showing the larger number is
 * alarming and wrong; showing it as the amount "sent" is worse, because the
 * user then approves a 5 ADA payment believing they checked a 100 ADA one.
 *
 * So: sum what this wallet's addresses put in, subtract what comes back to
 * them, and report the difference — per asset, ADA included.
 */
import "../node-globals";
import { Buffer } from "buffer";
import { Decoder } from "@stricahq/cbors";
import { bech32 } from "bech32";
import { utils as tyUtils } from "@stricahq/typhonjs";
import { readAttachedData, type AttachedData } from "./attachedData";
import { assertNoDuplicateMapKeys, DuplicateMapKeyError } from "./cborDupKeys";
import { CborSetError, readCborSet } from "./cborSet";
import { walletOwnsOutput } from "./ownUtxo";
import { COLLATERAL_CAP_LOVELACE } from "./utxoSelect";

/** One asset's movement, from the wallet's point of view. Negative = incoming. */
export type NetChange = {
  /** `""` for ADA; otherwise policyId + assetNameHex. */
  unit: string;
  policyId: string;
  assetNameHex: string;
  /** Lovelace for ADA. Positive means it leaves this wallet. */
  amount: bigint;
};

export type Recipient = {
  /** bech32, always in full — a truncated address is where the swap hides. */
  address: string;
  lovelace: bigint;
  /**
   * Every token this output carries. Without these, a transaction splitting
   * tokens across several addresses shows only where the ADA goes, and the
   * tokens leave unseen.
   */
  assets: NetChange[];
  /**
   * True when this output comes back to one of the wallet's own addresses and
   * the wallet's UTxO reads will keep it (`walletOwnsOutput`). Always `false`
   * on an entry of `toOthers`: an output that is the wallet's is counted as
   * change, not listed.
   */
  mine: boolean;
  /**
   * The address is one of this wallet's payment keys with no staking part. It
   * starts like the person's own and no one else can spend from it, but this
   * wallet reads only its own full addresses, so the money would not show.
   */
  ownKeyNoStake?: true;
  /**
   * The output carries a datum (inline, or by hash). Sending to a script with
   * a datum is how a contract keeps its state, so it is shown rather than
   * refused — the address and the amount are still what the person decides on.
   * An output to one of this wallet's key addresses under a datum is counted
   * as change and listed in `toSelfWithDatum`, with this flag set.
   */
  datum: boolean;
};

/**
 * What the transaction can take from this wallet if its script fails.
 *
 * When a Plutus script in the transaction fails, the ledger ignores the inputs
 * and outputs and takes the collateral instead, handing back only the
 * collateral return. That is a second, separate cost, and it is shown as one.
 */
export type CollateralRisk = {
  /** Lovelace lost if the script fails: collateral inputs minus the return. */
  riskLovelace: bigint;
  /** How many collateral inputs — every one of them this wallet's. */
  inputs: number;
};

/**
 * Why a script runs, as a redeemer names it. The ledger's tags, in order:
 * `0` spend, `1` mint, `2` cert, `3` reward, `4` vote, `5` propose.
 */
export type RedeemerPurpose = "spend" | "mint" | "cert" | "reward" | "vote" | "propose";

/** One redeemer the transaction carries: which script runs, and for which item. */
export type RedeemerUse = { purpose: RedeemerPurpose; index: number };

/**
 * One input this wallet does not hold, named in full so the screen can print
 * it instead of a count. `redeemer` is true when the request's witness set
 * carries a `spend` redeemer for it. False does not mean "no script": a native
 * script leaves no redeemer, and the witness set is the page's to send — it
 * sits outside what the signature covers. When the body commits to script
 * data (`TxSummary.scriptDataCommitted`) the page can attach the redeemers
 * after signing, so false then only means "not in this request".
 */
export type ForeignInput = { txId: string; index: number; redeemer: boolean };

/**
 * One withdrawal from a reward account this wallet does not count as its own.
 *
 * Listed one by one, because a withdrawal is not only money. A script reward
 * account runs its script for every withdrawal from it — even of 0 lovelace —
 * and some contracts count that run as a vote or an approval. Hidden behind a
 * count, a page can slip one into an ordinary transaction and have this
 * wallet's signature carry it.
 */
export type ForeignWithdrawal = {
  /** The 29-byte reward account, hex. The key a person's confirmation is recorded under. */
  rewardAccountHex: string;
  /** The same account as a bech32 stake address (`stake1…` / `stake_test1…`). */
  stakeAddress: string;
  /** Whether the credential is a script hash or a key hash. */
  credential: "script" | "key";
  /** The 28-byte credential hash, hex. */
  credentialHashHex: string;
  lovelace: bigint;
  /** A `reward` redeemer points at this withdrawal: a Plutus script runs for it. */
  redeemer: boolean;
};

/**
 * One token this transaction creates, by unit (policy id + asset name).
 *
 * Listed one by one, and each one blocks the signature until the person ticks
 * that very unit. A minting policy that asks for this wallet's key counts the
 * signature as its yes, and this wallet cannot read what the policy checks or
 * what the token stands for. So it says only what the body says — this unit,
 * this many, under this policy — and leaves the decision to the person, one
 * asset at a time: one box for a whole policy would let a click carry a token
 * the person never read.
 */
export type ForeignMint = {
  /** `policyId + assetNameHex`. A confirmation is recorded under `mintConfirmKey(unit)`. */
  unit: string;
  policyId: string;
  assetNameHex: string;
  /** How many are created; always above zero. */
  quantity: bigint;
  /**
   * A `mint` redeemer points at this policy: a Plutus script runs for it. False
   * is not "no script" — a native script leaves no redeemer, and the page can
   * add redeemers after signing when the body commits to script data.
   */
  script: boolean;
};

/**
 * The key a confirmation of a created token is recorded under. Prefixed so it
 * can never equal a reward account: a 29-byte reward account and a unit with a
 * one-byte asset name are both 58 hex characters, and one shared key would let
 * ticking the withdrawal tick the token too.
 */
export const mintConfirmKey = (unit: string): string => `mint:${unit}`;

export type TxSummary = {
  /** What each asset costs this wallet, fee included for ADA. */
  net: NetChange[];
  /** Outputs going somewhere that is not this wallet. */
  toOthers: Recipient[];
  /**
   * Outputs coming back to one of this wallet's addresses under a datum. They
   * are change — counted in `net` as coming back, because the wallet's UTxO
   * reads keep them and it can spend them — and they are still listed, so the
   * screen can say a datum rides on them. `mine` and `datum` are `true` on each.
   */
  toSelfWithDatum: Recipient[];
  fee: bigint;
  /** How many of the transaction's inputs are this wallet's. */
  ownInputs: number;
  totalInputs: number;
  /**
   * Inputs that are not this wallet's — every one of them, whether or not a
   * script visibly runs.
   *
   * A script can be written to unlock whatever it holds for anyone carrying a
   * signature from this wallet's key. Such an input is not this wallet's —
   * its value is not in `net` — yet this wallet's signature is what spends it.
   * That holds for a native script as much as for a Plutus one, and a native
   * script leaves no mark on the body: no redeemer, no `script_data_hash`, no
   * collateral, and its source can sit in a reference input's reference
   * script so the witness set has none either. This summary does not know the
   * address of an input that is not this wallet's, so it cannot tell a plain
   * key-locked input of another party from a script address keyed to this
   * wallet; it counts them all.
   *
   * It is a warning, not a refusal: a LAMP drip-pot claim spends the pot's
   * script input exactly this way, and that is the point of the claim.
   */
  foreignInputs: number;
  /** The inputs counted in `foreignInputs`, each by `txid#index`, in body order. */
  foreignInputList: ForeignInput[];
  withdrawals: number;
  /**
   * How many of `withdrawals` take rewards out of a reward account that is not
   * this wallet's. The screen says something different for those: the money is
   * somebody else's, and "this withdraws your staking rewards" would be false.
   */
  foreignWithdrawals: number;
  /**
   * The withdrawals counted in `foreignWithdrawals`, one entry each, in body
   * order. Each one blocks the signature until the person confirms that very
   * entry (`unconfirmedForeignActions`); the signer enforces the same rule.
   */
  foreignWithdrawalList: ForeignWithdrawal[];
  /** Every redeemer the transaction carries, as purpose + pointer index. */
  redeemers: RedeemerUse[];
  /**
   * The body has a `script_data_hash` (field 11). That hash commits to the
   * redeemers the ledger will run, but the redeemers themselves travel in the
   * witness set, which the signature does not cover and the page may send
   * incomplete. With this set, an item without a redeemer in `redeemers` may
   * still run a Plutus script once the page attaches the real ones. Without
   * it, no Plutus script runs in this transaction at all: the ledger refuses
   * redeemers that no `script_data_hash` commits to.
   */
  scriptDataCommitted: boolean;
  /**
   * The stake key hashes (hex) of the withdrawals counted as this wallet's —
   * the ones whose rewards are in `withdrawalLovelace`. The signer adds a
   * stake-key witness only for a withdrawal listed here, so a witness is never
   * produced for rewards the screen did not count as leaving this wallet.
   */
  ownRewardKeyHashes: string[];
  /** Tokens this transaction destroys, `amount` positive. */
  burns: NetChange[];
  /**
   * Every token this transaction creates, one entry per unit, in field 9's
   * order. Each one blocks the signature until the person confirms that unit
   * (`unconfirmedForeignActions`); the signer reads the same list.
   */
  foreignMintList: ForeignMint[];
  /** Present when the transaction puts up collateral. */
  collateral: CollateralRisk | null;
  /**
   * Staking rewards this transaction pulls out of *this wallet's* reward
   * account. It is money that arrives and can leave in the same transaction,
   * so it belongs in `net` — and it is the one amount a screen reading only
   * inputs and outputs would miss entirely.
   */
  withdrawalLovelace: bigint;
  /**
   * The slot from which the transaction can no longer go on chain (field 3).
   * `null`: it has no expiry, so whoever holds the signed bytes can send them at
   * any later time while the coins it spends are unspent.
   */
  expiresAtSlot: bigint | null;
  /** The first slot it can go on chain in (field 8), `null` when it says none. */
  validFromSlot: bigint | null;
  /** Data that goes on chain with it (`attachedData.ts`), `null` when none. */
  attachedData: AttachedData | null;
};

/** Thrown when the transaction cannot be described. Never a partial answer. */
export class UndescribableTxError extends Error {
  /**
   * An i18n key (`sign_foreign_*`) for the refusals a person is meant to read
   * in their own language, set on the ones that guard money directly. The
   * screen shows it translated, and the signer refuses under the same key, so
   * the two layers name the same reason. Absent: `message` is the reason.
   */
  readonly key: string | undefined;
  constructor(reason: string, key?: string) {
    super(reason);
    this.name = "UndescribableTxError";
    this.key = key;
  }
}

/**
 * Declared (not an arrow const) so TypeScript treats a bare `bad(...)` as
 * unreachable-after. That is what lets the guards below read as
 * `if (!ok) bad(...)` and still narrow, instead of every one of them needing a
 * `return` in front — which is the kind of noise that gets "simplified" away
 * later, taking the refusal with it.
 */
function bad(why: string, key?: string): never {
  throw new UndescribableTxError(why, key);
}

/** A set-typed body field as its elements (`readCborSet`), or a refusal saying `why`. */
function setOr(v: unknown, why: string): unknown[] {
  try {
    return readCborSet(v);
  } catch (e) {
    if (e instanceof CborSetError) return bad(why);
    throw e;
  }
}

/** As `setOr`, refusing the same element twice under its own reason. */
function uniqueSetOr(v: unknown, why: string, twice: string): unknown[] {
  try {
    return readCborSet(v, { unique: true });
  } catch (e) {
    if (e instanceof CborSetError) return bad(e.fault === "duplicate" ? twice : why);
    throw e;
  }
}

const ADA: NetChange = { unit: "", policyId: "", assetNameHex: "", amount: BigInt(0) };

function asBigInt(v: unknown, what: string): bigint {
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v) || v < 0) bad(`${what} is not a whole non-negative number`);
    return BigInt(v);
  }
  if (typeof v === "bigint") {
    if (v < BigInt(0)) bad(`${what} is negative`);
    return v;
  }
  // @stricahq/cbors hands large integers back as BigNumber-like objects.
  if (v && typeof v === "object" && typeof (v as { toFixed?: unknown }).toFixed === "function") {
    const s = (v as { toFixed(n: number): string }).toFixed(0);
    if (!/^\d+$/.test(s)) bad(`${what} is not a whole non-negative number`);
    return BigInt(s);
  }
  return bad(`${what} is not a number this wallet can read`);
}

/** Decode a CBOR `value`: either a bare coin, or `[coin, {policy: {name: qty}}]`. */
function readValue(v: unknown): { lovelace: bigint; assets: Map<string, bigint> } {
  const assets = new Map<string, bigint>();
  if (!Array.isArray(v)) return { lovelace: asBigInt(v, "an output amount"), assets };
  if (v.length !== 2) bad("an output amount has an unexpected shape");
  const lovelace = asBigInt(v[0], "an output amount");
  const multi = v[1];
  if (!(multi instanceof Map)) bad("an output's native assets have an unexpected shape");
  for (const [policyRaw, namesRaw] of multi as Map<unknown, unknown>) {
    const policyId = Buffer.from(policyRaw as Buffer).toString("hex");
    if (!/^[0-9a-f]{56}$/.test(policyId)) bad("an output carries a malformed policy id");
    if (!(namesRaw instanceof Map)) bad("an output's assets have an unexpected shape");
    for (const [nameRaw, qtyRaw] of namesRaw as Map<unknown, unknown>) {
      const assetNameHex = Buffer.from(nameRaw as Buffer).toString("hex");
      const unit = policyId + assetNameHex;
      assets.set(unit, (assets.get(unit) ?? BigInt(0)) + asBigInt(qtyRaw, "an asset quantity"));
    }
  }
  return { lovelace, assets };
}

/** A mint quantity: a whole number that may be negative (a burn). */
function asSignedBigInt(v: unknown, what: string): bigint {
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) bad(`${what} is not a whole number`);
    return BigInt(v);
  }
  if (typeof v === "bigint") return v;
  if (v && typeof v === "object" && typeof (v as { toFixed?: unknown }).toFixed === "function") {
    const s = (v as { toFixed(n: number): string }).toFixed(0);
    if (!/^-?\d+$/.test(s)) bad(`${what} is not a whole number`);
    return BigInt(s);
  }
  return bad(`${what} is not a number this wallet can read`);
}

type ReadOutput = { addressHex: string; lovelace: bigint; assets: Map<string, bigint>; datum: boolean };

/** An output address as bech32, in full, or a refusal when it is not one. */
function bech32Of(addressHex: string): string {
  try {
    return tyUtils.getAddressFromHex(Buffer.from(addressHex, "hex")).getBech32();
  } catch {
    return bad("this transaction pays an address this wallet cannot read");
  }
}

/** Decode one output into an address and a value, refusing shapes we cannot read. */
function readOutput(o: unknown): ReadOutput {
  if (Array.isArray(o)) {
    // Legacy: [address, value, ?datum_hash]
    if (o.length < 2 || o.length > 3) bad("an output has an unexpected shape");
    const addressHex = Buffer.from(o[0] as Buffer).toString("hex");
    return { addressHex, ...readValue(o[1]), datum: o.length === 3 };
  }
  if (o instanceof Map) {
    // Babbage+: {0: address, 1: value, 2: datum_option, 3: script_ref}
    const m = o as Map<unknown, unknown>;
    if (!m.has(0) || !m.has(1)) bad("an output has an unexpected shape");
    for (const k of m.keys()) {
      // `typeof`, not `Number(k)`: a text key "3" would pass a numeric
      // allow-list while `m.has(3)` below stays false, and the script check
      // would never run. Same rule as the body's key loop.
      if (typeof k !== "number" || ![0, 1, 2, 3].includes(k)) bad("an output has a field this wallet cannot describe");
    }
    // A reference script means the output publishes code, and this decoder
    // cannot say what that code does. A datum is different: it is the state a
    // contract keeps beside the money, and the money still goes where the
    // address says — so it is shown, not refused.
    if (m.has(3)) bad("an output carries a script — this wallet cannot describe what it does");
    const addressHex = Buffer.from(m.get(0) as Buffer).toString("hex");
    return { addressHex, ...readValue(m.get(1)), datum: m.has(2) };
  }
  return bad("an output has an unexpected shape");
}

/**
 * The network an address is for, from its header byte; `null` for Byron.
 *
 * Shelley headers carry the network in the low nibble (`0` testnets, `1`
 * mainnet). Byron addresses (`0x8_`) encode it elsewhere and are left to the
 * ledger.
 */
function addressNetwork(addressHex: string): number | null {
  const header = parseInt(addressHex.slice(0, 2), 16);
  if (Number.isNaN(header)) bad("an output pays an address this wallet cannot read");
  if (header >> 4 === 0x8) return null;
  return header & 0x0f;
}

const toNetChange = (unit: string, amount: bigint): NetChange => ({
  unit,
  policyId: unit.slice(0, 56),
  assetNameHex: unit.slice(56),
  amount,
});

/**
 * Body fields this decoder understands well enough to sign in the presence of.
 *
 * The list is an allow-list, and the refusal below is the point. Conway keeps
 * adding fields; a transaction carrying one this build has never seen may be
 * perfectly ordinary, or may be delegating the user's voting power, and from in
 * here the two are indistinguishable. Anything unrecognised stops the signature
 * and says so, which is a wallet the user can trust to be out of its depth
 * loudly rather than quietly.
 */
const KNOWN_BODY_KEYS = new Set([
  0, // inputs
  1, // outputs
  2, // fee
  3, // ttl
  4, // certificates
  5, // withdrawals
  7, // auxiliary_data_hash
  8, // validity_interval_start
  9, // mint
  11, // script_data_hash
  13, // collateral inputs — described below, never ignored
  14, // required_signers
  15, // network_id
  16, // collateral return
  17, // total collateral
  18, // reference_inputs
]);

/**
 * Collateral (13 inputs, 16 return, 17 total) is a second way for the
 * transaction to spend, so it is described as one — or the transaction is
 * refused.
 *
 * When a script in the transaction fails, the ledger ignores the inputs and
 * outputs entirely and takes the collateral inputs instead, handing back only
 * the collateral return — to whatever address the transaction names. None of
 * that appears in `net` or `toOthers`, which are computed from fields 0 and 1.
 * So a page can put a large UTxO of this wallet into field 13, point the return
 * at itself, attach a script built to fail, and a screen reading only the
 * ordinary path truthfully reports *"leaves the wallet: 0.2 ADA"*. The ledger
 * spends the rest. The signature comes for free: a witness authorises a key,
 * not an input.
 *
 * So the amount at risk is computed and shown, and every way of making that
 * number wrong is a refusal rather than a guess:
 *
 * - a collateral input this wallet cannot value — the set of UTxOs it holds is
 *   open, and one it has not scanned would otherwise count as nobody's;
 * - a collateral return paying anyone but this wallet — then the whole
 *   collateral is at risk, and "minus the return" would understate it;
 * - tokens in the collateral that the return does not give back in full, or a
 *   return naming tokens the collateral never held;
 * - a declared total that disagrees with inputs minus return;
 * - an amount at risk above `COLLATERAL_CAP_LOVELACE` (5 ADA).
 *
 * The cap is the protection, and the printed amount is the worst case under
 * it. The collateral is taken when a script in the transaction fails, and the
 * page built the transaction, so the page decides whether one does. A
 * transaction that declares its own script fails (`is_valid = false`) is
 * refused as well, but that refusal guards little: the flag is outside the
 * signed body, so a page can get a signature on the `true` version and submit
 * `false` with the same witness — or simply attach a script that fails.
 */
function readCollateral(
  b: Map<number, unknown>,
  own: Set<string>,
  ownInputs: ReadonlyMap<string, { lovelace: bigint; assets: Map<string, bigint> }>,
  networkId: 0 | 1,
): CollateralRisk | null {
  const raw = b.get(13);
  if (raw === undefined) {
    if (b.has(16) || b.has(17)) bad("this transaction names a collateral return or total but no collateral");
    return null;
  }
  // A set (13 is `nonempty_set`), plain or tag 258; an empty one is refused.
  const list = setOr(raw, "this transaction's collateral has an unexpected shape");
  if (list.length === 0) bad("this transaction's collateral has an unexpected shape");

  let inLovelace = BigInt(0);
  const inAssets = new Map<string, bigint>();
  const seen = new Set<string>();
  for (const i of list) {
    if (!Array.isArray(i) || i.length < 2) bad("a collateral input has an unexpected shape");
    const ref = `${Buffer.from(i[0] as Buffer).toString("hex")}#${Number(i[1])}`;
    if (seen.has(ref)) bad("this transaction names the same collateral input twice");
    seen.add(ref);
    const held = ownInputs.get(ref);
    if (!held) {
      bad("this transaction puts up collateral this wallet cannot account for — it cannot say what you would lose if the script fails");
    }
    inLovelace += held.lovelace;
    for (const [unit, qty] of held.assets) inAssets.set(unit, (inAssets.get(unit) ?? BigInt(0)) + qty);
  }

  let retLovelace = BigInt(0);
  let retAssets = new Map<string, bigint>();
  if (b.has(16)) {
    const r = readOutput(b.get(16));
    if (!own.has(r.addressHex.toLowerCase())) {
      bad("this transaction sends the collateral return to an address that is not this wallet — if the script fails, all of the collateral is lost");
    }
    if (r.datum) bad("this transaction's collateral return carries a datum — this wallet cannot describe what it is for");
    if (addressNetwork(r.addressHex) !== networkId) bad("this transaction's collateral return is for another network");
    retLovelace = r.lovelace;
    retAssets = r.assets;
  }

  for (const [unit, qty] of inAssets) {
    if ((retAssets.get(unit) ?? BigInt(0)) < qty) {
      bad(
        "this transaction puts up tokens as collateral and does not give them back — if the script fails, they are lost",
        "sign_foreign_collateral_tokens",
      );
    }
  }
  for (const [unit, qty] of retAssets) {
    if (qty > (inAssets.get(unit) ?? BigInt(0))) bad("this transaction's collateral return names tokens the collateral does not hold");
  }
  if (retLovelace > inLovelace) bad("this transaction's collateral return is larger than its collateral");

  const risk = inLovelace - retLovelace;
  if (b.has(17) && asBigInt(b.get(17), "the collateral total") !== risk) {
    bad("this transaction declares a collateral total that does not match its collateral and return");
  }
  // The cap. Printing the amount at risk is not enough on its own: the page
  // that built the transaction also decides whether its script fails, so a
  // 10 000 ADA coin in field 13 with no return is 10 000 ADA the page can
  // burn, under a screen that says so in one line beneath a 0.2 ADA cost.
  // The wallet never offers more than `COLLATERAL_CAP_LOVELACE` from
  // `getCollateral`, and it does not sign for more either.
  if (risk > COLLATERAL_CAP_LOVELACE) {
    bad(
      "this transaction can lose more than 5 ADA of this wallet's collateral if its script fails — this wallet does not put up that much",
      "sign_foreign_collateral_over_cap",
    );
  }
  return { riskLovelace: risk, inputs: list.length };
}

/**
 * Read field 9: what the transaction destroys and what it creates, unit by
 * unit. A quantity of zero is refused — the ledger does not accept one, and a
 * line that creates nothing and destroys nothing is not something this screen
 * can put into words. The signer reads mint only through this function (it runs
 * `summariseTx`), so the screen and the signature cannot read a mint two ways.
 */
function readMint(raw: unknown): { burns: NetChange[]; mints: ForeignMint[] } {
  if (raw === undefined) return { burns: [], mints: [] };
  if (!(raw instanceof Map)) bad("this transaction mints in a shape this wallet cannot read");
  const burns: NetChange[] = [];
  const mints: ForeignMint[] = [];
  for (const [policyRaw, namesRaw] of raw as Map<unknown, unknown>) {
    if (!(policyRaw instanceof Uint8Array)) bad("this transaction mints under a malformed policy id");
    const policyId = Buffer.from(policyRaw).toString("hex");
    if (!/^[0-9a-f]{56}$/.test(policyId)) bad("this transaction mints under a malformed policy id");
    if (!(namesRaw instanceof Map)) bad("this transaction mints in a shape this wallet cannot read");
    for (const [nameRaw, qtyRaw] of namesRaw as Map<unknown, unknown>) {
      if (!(nameRaw instanceof Uint8Array) || nameRaw.length > 32) {
        bad("this transaction mints a token whose name this wallet cannot read");
      }
      const assetNameHex = Buffer.from(nameRaw).toString("hex");
      const qty = asSignedBigInt(qtyRaw, "a mint quantity");
      if (qty === BigInt(0)) bad("this transaction mints zero of a token, which the ledger does not accept", "sign_foreign_mint");
      if (qty < BigInt(0)) {
        burns.push(toNetChange(policyId + assetNameHex, -qty));
        continue;
      }
      mints.push({ unit: policyId + assetNameHex, policyId, assetNameHex, quantity: qty, script: false });
    }
  }
  return { burns, mints };
}

/**
 * Whether a 29-byte reward account is a key-hash account on `networkId`: its
 * header byte has high nibble `0xE` (stake credential is a key hash) and low
 * nibble equal to the network id.
 *
 * Only such an account can be this wallet's. The 28 bytes after the header
 * alone do not say so: under header `0xF_` they are a script hash, and under
 * the other network's id they name an account on a chain this wallet is not
 * on. Counting either as "your staking rewards" would have the screen report a
 * withdrawal that is not this wallet's, and the signer add the stake key for
 * it. The signer (`requiredKeysFor`) reads ownership through this same
 * function, so the two cannot disagree on it.
 */
export function isKeyRewardAccountOn(raw: Uint8Array, networkId: number): boolean {
  return raw.length === 29 && raw[0] >> 4 === 0xe && (raw[0] & 0x0f) === networkId;
}

const REDEEMER_TAGS: readonly RedeemerPurpose[] = ["spend", "mint", "cert", "reward", "vote", "propose"];

function redeemerPointer(tag: unknown, index: unknown): RedeemerUse {
  if (typeof tag !== "number" || !Number.isInteger(tag) || tag < 0 || tag >= REDEEMER_TAGS.length) {
    bad("this transaction runs a script for a purpose this wallet cannot name");
  }
  if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
    bad("this transaction runs a script for an item this wallet cannot find");
  }
  return { purpose: REDEEMER_TAGS[tag], index };
}

/**
 * The redeemers in a witness set, as purpose + pointer, in either encoding the
 * ledger accepts: the Alonzo array `[tag, index, data, ex_units]*` or the
 * Conway map `{[tag, index]: [data, ex_units]}`. A shape outside those two is
 * refused: a redeemer the screen cannot place is a script running for a
 * reason the person was not told.
 */
function readRedeemers(witnessSet: unknown): RedeemerUse[] {
  if (witnessSet === undefined || witnessSet === null) return [];
  if (!(witnessSet instanceof Map)) bad("this transaction's witnesses have a shape this wallet cannot read");
  const raw = (witnessSet as Map<unknown, unknown>).get(5);
  if (raw === undefined) return [];
  const out: RedeemerUse[] = [];
  if (Array.isArray(raw)) {
    for (const r of raw) {
      if (!Array.isArray(r) || r.length !== 4) bad("a redeemer in this transaction has a shape this wallet cannot read");
      out.push(redeemerPointer(r[0], r[1]));
    }
  } else if (raw instanceof Map) {
    for (const [k, v] of raw as Map<unknown, unknown>) {
      if (!Array.isArray(k) || k.length !== 2 || !Array.isArray(v) || v.length !== 2) {
        bad("a redeemer in this transaction has a shape this wallet cannot read");
      }
      out.push(redeemerPointer(k[0], k[1]));
    }
  } else {
    bad("this transaction's redeemers have a shape this wallet cannot read");
  }
  // The array form can name one pointer twice; the ledger counts one. Two
  // copies are a description that cannot say which one runs.
  const seen = new Set<string>();
  for (const r of out) {
    const k = `${r.purpose}#${r.index}`;
    if (seen.has(k)) bad("this transaction gives the same script two redeemers");
    seen.add(k);
  }
  return out;
}

/** Ledger order of inputs (`TxIn`): transaction id bytes, then output index. */
function compareInputRefs(a: string, b: string): number {
  const [ta, ia] = a.split("#");
  const [tb, ib] = b.split("#");
  if (ta !== tb) return ta < tb ? -1 : 1;
  return Number(ia) - Number(ib);
}

/**
 * Ledger order of reward accounts, which a `reward` redeemer index counts in:
 * network first (testnet before mainnet), then the credential — a script hash
 * sorts before a key hash (`ScriptHashObj` is declared first) — then the hash
 * bytes. Raw byte order would put key accounts (`0xE_`) first and point a
 * redeemer at the wrong withdrawal.
 */
function compareRewardAccounts(a: string, b: string): number {
  const ha = parseInt(a.slice(0, 2), 16);
  const hb = parseInt(b.slice(0, 2), 16);
  const na = ha & 0x0f;
  const nb = hb & 0x0f;
  if (na !== nb) return na - nb;
  const ka = ha >> 4 === 0xf ? 0 : 1;
  const kb = hb >> 4 === 0xf ? 0 : 1;
  if (ka !== kb) return ka - kb;
  const ra = a.slice(2);
  const rb = b.slice(2);
  return ra < rb ? -1 : ra > rb ? 1 : 0;
}

/**
 * The foreign actions in `summary` the person has not yet confirmed, by the key
 * each confirmation is recorded under: the reward account (hex) for a foreign
 * withdrawal, `mintConfirmKey(unit)` for a created token — one per unit, never
 * one per policy. Signing stays blocked while this is non-empty — the approval
 * screen disables its Sign button on it, and `signForeignTx` refuses on the
 * same keys (`sign_foreign_withdrawal_unconfirmed`,
 * `sign_foreign_mint_unconfirmed`).
 */
export function unconfirmedForeignActions(summary: TxSummary, confirmed: ReadonlySet<string>): string[] {
  const keys = [
    ...summary.foreignWithdrawalList.map((w) => w.rewardAccountHex),
    ...summary.foreignMintList.map((m) => mintConfirmKey(m.unit)),
  ];
  return keys.filter((k) => !confirmed.has(k));
}

/**
 * Describe a signed-or-unsigned transaction from the wallet's point of view.
 *
 * `ownAddressesHex` and `ownInputRefs` are what make the answer specific to
 * this wallet: without them "net change" is not defined. `ownInputRefs` is the
 * set of `txid#index` the wallet holds, so an input can be attributed without
 * asking the chain what it pays to.
 *
 * `networkId` is the ledger's number for the account's network — `1` mainnet,
 * `0` every testnet. A body naming another one, or paying an address on
 * another one, is refused before anything else is described: the person is
 * looking at a wallet for one network and would be signing for another.
 */
export function summariseTx(
  txCborHex: string,
  ownAddressesHex: Iterable<string>,
  ownInputs: ReadonlyMap<string, { lovelace: bigint; assets: Map<string, bigint> }>,
  networkId: 0 | 1,
  /**
   * UTxOs this wallet owns but the readers do NOT keep as spendable — a
   * reference script at one of its key addresses. The readers drop them
   * (`walletOwnsOutput`), so without this they would not be in `ownInputs` and
   * would count as somebody else's: a tx spending one would show only "1 input
   * not yours", while this wallet's key (justified by any tiny spendable UTxO
   * at the same address) signs the large one away. A transaction that names one
   * of these as an input is refused, because spending it destroys published
   * code and "leaves the wallet: the fee" would be a lie about the real cost.
   */
  heldWithScript: ReadonlyMap<string, { lovelace: bigint; assets: Map<string, bigint> }> = new Map(),
): TxSummary {
  const txBytes = Buffer.from(txCborHex, "hex");
  // Read duplicate keys off the raw bytes before the decoder gets to pick a
  // winner. `@stricahq/cbors` keeps the LATER value of a repeated map key and
  // drops the earlier one silently, so `{… 4:[cert], 4:[] }` would be
  // summarised as carrying no certificate — the cert hidden under a harmless
  // empty duplicate. The same move hides mint (9), network id (15), outputs (1)
  // and collateral (13). The Conway ledger rejects duplicate keys, but that is
  // the node's refusal, after this wallet would already have signed what the
  // screen described wrong, so it is refused here. The walk covers the
  // transaction's LEDGER structure; Plutus data values (an inline datum, a
  // `plutus_data` value, a redeemer's data) are not walked for keys, because
  // the ledger allows a datum's map to repeat one.
  try {
    assertNoDuplicateMapKeys(txBytes);
  } catch (e) {
    if (e instanceof DuplicateMapKeyError) {
      bad("this transaction has a field given twice over — this wallet cannot say which value counts", "sign_foreign_duplicate_key");
    }
    return bad(`this is not a transaction this wallet can read (${(e as Error).message})`);
  }
  let decoded: unknown;
  try {
    decoded = Decoder.decode(txBytes).value;
  } catch (e) {
    return bad(`this is not a transaction this wallet can read (${(e as Error).message})`);
  }
  if (!Array.isArray(decoded) || decoded.length < 1) bad("this is not a transaction");
  const body = decoded[0];
  if (!(body instanceof Map)) bad("this transaction has no body this wallet can read");
  const b = body as Map<number, unknown>;

  for (const key of b.keys()) {
    // `typeof key === "number"` is load-bearing, not a tidy-up. A CBOR text key
    // "4" passes `KNOWN_BODY_KEYS.has(Number("4"))` — it coerces to 4 — while
    // `b.get(4)` looks up the integer 4 and never sees it, so a certificate (or
    // any field) hidden under a string key sails through the allow-list and is
    // then invisible to every reader below.
    //
    // Votes (19) and governance proposals (20) are refused by the same
    // allow-list, under a reason of their own: a page cannot have started
    // either on this wallet's behalf, and "a feature this wallet cannot
    // describe" would tell the person nothing about what was attempted.
    if (key === 19) {
      bad("this transaction casts a governance vote (field 19) — this wallet does not sign those for a website", "sign_foreign_vote");
    }
    if (key === 20) {
      bad("this transaction submits a governance proposal (field 20) — this wallet does not sign those for a website", "sign_foreign_proposal");
    }
    if (typeof key !== "number" || !KNOWN_BODY_KEYS.has(key))
      bad(`this transaction uses a feature this wallet cannot describe (field ${String(key)})`);
  }

  // ── network, first ────────────────────────────────────────────────────────
  const declaredNetwork = b.get(15);
  if (declaredNetwork !== undefined && Number(declaredNetwork) !== networkId) {
    // Name both sides in words: "network id 1" tells a person nothing about
    // which wallet is which, and the message is what they read before deciding
    // the site made a mistake rather than the wallet.
    const name = (id: unknown): string => (Number(id) === 1 ? "mainnet" : "testnet");
    bad(`this transaction is for ${name(declaredNetwork)}, but this wallet is on ${name(networkId)}`);
  }

  // `is_valid = false` is the transaction saying its own script fails. If a
  // script does fail, the ledger takes the collateral and nothing else happens
  // (if none fails, the ledger rejects the mismatch). Refusing it here only
  // stops the honest-looking case. The flag sits beside the body, not in it,
  // so the signature does not cover it — and the page that built the
  // transaction can as easily attach a script that fails. This is not what
  // protects the collateral. What does is the cap in `readCollateral`: this
  // wallet signs no transaction that can lose more than 5 ADA of collateral,
  // and the screen prints the amount under that cap.
  if (decoded.length >= 3 && decoded[2] === false) {
    bad("this transaction declares that its own script fails — signing it gives up its collateral");
  }

  // ── certificates: none ────────────────────────────────────────────────────
  // A certificate does not move money on this screen; it hands over a standing
  // right — the stake to a pool, the vote to a DRep — and this decoder cannot
  // show the person whom it goes to. Counting it under a general warning was
  // a summary that read "leaves the wallet: 0.2 ADA" for a transaction handing
  // the whole voting power to someone else. So none is signed, of any kind.
  // A certificate list that is not a set at all (another tag, a map) is
  // refused as a certificate too: it is something in field 4 the screen
  // cannot read, and an empty set — plain or tag 258 — is the only "none".
  const rawCerts = b.get(4);
  if (rawCerts !== undefined) {
    let n = -1;
    try {
      n = readCborSet(rawCerts).length;
    } catch (e) {
      if (!(e instanceof CborSetError)) throw e;
    }
    if (n !== 0) bad("this transaction carries a certificate (staking, voting or registration) — this wallet does not sign those for a website", "sign_foreign_certificate");
  }

  const own = new Set<string>();
  for (const hex of ownAddressesHex) own.add(hex.toLowerCase());

  // ── required signers (14) and reference inputs (18) ──────────────────────
  // Neither is described on the screen, but each must still be a set the
  // wallet can read: a field in a shape this reader does not recognise is a
  // field it would be passing over unread. The signer matches field 14
  // against the keys it holds (`requiredKeysFor`), through the same helper.
  if (b.has(14)) {
    const signers = uniqueSetOr(b.get(14), "this transaction names its required signers in a shape this wallet cannot read",
      "this transaction names the same required signer twice");
    // `addr_keyhash` is 28 bytes; anything else names no key the signer could match.
    for (const k of signers) {
      if (!(k instanceof Uint8Array) || k.length !== 28) {
        bad("this transaction names its required signers in a shape this wallet cannot read");
      }
    }
  }
  if (b.has(18)) {
    uniqueSetOr(b.get(18), "this transaction names its reference inputs in a shape this wallet cannot read",
      "this transaction names the same reference input twice");
  }

  // ── inputs ────────────────────────────────────────────────────────────────
  // A set, plain or tag 258 (the Conway default, `cborSet.ts`). The same input
  // twice is refused below, by reference, whichever encoding carried it.
  const inputList = setOr(b.get(0), "this transaction has no inputs this wallet can read");
  let spentLovelace = BigInt(0);
  const spentAssets = new Map<string, bigint>();
  let mineCount = 0;
  // The same input twice is refused, as it is for collateral. The ledger
  // spends a UTxO once, but a body in array form can list it twice, and every
  // line below would count this wallet's coin twice — reporting a cost the
  // transaction does not have, which is the wrong number the person agrees to.
  const seenInputs = new Set<string>();
  const foreignInputList: ForeignInput[] = [];
  for (const i of inputList) {
    if (!Array.isArray(i) || i.length < 2) bad("an input has an unexpected shape");
    const txIdHex = Buffer.from(i[0] as Buffer).toString("hex");
    const ix = Number(i[1]);
    if (!/^[0-9a-f]{64}$/.test(txIdHex) || !Number.isSafeInteger(ix) || ix < 0) bad("an input has an unexpected shape");
    const ref = `${txIdHex}#${ix}`;
    if (seenInputs.has(ref)) bad("this transaction names the same input twice");
    seenInputs.add(ref);
    // A UTxO this wallet owns that carries a reference script: the readers keep
    // it out of what can be spent, so it is not in `ownInputs`, but it is not
    // somebody else's either — this wallet's key can sign it away. Refuse,
    // rather than let it pass as a foreign input whose value never enters `net`.
    if (heldWithScript.has(ref)) {
      bad("this transaction spends a coin of yours that publishes a script", "sign_foreign_own_script_input");
    }
    const held = ownInputs.get(ref);
    if (!held) {
      // Someone else's input; it costs this wallet nothing — but this
      // wallet's signature may be what unlocks it, so it is named in full.
      foreignInputList.push({ txId: txIdHex, index: ix, redeemer: false });
      continue;
    }
    mineCount += 1;
    spentLovelace += held.lovelace;
    for (const [unit, qty] of held.assets) {
      spentAssets.set(unit, (spentAssets.get(unit) ?? BigInt(0)) + qty);
    }
  }

  // ── outputs ───────────────────────────────────────────────────────────────
  const rawOutputs = b.get(1);
  if (!Array.isArray(rawOutputs)) bad("this transaction has no outputs this wallet can read");
  let returnedLovelace = BigInt(0);
  const returnedAssets = new Map<string, bigint>();
  const toOthers: Recipient[] = [];
  const toSelfWithDatum: Recipient[] = [];
  // The payment key hashes behind this wallet's own base addresses.
  const ownPaymentHashes = new Set<string>();
  for (const hex of own) {
    if (hex.length === 114 && hex.startsWith("0")) ownPaymentHashes.add(hex.slice(2, 58));
  }
  for (const o of rawOutputs) {
    const { addressHex, lovelace, assets, datum } = readOutput(o);
    const net = addressNetwork(addressHex);
    if (net !== null && net !== networkId) bad("this transaction pays an address on another network");
    // Change is what the wallet will see and spend again after signing, and
    // that is decided by the same function its UTxO reads use
    // (`walletOwnsOutput`), never by a second copy of the rule here. An output
    // to one of its key addresses under a datum is change: the readers keep
    // it, because the ledger ignores a datum on a key-locked input — the LAMP
    // drip-pot pays every claim that way. If the readers skipped it and this
    // counted it, a page could send 95 ADA to the wallet's own address under a
    // datum and the screen would report a 5 ADA cost; with one function the
    // two cannot drift. `readOutput` refuses a reference script outright, so
    // `referenceScript` is false for every output that reaches this line.
    const ownAddress = own.has(addressHex.toLowerCase());
    // One of this wallet's payment keys joined to a stake part that is not its
    // own (key 0x0, script 0x2, pointer 0x4). The coins would stay spendable by
    // this wallet while their stake and vote belong to someone else, and its
    // balance would not show them. The address starts like the person's own,
    // so listing it as a recipient would not be noticed: refused.
    const headerType = parseInt(addressHex.slice(0, 2), 16) >> 4;
    if (
      !ownAddress &&
      (headerType === 0 || headerType === 2 || headerType === 4) &&
      ownPaymentHashes.has(addressHex.slice(2, 58).toLowerCase())
    ) {
      bad("this transaction pays an address that joins your key to someone else's staking part", "sign_foreign_mixed_address");
    }
    const mine = ownAddress && walletOwnsOutput({ addressHex, datum, referenceScript: false });
    if (mine) {
      returnedLovelace += lovelace;
      for (const [unit, qty] of assets) {
        returnedAssets.set(unit, (returnedAssets.get(unit) ?? BigInt(0)) + qty);
      }
      if (datum) {
        toSelfWithDatum.push({
          address: bech32Of(addressHex),
          lovelace,
          assets: [...assets].map(([unit, qty]) => toNetChange(unit, qty)),
          mine: true,
          datum: true,
        });
      }
    } else {
      toOthers.push({
        address: bech32Of(addressHex),
        lovelace,
        assets: [...assets].map(([unit, qty]) => toNetChange(unit, qty)),
        mine: false,
        datum,
        ...(!ownAddress && headerType === 6 && ownPaymentHashes.has(addressHex.slice(2, 58).toLowerCase())
          ? { ownKeyNoStake: true as const }
          : {}),
      });
    }
  }

  // A body with no fee is not a free transaction; showing 0 would be a number
  // the wallet made up.
  if (!b.has(2)) bad("this transaction states no fee");
  const fee = asBigInt(b.get(2), "the fee");

  // ── withdrawals ───────────────────────────────────────────────────────────
  // A withdrawal takes staking rewards out of a reward account and hands them
  // to the transaction to spend. Nothing about that shows up in the inputs, so
  // a summary built from inputs and outputs alone reports a transaction that
  // drains the rewards as costing nothing — and, once a change output is added,
  // as money coming *in*. The reward account says whose rewards these are: one
  // header byte then the 28-byte stake key hash, which is also the last 28
  // bytes of every base address this wallet owns.
  const ownStakeHashes = new Set<string>();
  for (const hex of own) {
    if (hex.length === 114) ownStakeHashes.add(hex.slice(58));
  }
  let withdrawnLovelace = BigInt(0);
  let foreignWithdrawals = 0;
  const foreignWithdrawalList: ForeignWithdrawal[] = [];
  const ownRewardKeyHashes: string[] = [];
  // Every reward account in the body, for the redeemer pointers below.
  const rewardAccountsHex: string[] = [];
  const rawWithdrawals = b.get(5);
  if (rawWithdrawals !== undefined) {
    if (!(rawWithdrawals instanceof Map)) bad("this transaction withdraws in a shape this wallet cannot read");
    for (const [rewardAccount, amount] of rawWithdrawals as Map<unknown, unknown>) {
      if (!(rewardAccount instanceof Uint8Array)) bad("this transaction withdraws from an account this wallet cannot read");
      const raw = Buffer.from(rewardAccount);
      // A reward account is one header byte (0xE_ key, 0xF_ script) and a
      // 28-byte hash. Any other header is not an account the screen can name.
      if (raw.length !== 29 || (raw[0] >> 4 !== 0xe && raw[0] >> 4 !== 0xf)) {
        bad("this transaction withdraws from an account this wallet cannot read");
      }
      // The low nibble is the network: 0 testnet, 1 mainnet. Any other value is
      // no network this screen can name, and would be printed under a guessed
      // prefix as if it were one.
      if ((raw[0] & 0x0f) > 1) {
        bad("this transaction withdraws from an account this wallet cannot read");
      }
      const lovelace = asBigInt(amount, "a withdrawal amount");
      const rewardAccountHex = raw.toString("hex");
      rewardAccountsHex.push(rewardAccountHex);
      // Somebody else's rewards are somebody else's money; they neither arrive
      // here nor leave here. They are still part of what this signature
      // carries — a script account runs its script for the withdrawal, and
      // some count that run as a vote — so each one is named, not counted.
      const stakeHash = raw.subarray(1).toString("hex");
      if (!isKeyRewardAccountOn(raw, networkId) || !ownStakeHashes.has(stakeHash)) {
        foreignWithdrawals += 1;
        foreignWithdrawalList.push({
          rewardAccountHex,
          stakeAddress: bech32.encode((raw[0] & 0x0f) === 1 ? "stake" : "stake_test", bech32.toWords(raw), 1000),
          credential: raw[0] >> 4 === 0xf ? "script" : "key",
          credentialHashHex: stakeHash,
          lovelace,
          redeemer: false,
        });
        continue;
      }
      withdrawnLovelace += lovelace;
      ownRewardKeyHashes.push(stakeHash);
    }
  }

  // ── redeemers ─────────────────────────────────────────────────────────────
  // Which script runs, and for what. The redeemers sit in the witness set, not
  // the body, so a page could swap them after signing; that does not change
  // what the body asks for (the input or the withdrawal is there either way),
  // which is why the items themselves, not the redeemers, are what blocks the
  // signature. The redeemers say which of those items run a Plutus script as
  // far as this request shows; with field 11 in the body the page can still
  // add some after signing (`scriptDataCommitted`).
  const redeemers = readRedeemers(decoded.length >= 2 ? decoded[1] : undefined);
  const sortedInputs = [...seenInputs].sort(compareInputRefs);
  const sortedRewardAccounts = [...rewardAccountsHex].sort(compareRewardAccounts);
  // Mint redeemers point into field 9's policies in ledger order: sorted by
  // policy id bytes, which lowercase hex sorts the same way.
  const { burns, mints: foreignMintList } = readMint(b.get(9));
  const sortedPolicies = b.get(9) instanceof Map
    ? [...(b.get(9) as Map<unknown, unknown>).keys()].map((k) => Buffer.from(k as Uint8Array).toString("hex")).sort()
    : [];
  for (const r of redeemers) {
    if (r.purpose === "spend") {
      const ref = sortedInputs[r.index];
      if (ref === undefined) bad("a script in this transaction points at an input it does not have");
      const hit = foreignInputList.find((f) => `${f.txId}#${f.index}` === ref);
      if (hit) hit.redeemer = true;
    } else if (r.purpose === "reward") {
      const acct = sortedRewardAccounts[r.index];
      if (acct === undefined) bad("a script in this transaction points at a withdrawal it does not have");
      const hit = foreignWithdrawalList.find((f) => f.rewardAccountHex === acct);
      if (hit) hit.redeemer = true;
    } else if (r.purpose === "mint") {
      const policyId = sortedPolicies[r.index];
      if (policyId === undefined) bad("a script in this transaction points at a mint it does not have");
      for (const m of foreignMintList) if (m.policyId === policyId) m.script = true;
    } else {
      // cert, vote, propose: the body has none — certificates, votes and
      // proposals are refused above — so the pointer names nothing.
      bad(`a script in this transaction runs for a ${r.purpose} this transaction does not have`);
    }
  }

  // ── net ───────────────────────────────────────────────────────────────────
  const net: NetChange[] = [];
  const adaOut = spentLovelace + withdrawnLovelace - returnedLovelace;
  if (adaOut !== BigInt(0)) net.push({ ...ADA, amount: adaOut });
  const units = new Set([...spentAssets.keys(), ...returnedAssets.keys()]);
  for (const unit of units) {
    const delta = (spentAssets.get(unit) ?? BigInt(0)) - (returnedAssets.get(unit) ?? BigInt(0));
    if (delta === BigInt(0)) continue;
    net.push(toNetChange(unit, delta));
  }

  // ── inputs that are not this wallet's ─────────────────────────────────────
  // Counted whether or not a script visibly runs: a native script needs no
  // redeemer, no field 11 or 13, and can be supplied by a reference input, so
  // "no Plutus marks" is not "nothing here is unlocked by this signature".
  const foreignInputs = inputList.length - mineCount;

  const countOf = (v: unknown): number => {
    if (v === undefined) return 0;
    if (Array.isArray(v)) return v.length;
    if (v instanceof Set) return v.size;
    if (v instanceof Map) return v.size;
    return bad("this transaction has a field this wallet cannot count");
  };

  return {
    net,
    toOthers,
    toSelfWithDatum,
    fee,
    ownInputs: mineCount,
    totalInputs: inputList.length,
    foreignInputs,
    foreignInputList,
    withdrawals: countOf(b.get(5)),
    foreignWithdrawals,
    foreignWithdrawalList,
    redeemers,
    scriptDataCommitted: b.has(11),
    ownRewardKeyHashes,
    burns,
    foreignMintList,
    collateral: readCollateral(b, own, ownInputs, networkId),
    withdrawalLovelace: withdrawnLovelace,
    expiresAtSlot: b.has(3) ? asBigInt(b.get(3), "the expiry slot") : null,
    validFromSlot: b.has(8) ? asBigInt(b.get(8), "the start slot") : null,
    attachedData: readAttachedData(txBytes, decoded, b.get(7)),
  };
}
