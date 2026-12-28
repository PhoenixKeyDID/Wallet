/**
 * The Blockfrost REST dialect — the face Cnode's own chain access already speaks.
 *
 * This is an adapter, not an indexer. The platform runs Dolos on its own Cardano
 * nodes and Dolos serves `MiniBF`, a Blockfrost-compatible REST API; the point of
 * this file is that the wallet can read from that instead of from a public
 * third-party service, without a second copy of the chain logic. Blockfrost SaaS
 * speaks the same dialect, so the same code reaches either — the dialect is what
 * is implemented here, not a vendor.
 *
 * **What is verified and what is not.** The request shapes and field names below
 * are Blockfrost's documented API, which is stable and public. Byte-level parity
 * between that documentation and a specific Dolos build is **not** verified here
 * and must not be claimed: Cnode's own spec marks it `[VERIFY-ON-BUILD]` and
 * says in as many words not to assume 100% parity. Nothing in this repo can
 * settle that, because the MiniBF port is bound to loopback on the machines that
 * run it (`INV-không-mở-cổng-thừa`) and is not reachable from here. What this
 * file does is make the wallet ready for the endpoint the moment one exists, and
 * fail loudly rather than quietly if a field is missing when it arrives.
 *
 * **Two shape differences that would be silent bugs if unhandled**, both handled
 * below and both tested:
 *
 * - **Amounts are a list, and lovelace is an entry in it.** Koios returns a
 *   `balance` string plus a separate asset list; Blockfrost returns one array
 *   whose `unit` is either the literal `lovelace` or `policyId + assetNameHex`
 *   concatenated. Reading the first entry as ADA works right up until an address
 *   holds a token, and then it reports somebody's token count as their money.
 * - **An address that has never been used is a `404`, not an empty balance.**
 *   Treating that as an error breaks the address scan, which asks about
 *   addresses precisely because it does not yet know whether they were used;
 *   every scan would stop at the first unused address and under-report the
 *   wallet. Treating *every* 404 as empty would be the opposite mistake, so it
 *   is narrowed to the two endpoints where "not on chain yet" is a real answer.
 */
import "../node-globals";
import { Buffer } from "buffer";
import BigNumber from "bignumber.js";
import { types as tyTypes, utils as tyUtils } from "@stricahq/typhonjs";
import { ProviderUnreachableError } from "./provider";
import type { AddressBalance } from "./provider";
import { SUBMIT_DETAIL_LIMIT, SubmitRejectedError } from "./submitError";
import { addressHexOf, readChainDatum, walletOwnsOutput, walletOwnsRefScriptOutput, type WalletInput } from "./ownUtxo";

type ProtocolParams = tyTypes.ProtocolParams;

/** The lovelace entry's `unit`, spelled out rather than inferred from length. */
const LOVELACE = "lovelace";

export type BlockfrostEndpoint = { base: string; projectId?: string };

/** Marks a `404` that means "this address has never appeared on chain". */
export class NotOnChainError extends Error {
  constructor(path: string) {
    super(`${path} → not on chain`);
    this.name = "NotOnChainError";
  }
}

/**
 * A redirect is refused here, with a sentence that names the real cause.
 *
 * Under `redirect: "manual"` a browser hands back an opaque response — status
 * `0`, type `opaqueredirect` — while Node hands back the real 3xx. Both shapes
 * are checked because this module is compiled into a browser bundle and
 * exercised under Node in the test suite, and a check that only understood one
 * of them would pass its tests and do nothing where it matters.
 *
 * The browser shape is conditional, and the condition is worth stating so
 * nobody reads a `TypeError` here as proof that this guard is inert. A CORS
 * check runs before redirect handling, and every chain call from an extension
 * page is cross-origin — so a 3xx that carries no `access-control-allow-origin`
 * becomes a network error, and `fetch` rejects rather than returning anything
 * for this function to look at. That path lands in `ProviderUnreachableError`,
 * which says the request did not arrive about a server that answered. It is not
 * a regression — `redirect: "follow"` wants the same header on the 3xx, so the
 * old behaviour was identical — and it is not something this function can fix
 * from inside. **Not measured in a real browser**: that paragraph is read off
 * the Fetch standard, and the cases in `__tests__/noRedirect.test.ts` build
 * `Response` objects by hand under Node. What is measured is the shape handling
 * — both shapes reach the throw. What is not is which of the two a browser
 * actually produces for a cross-origin 3xx.
 *
 * Kept out of the `catch` deliberately. Wrapping it as `ProviderUnreachableError`
 * would say the request never arrived, about a server that answered — the same
 * wrong fact `validateChainSource` refuses a credentialed URL to avoid.
 */
export function assertNoRedirect(res: Response, path: string, base: string): void {
  const redirected = res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400);
  if (!redirected) return;
  throw new Error(
    `Chain endpoint ${path} answered a redirect. The receive screen names ` +
      `${new URL(base).host} as the host that sees the addresses this wallet looks up, and ` +
      `following a redirect would make that sentence false. Point the endpoint at its final address.`,
  );
}

async function bf<T>(
  ep: BlockfrostEndpoint,
  path: string,
  init?: { method?: string; body?: BodyInit; contentType?: string },
): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (ep.projectId) headers.project_id = ep.projectId;
  if (init?.contentType) headers["content-type"] = init.contentType;

  let res: Response;
  try {
    res = await fetch(`${ep.base}${path}`, {
      method: init?.method ?? "GET",
      headers,
      body: init?.body,
      /**
       * A redirect must be refused, and refused in its own words.
       *
       * `chainReadHost` names this endpoint's host on the receive screen, and
       * the sentence around it says whoever runs that host sees the addresses
       * being queried. `fetch` follows redirects by default, so an endpoint
       * answering `302` would move every query to a host the screen never
       * names — the sentence stays specific and becomes false, which is worse
       * than saying nothing.
       *
       * `manual`, not `error`. `error` rejects with the same `TypeError` a dead
       * socket produces, so the `catch` below would report that the request
       * never arrived — about a server that answered. That is the exact
       * confusion `validateChainSource` was extended to prevent, recreated one
       * file away, and this time about a machine that really is up: a proxy
       * normalising a trailing slash in front of a self-hosted node is an
       * ordinary `302`, not a misconfiguration.
       */
      redirect: "manual",
    });
  } catch (cause) {
    // Same reasoning as the Koios path: a `TypeError` from `fetch` says nothing
    // about the server, and calling it silence is a wrong fact stated
    // confidently. See `ProviderUnreachableError`.
    throw new ProviderUnreachableError(`Chain endpoint ${path}`, cause);
  }
  assertNoRedirect(res, path, ep.base);
  if (res.status === 404) throw new NotOnChainError(path);
  if (!res.ok) {
    // Blockfrost puts a reason in the body and it is the only useful thing a
    // person has when a call is rejected — a bad key, a wrong network, a rate
    // limit. Replacing it with the status alone throws that away.
    const text = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`Chain endpoint ${path} → HTTP ${res.status}${text ? `: ${text}` : ""}`);
  }
  return (await res.json()) as T;
}

/**
 * Ceilings identical to the Koios path's, and for the identical reason.
 *
 * Duplicated deliberately rather than shared: these bound a *response*, and each
 * source is a separate response to bound. A shared table would make it look as
 * though one check covers both, which is exactly the reading that leaves the
 * second source unchecked when someone adds a third.
 */
const PARAM_CEILING = {
  minFeeA: 440,
  minFeeB: 1_600_000,
  stakeKeyDeposit: 20_000_000,
  utxoCostPerByte: 43_100,
  collateralPercent: 1_500,
  priceSteps: 0.001,
  priceMem: 0.6,
  minFeeRefScriptCostPerByte: 150,
} as const;

function checked(name: keyof typeof PARAM_CEILING, raw: string | number | undefined): BigNumber {
  if (raw === undefined || raw === null) {
    throw new Error(`the chain endpoint returned no ${name}`);
  }
  const v = new BigNumber(raw);
  if (!v.isFinite() || v.isNegative() || v.isGreaterThan(PARAM_CEILING[name])) {
    throw new Error(`the chain endpoint returned an implausible ${name}: ${String(raw)}`);
  }
  return v;
}

export async function bfProtocolParams(ep: BlockfrostEndpoint): Promise<ProtocolParams> {
  const p = await bf<{
    min_fee_a?: number;
    min_fee_b?: number;
    key_deposit?: string | number;
    coins_per_utxo_size?: string | number;
    collateral_percent?: number;
    price_step?: string | number;
    price_mem?: string | number;
    max_tx_size?: number;
    max_val_size?: string | number;
    min_fee_ref_script_cost_per_byte?: number;
  }>(ep, "/epochs/latest/parameters");
  if (p.max_tx_size === undefined || p.max_val_size === undefined) {
    throw new Error("the chain endpoint returned no transaction size limits");
  }
  return {
    minFeeA: checked("minFeeA", p.min_fee_a),
    minFeeB: checked("minFeeB", p.min_fee_b),
    stakeKeyDeposit: checked("stakeKeyDeposit", p.key_deposit),
    utxoCostPerByte: checked("utxoCostPerByte", p.coins_per_utxo_size),
    collateralPercent: checked("collateralPercent", p.collateral_percent ?? 150),
    priceSteps: checked("priceSteps", p.price_step ?? 0),
    priceMem: checked("priceMem", p.price_mem ?? 0),
    maxTxSize: p.max_tx_size,
    maxValueSize: Number(p.max_val_size),
    minFeeRefScriptCostPerByte: checked("minFeeRefScriptCostPerByte", p.min_fee_ref_script_cost_per_byte ?? 15),
  };
}

type LatestBlock = { slot?: number | null; height?: number | null };

/**
 * Absolute slot of the tip.
 *
 * Blockfrost's `slot` is the absolute slot, the same coordinate Koios calls
 * `abs_slot`. Named here so nobody later "fixes" it into `epoch_slot`, which
 * counts from the start of the epoch and would set every transaction's validity
 * interval to a moment days in the past.
 */
export async function bfTipSlot(ep: BlockfrostEndpoint): Promise<number> {
  const b = await bf<LatestBlock>(ep, "/blocks/latest");
  if (typeof b.slot !== "number") throw new Error("the chain endpoint returned no tip slot");
  return b.slot;
}

export async function bfTipBlockHeight(ep: BlockfrostEndpoint): Promise<number> {
  const b = await bf<LatestBlock>(ep, "/blocks/latest");
  if (typeof b.height !== "number") {
    throw new Error("the chain endpoint returned no tip block height");
  }
  return b.height;
}

type Amount = { unit?: unknown; quantity?: unknown };

function splitUnit(unit: string): { policyId: string; assetNameHex: string } {
  // A policy id is 28 bytes — 56 hex characters — and the asset name is whatever
  // follows. A shorter unit is not a policy id at all, and quietly slicing it
  // would produce a plausible-looking asset that does not exist.
  if (unit.length < 56) throw new Error(`the chain endpoint returned a malformed asset unit: ${unit}`);
  return { policyId: unit.slice(0, 56), assetNameHex: unit.slice(56) };
}

function readAmounts(
  amounts: Amount[],
  onLovelace: (q: bigint) => void,
  onAsset: (unit: string, policyId: string, assetNameHex: string, q: bigint) => void,
): void {
  for (const a of amounts) {
    if (typeof a.unit !== "string" || typeof a.quantity !== "string") {
      throw new Error("the chain endpoint returned an amount with no unit or quantity");
    }
    const q = BigInt(a.quantity);
    if (a.unit === LOVELACE) {
      onLovelace(q);
      continue;
    }
    const { policyId, assetNameHex } = splitUnit(a.unit);
    onAsset(a.unit, policyId, assetNameHex, q);
  }
}

export async function bfAddressBalance(
  ep: BlockfrostEndpoint,
  addresses: string[],
): Promise<AddressBalance> {
  let lovelace = BigInt("0");
  const byUnit = new Map<string, { policyId: string; assetNameHex: string; quantity: bigint }>();

  // One request per address: Blockfrost has no batch address endpoint, which is
  // a real cost difference against Koios and is stated rather than hidden. It is
  // also why `anyAddressFunded` keeps its early exit — a gap scan over an empty
  // account should stop, not walk the whole window.
  for (const addr of addresses) {
    let row: { amount?: Amount[] };
    try {
      row = await bf<{ amount?: Amount[] }>(ep, `/addresses/${encodeURIComponent(addr)}`);
    } catch (e) {
      // An address nobody has ever paid holds nothing. That is an answer, not a
      // failure — and reporting it as a failure is what would stop an address
      // scan at its first unused address.
      if (e instanceof NotOnChainError) continue;
      throw e;
    }
    // Same rule as `bfUtxos` below, and stated separately because the cost is
    // different: this one only misinforms. An address row with no `amount` is
    // not an empty address — `amount` is where the lovelace lives, so a row
    // without it did not answer. Reading it as zero would show a funded wallet
    // as empty, and a gap scan would read it as an unused address and stop.
    if (!Array.isArray(row.amount)) {
      throw new Error(
        `the chain endpoint returned an address row with no amount — the balance of ` +
          `${addr.slice(0, 12)}… is unknown, and reporting it as empty would hide funds`,
      );
    }
    readAmounts(
      row.amount,
      (q) => (lovelace += q),
      (unit, policyId, assetNameHex, q) => {
        const prev = byUnit.get(unit);
        byUnit.set(unit, { policyId, assetNameHex, quantity: (prev?.quantity ?? BigInt("0")) + q });
      },
    );
  }
  return { lovelace, assets: [...byUnit].map(([unit, v]) => ({ unit, ...v })) };
}

/** Blockfrost's page size ceiling: `count` above 100 is refused. */
export const BF_PAGE = 100;
/** Past this many pages the read stops with an error rather than walk forever. */
const BF_MAX_PAGES = 1000;

/**
 * Every row of a paged list, not the first page of it.
 *
 * A list endpoint answers at most `BF_PAGE` rows. Reading one page of an
 * address's UTxOs is not a smaller wallet: the coins on page two are still this
 * wallet's, and a signing screen that does not know them labels them a
 * stranger's while the key it signs with opens them. A page holding fewer than
 * `BF_PAGE` rows is the last; a list that never ends is an error, not a total.
 */
async function bfAllPages<T>(ep: BlockfrostEndpoint, path: string): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; page <= BF_MAX_PAGES; page++) {
    let rows: unknown;
    try {
      rows = await bf<unknown>(ep, `${path}?count=${BF_PAGE}&page=${page}`);
    } catch (e) {
      // A 404 on the first page is the chain saying "nothing here" and the
      // caller may read it as empty. A 404 after rows were already read is not
      // that: passing it up as `NotOnChainError` would turn 100 coins read into
      // none at all, with no error, so it stops the read instead.
      if (page > 1 && e instanceof NotOnChainError) {
        throw new Error(`Chain endpoint ${path} answered 404 on page ${page} after ${all.length} rows — the list is not read whole`);
      }
      throw e;
    }
    if (!Array.isArray(rows)) throw new Error(`Chain endpoint ${path} answered a page that is not a list`);
    all.push(...(rows as T[]));
    if (rows.length < BF_PAGE) return all;
  }
  throw new Error(`Chain endpoint ${path} still had rows after ${BF_MAX_PAGES} pages — the list is not read whole`);
}

/** Spendable UTxOs only — the shape every transaction builder takes. */
export async function bfUtxos(
  ep: BlockfrostEndpoint,
  addresses: string[],
): Promise<WalletInput[]> {
  return (await bfOwnedUtxos(ep, addresses)).spendable;
}

/**
 * The Blockfrost reader's UTxOs split into spendable and the reference-script
 * ones this wallet owns but never spends (`walletOwnsRefScriptOutput`). The
 * mirror of the Koios path's `fetchOwnedUtxos`: one read answers both the
 * builder and the foreign-tx screen.
 */
export async function bfOwnedUtxos(
  ep: BlockfrostEndpoint,
  addresses: string[],
): Promise<{ spendable: WalletInput[]; refScript: WalletInput[] }> {
  const out: WalletInput[] = [];
  const refScript: WalletInput[] = [];
  for (const addr of addresses) {
    let rows: Array<{
      tx_hash?: string;
      output_index?: number;
      amount?: Amount[];
      address?: string;
      inline_datum?: unknown;
      data_hash?: unknown;
      reference_script_hash?: unknown;
    }>;
    try {
      rows = await bfAllPages(ep, `/addresses/${encodeURIComponent(addr)}/utxos`);
    } catch (e) {
      if (e instanceof NotOnChainError) continue;
      throw e;
    }
    for (const r of rows) {
      if (typeof r.tx_hash !== "string" || typeof r.output_index !== "number") {
        throw new Error("the chain endpoint returned an unspent output with no id");
      }
      // The one rule the Koios path, the CIP-30 path and the approval screen
      // share (`walletOwnsOutput`): a reference script is skipped; a datum —
      // inline, or by hash in `data_hash` — is kept on a key-locked output,
      // because the ledger ignores it there and the LAMP drip-pot pays every
      // claim to a key address under one, and skipped on a script-locked one.
      // Blockfrost sets `data_hash` beside `inline_datum` too (the hash of the
      // inline one), so the inline datum is read first.
      const chainDatum = readChainDatum(r.inline_datum, r.data_hash, `${r.tx_hash}#${r.output_index}`);
      const address = tyUtils.getAddressFromString(r.address ?? addr) as tyTypes.ShelleyAddress;
      const facts = {
        addressHex: addressHexOf(address),
        datum: chainDatum !== undefined,
        referenceScript: r.reference_script_hash != null,
      };
      const spendable = walletOwnsOutput(facts);
      const refScriptOwned = !spendable && walletOwnsRefScriptOutput(facts);
      if (!spendable && !refScriptOwned) {
        continue;
      }
      // The same distinction the Koios path draws on `asset_list`, on the field
      // that carries it here. `?? []` reads "this output holds nothing" out of a
      // response that did not say — and every Blockfrost-shaped output has an
      // `amount`, because that is where the lovelace lives too. A missing one is
      // a shape change, and reading it as an empty output is the more expensive
      // half of the pair: a wrong balance misinforms, a wrong input builds a
      // transaction the ledger rejects, so the wallet stops sending and blames a
      // ledger rule.
      //
      // Blockfrost is also the endpoint a self-hosted Dolos serves, and the
      // whole point of allowing that is that it is not Blockfrost — so "the
      // vendor would never" is not an argument available here.
      if (!Array.isArray(r.amount)) {
        throw new Error(
          `the chain endpoint returned an unspent output (${r.tx_hash}#${r.output_index}) with ` +
            `no amount — what it holds is unknown, and spending it as if it were empty would ` +
            `build a transaction the ledger rejects`,
        );
      }
      let amount = new BigNumber(0);
      const tokens: tyTypes.Token[] = [];
      readAmounts(
        r.amount,
        (q) => (amount = new BigNumber(q.toString())),
        (_unit, policyId, assetNameHex, q) =>
          tokens.push({
            policyId,
            assetName: assetNameHex,
            amount: new BigNumber(q.toString()),
          }),
      );
      (spendable ? out : refScript).push({
        txId: r.tx_hash,
        index: r.output_index,
        amount,
        tokens,
        address,
        ...(chainDatum ? { chainDatum } : {}),
      });
    }
  }
  return { spendable: out, refScript };
}

/**
 * Submit signed transaction bytes.
 *
 * The body is raw CBOR, not hex and not JSON — the same as the Koios path, and
 * the same trap: sending hex gets a rejection whose text is about malformed CBOR
 * rather than about the wallet having sent the wrong thing.
 */
export async function bfSubmitTx(ep: BlockfrostEndpoint, signedCborHex: string): Promise<string> {
  const headers: Record<string, string> = { "content-type": "application/cbor" };
  if (ep.projectId) headers.project_id = ep.projectId;
  const body = Buffer.from(signedCborHex, "hex");

  let res: Response;
  try {
    res = await fetch(`${ep.base}/tx/submit`, {
      method: "POST",
      headers,
      body: body as unknown as BodyInit,
      // See the read path above. A submit that silently lands on a different
      // host than the one named on screen is the same wrong fact, carrying a
      // signed transaction.
      redirect: "manual",
    });
  } catch (cause) {
    throw new ProviderUnreachableError("Chain endpoint /tx/submit", cause);
  }
  assertNoRedirect(res, "/tx/submit", ep.base);
  const text = (await res.text()).trim();
  if (!res.ok) {
    // Same type as the Koios path. Two submit endpoints that report a rejection
    // in two different shapes is how a caller ends up filtering one of them —
    // and the one it misses is the one whose users get sent to look up a hash
    // that was never created. See `submitError.ts`.
    throw new SubmitRejectedError(res.status, text.slice(0, SUBMIT_DETAIL_LIMIT), "Chain endpoint /tx/submit");
  }
  const hash = text.replace(/^"|"$/g, "");
  if (!/^[0-9a-f]{64}$/i.test(hash)) {
    throw new Error(`Chain endpoint /tx/submit returned no tx hash: ${text.slice(0, SUBMIT_DETAIL_LIMIT)}`);
  }
  return hash.toLowerCase();
}
