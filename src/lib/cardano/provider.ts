/**
 * Chain data provider — Koios (public, key-less) for protocol params and
 * watch-only address balances/UTxOs.
 *
 * Why Koios and not Blockfrost: Blockfrost needs a project key that must not be
 * exposed to the browser. Koios is a free public REST indexer, so a read-only
 * client call needs nothing kept secret. When the PhoenixKey backend exposes a
 * UTxO/params proxy (`PhoenixKey-Wallet-API-v2`), swap `PROVIDER_BASE` for it.
 *
 * **This file used to say Koios has permissive CORS. Measured 2026-09-08, it
 * does not** — and the wrong half is the half that decides whether a browser can
 * use it at all. All three hosts answer a preflight with
 * `access-control-allow-origin: *` and then omit that header from the response
 * that carries the data, so a page gets a `TypeError` while `curl` gets `200`
 * and the rows. The extension is unaffected: `host_permissions` puts its
 * requests outside the same-origin rules entirely. A page is not, which is why
 * `ProviderUnreachableError` below refuses to describe this as silence from the
 * indexer.
 */
import "../node-globals";
import { Buffer } from "buffer";
import BigNumber from "bignumber.js";
import { types as tyTypes, utils as tyUtils } from "@stricahq/typhonjs";

type ProtocolParams = tyTypes.ProtocolParams;
import type { PhoenixNetwork } from "./address";
import { TX_TTL_SLOTS } from "./expiry";
import { getChainSource, resolveKoiosRoot } from "./chainSource";
import { koiosRootFromEnv, koiosRootVariables, readBuildEnv } from "./chainEnv";
import { addressHexOf, readChainDatum, walletOwnsOutput, walletOwnsRefScriptOutput, type WalletInput } from "./ownUtxo";
import { SUBMIT_DETAIL_LIMIT, SubmitRejectedError } from "./submitError";
import {
  bfProtocolParams,
  bfTipSlot,
  bfTipBlockHeight,
  bfAddressBalance,
  bfOwnedUtxos,
  bfSubmitTx,
  assertNoRedirect,
} from "./blockfrost";

const KOIOS_BASE: Record<"mainnet" | "preprod" | "preview", string> = {
  mainnet: "https://api.koios.rest/api/v1",
  preprod: "https://preprod.koios.rest/api/v1",
  preview: "https://preview.koios.rest/api/v1",
};

/**
 * The one host this wallet contacts that is not a chain indexer.
 *
 * It lives in this file rather than beside the code that uses it because this
 * file is the single answer to "who can this wallet talk to":
 * `scripts/check-extension-package.mjs` requires every host in the extension's
 * `host_permissions` to appear as a URL literal *here*, and CODEOWNERS gates
 * this file. Putting the constant next to `price.ts` would either break that
 * gate or force it to read a second file — and a gate that reads two files is a
 * gate with two places to forget.
 *
 * What the request carries: the string `cardano` and a currency code. No
 * address, no balance, no wallet identifier — the price of ADA is the same
 * whether or not the asker holds any. What the other end sees is an IP and the
 * fact that somebody asked. That is a smaller exposure than the indexer, which
 * necessarily sees the addresses; it is not zero, which is why it is written
 * down here and in §10 rather than left to be inferred from a fetch call.
 */
export const PRICE_BASE = "https://api.coingecko.com/api/v3";

/**
 * The host balance lookups actually go to, for the privacy note to name.
 *
 * The note used to say "Koios" as a constant, and it was a privacy claim — the
 * kind a reader acts on, by deciding whether to paste an address at all. The
 * moment the endpoint became configurable, that constant could be wrong while
 * still sounding specific, which is worse than saying nothing: it names an
 * organisation that may never see the query, and hides the one that does.
 *
 * `null` when this build asks nobody: `koiosBase` refuses before any request.
 */
export function chainReadHost(network: PhoenixNetwork): string | null {
  const src = getChainSource(network);
  if (src.kind === "blockfrost") {
    try {
      return new URL(src.base).host;
    } catch {
      return src.base;
    }
  }
  try {
    return new URL(koiosBase(network)).host;
  } catch {
    return null;
  }
}

function publicKoiosBase(network: PhoenixNetwork): string {
  if (network === 1) return KOIOS_BASE.mainnet;
  if (network === 2) return KOIOS_BASE.preview;
  return KOIOS_BASE.preprod;
}

/** This build's Koios root is missing or malformed. The words are for whoever builds the page. */
export class KoiosBaseError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "KoiosBaseError";
    this.cause = cause;
  }
}

/**
 * Thrown on a web page built without a Koios root it can read.
 *
 * The public hosts are not a fallback for a page: the browser discards their
 * replies (no `access-control-allow-origin`), and the request would still have
 * told them the stake address. So the page asks nobody and says which variable
 * is missing, instead of reporting a healthy server as unreachable.
 */
export class KoiosBaseMissingError extends KoiosBaseError {
  constructor(network: PhoenixNetwork) {
    super(
      `No Koios endpoint this page can read. A browser discards replies from the public Koios ` +
        `hosts, so set ${koiosRootVariables(network)} to a proxy on this site (for example ` +
        `/koios-api/preprod) or to a server that allows cross-origin reads.`,
    );
    this.name = "KoiosBaseMissingError";
  }
}

/** An ordinary web page, as opposed to an extension page, a server or a test runner. */
function onWebPage(): boolean {
  const at = (globalThis as { location?: Location }).location;
  return at?.protocol === "https:" || at?.protocol === "http:";
}

/**
 * Where Koios-only reads go: always an absolute URL, `/api/v1` included.
 *
 * Read per call rather than cached. The values are string constants once a
 * bundler has run, so there is nothing expensive to save.
 */
function koiosBase(network: PhoenixNetwork): string {
  const root = koiosRootFromEnv(network, readBuildEnv());
  if (!root) {
    if (onWebPage()) throw new KoiosBaseMissingError(network);
    return publicKoiosBase(network);
  }
  try {
    return `${resolveKoiosRoot(root, onWebPage() ? location.origin : null)}/api/v1`;
  } catch (err) {
    throw new KoiosBaseError((err as Error).message, err);
  }
}

/**
 * Thrown when Koios answered successfully with only part of the answer.
 *
 * Separate from a plain network error because it is the opposite failure: the
 * request worked, the JSON parses, and the array is the wrong length. A wallet
 * that treats it as data reports a balance smaller than the truth and offers
 * coin selection over UTxOs the account does not appear to have — the failure a
 * person reads as "my money is gone".
 */
export class KoiosTruncatedError extends Error {
  /** `total` is `null` when the server never said — the caller only knows
   *  that the list kept going past `got`. */
  constructor(path: string, got: number, total: number | null) {
    super(`Koios ${path} returned ${got} of ${total ?? `more than ${got}`} rows`);
    this.name = "KoiosTruncatedError";
  }
}

/**
 * A bound the *caller* asked for — not a bound the server imposed.
 *
 * The difference is the whole reason this exists. `KoiosTruncatedError` below
 * catches a server that answered part of an unbounded question, which for a
 * balance or a UTxO set is a wrong number wearing the clothes of a right one.
 * But "the most recent 25 transactions" is a question that is *complete* at 25,
 * and PostgREST answers a deliberate `limit` with the same `206` and the same
 * short content-range as a truncation. Without a way to say which was asked,
 * either the guard fires on every paged read, or it is switched off for all of
 * them.
 *
 * Measured 2026-09-06 on the live indexer, and both halves matter:
 * `/address_txs` unbounded on a busy script address answered **HTTP 504** after
 * two minutes, and on an ordinary address answered `200` with rows ordered
 * newest-first; the same request with `limit=5&order=block_height.desc`
 * answered `206 content-range: 0-4/34` in under a second. So the bound is not
 * only about the guard — unbounded is the shape that does not come back.
 */
/**
 * PostgREST's own ceiling on rows per response, measured twice against the live
 * indexer (2026-09-05 `/pool_list` → `0-999/6163`; 2026-09-08 the same endpoint
 * asked for 2000 → `206 content-range: 0-999/6163`). Asking for more does not
 * get more; it gets a short answer that looks like an answer.
 */
export const KOIOS_ROW_CAP = 1000;

/**
 * The request never came back in a form this code could read.
 *
 * Its own category because it is the one failure where **nothing is known about
 * the server**. An HTTP error is the server speaking; this is `fetch` refusing
 * to hand anything over, and it covers two situations a browser deliberately
 * makes indistinguishable: the request never arrived, or a reply *did* arrive
 * and the browser discarded it for lacking cross-origin permission. No status,
 * no body, and no way to tell those apart from inside a page.
 *
 * Collapsing this into "the indexer did not answer" is a wrong fact stated
 * confidently, and an expensive one — see the header of this file for what the
 * indexer actually does. Anyone debugging the old message checks the indexer,
 * finds it healthy, and stops.
 */
export class ProviderUnreachableError extends Error {
  constructor(path: string, cause?: unknown) {
    super(
      `${path} → no readable reply: the request did not arrive, or a reply did and the ` +
        `browser discarded it for lacking cross-origin permission. Both look identical here.`,
    );
    this.name = "ProviderUnreachableError";
    this.cause = cause;
  }
}

export type KoiosPage = {
  limit: number;
  /** PostgREST ordering, e.g. `block_height.desc`. Ask explicitly: a page of
   *  "some rows" is only the newest ones if the server was told to sort. */
  order?: string;
  /** Rows to skip. Only meaningful together with `order`: without a sort the
   *  server is free to hand back a different "first N" on every request. */
  offset?: number;
  /** PostgREST column filters, e.g. `{ ticker: "ilike.*gst*" }`. Applied by the
   *  server, so the count in `content-range` is the count of matching rows. */
  filters?: Record<string, string>;
};

export async function koios<T>(
  network: PhoenixNetwork,
  path: string,
  body?: unknown,
  page?: KoiosPage,
): Promise<T> {
  if (page && (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > KOIOS_ROW_CAP)) {
    // These are exported library functions: a caller outside this repo can ask
    // for 5000 rows, and PostgREST would answer with 1000 and a `206` that the
    // guard below would now correctly reject — but refusing up front says which
    // number is impossible instead of reporting a truncation for a question
    // that could never have been answered.
    throw new Error(`Koios ${path} → a page must be 1..${KOIOS_ROW_CAP} rows, not ${page.limit}`);
  }
  const offset = page?.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error(`Koios ${path} → offset must be a whole number ≥ 0, not ${offset}`);
  }
  const query = page
    ? "?" +
      [
        ...Object.entries(page.filters ?? {}).map(
          ([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`,
        ),
        `limit=${encodeURIComponent(String(page.limit))}`,
        ...(page.order ? [`order=${encodeURIComponent(page.order)}`] : []),
        ...(offset ? [`offset=${offset}`] : []),
      ].join("&")
    : "";
  // `fetch` rejects with a bare `TypeError` for everything that stops a reply
  // from reaching this code, and that class of failure says nothing about the
  // server. Naming it here rather than letting a `TypeError` travel upward is
  // what lets a screen stop claiming the indexer stayed silent when it did not.
  let res: Response;
  // Resolved outside the `try`: a missing or malformed endpoint is a mistake in
  // the build, and must not be reported as a server that did not answer.
  const base = koiosBase(network);
  try {
    res = await fetch(`${base}${path}${query}`, {
      method: body ? "POST" : "GET",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        // Koios is PostgREST, and PostgREST caps a response at 1000 rows without
        // saying so in the status: measured 2026-09-05 on `/pool_list`, HTTP 200
        // with `content-range: 0-999/*` and exactly 1000 rows, the other 5163
        // simply absent. Asking for an exact count is what makes the cap visible
        // — the same request answers `206` with `content-range: 0-999/6163`.
        prefer: "count=exact",
      },
      body: body ? JSON.stringify(body) : undefined,
      // The same refusal the configurable endpoint gets, on the path the
      // default build actually takes. The argument for it — the receive screen
      // names a host and a followed redirect makes that sentence false — does
      // not become weaker because this host happens to be the built-in one, and
      // protecting only the path somebody had to opt into would leave the
      // common case uncovered.
      redirect: "manual",
    });
  } catch (cause) {
    throw new ProviderUnreachableError(`Koios ${path}`, cause);
  }
  assertNoRedirect(res, `Koios ${path}`, base);
  // `res.ok` covers 200–299, so it is true for the 206 that says "partial".
  // Checking the range rather than the status is what closes that.
  if (!res.ok) throw new Error(`Koios ${path} → HTTP ${res.status}`);

  // A short answer to a question that asked to be short is not a truncated
  // answer — but "shorter than the caller asked for" still is, and switching the
  // guard off entirely loses that second case. PostgREST caps at 1000 rows no
  // matter what: measured 2026-09-08, `/pool_list?limit=2000` answered
  // `206 content-range: 0-999/6163`. So the bar moves rather than disappears —
  // the answer must reach whichever is smaller, the total or what was asked.
  // A page that starts at `offset` can only owe what lies past it, and the
  // rows it did return are counted from where the range starts, not from 0.
  // `*/N` is "no rows here, N in all": the page that starts where the list ends.
  const range = res.headers?.get("content-range")?.trim() ?? "";
  const m = /^(?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(range);
  // `0-999/*`: some rows, total unknown. The total was asked for, so something on
  // the way dropped the request header. Rows that fill a whole capped response to
  // an unbounded question are then as likely cut as complete.
  const uncounted = /^(?:(\d+)-(\d+)|\*)\/\*$/.exec(range);
  if (m) {
    const got = m[1] === undefined ? 0 : Number(m[2]) - Number(m[1]) + 1;
    const total = Number(m[3]);
    const wanted = page ? Math.min(Math.max(total - offset, 0), page.limit) : total;
    if (got < wanted) throw new KoiosTruncatedError(path, got, wanted);
  } else if (uncounted) {
    const got = uncounted[1] === undefined ? 0 : Number(uncounted[2]) - Number(uncounted[1]) + 1;
    if (res.status === 206) {
      throw new Error(
        `Koios ${path} → HTTP 206 with content-range "${range}", which gives no total; a proxy in ` +
          `between must pass on the request header "prefer: count=exact"`,
      );
    }
    if (!page && got >= KOIOS_ROW_CAP) throw new KoiosTruncatedError(path, got, null);
  } else if (res.status === 206) {
    // "Partial", with no way to tell how partial. A browser hides `content-range`
    // from a cross-origin reply unless the server exposes it, but never the status.
    throw new Error(
      `Koios ${path} → HTTP 206 with no readable content-range; a server on another origin ` +
        `must send "access-control-expose-headers: content-range"`,
    );
  }
  return (await res.json()) as T;
}

/**
 * A case-insensitive "contains" filter for `KoiosPage.filters`.
 *
 * `*` is PostgREST's wildcard and `%` is SQL's; left in, a query of `*` would
 * match every row and present the list's first page as search results. Text
 * that is nothing but wildcards is refused for the same reason — callers drop
 * an empty query before they get here.
 *
 * `_` is ILIKE's single-character wildcard, so it is escaped rather than
 * dropped: measured 2026-11-02 on Preview, `pool_list?ticker=ilike.*___*`
 * matched 472 pools, `ilike.*\_*` matched the one ticker holding a `_`.
 * `\` is escaped first so a typed backslash cannot escape what follows it.
 */
export function koiosContains(text: string): string {
  const literal = text.replace(/[*%]/g, "");
  if (!literal) throw new Error("koiosContains: nothing to match once wildcards are removed");
  return `ilike.*${literal.replace(/[\\_]/g, "\\$&")}*`;
}

/**
 * Every row of a list endpoint, one capped page at a time.
 *
 * For lists that must be complete and can outgrow `KOIOS_ROW_CAP` — measured
 * 2026-11-02 on Preview: `/proposal_list` 1583 rows. `order` is required and
 * should end on a unique column, so that consecutive pages neither repeat nor
 * skip a row that ties with its neighbour. For a list that only grows, read it
 * oldest first: a row added between two pages then lands after the last page
 * instead of pushing an already-read row onto the next one.
 *
 * `maxRows` is a ceiling, not a cut: a list that is still going when it is
 * reached is refused with `KoiosTruncatedError`, the same answer a short page
 * gets, instead of being returned as if it had ended there. One row past the
 * ceiling is asked for, so a list of exactly `maxRows` rows is not refused.
 */
export async function koiosAll<T>(
  network: PhoenixNetwork,
  path: string,
  order: string,
  filters?: Record<string, string>,
  maxRows = 10 * KOIOS_ROW_CAP,
): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const limit = Math.min(KOIOS_ROW_CAP, maxRows + 1 - rows.length);
    const page = await koios<T[]>(network, path, undefined, {
      limit,
      order,
      offset: rows.length,
      filters,
    });
    if (!Array.isArray(page)) throw new Error(`Koios ${path} → expected an array of rows`);
    rows.push(...page);
    if (rows.length > maxRows) throw new KoiosTruncatedError(path, maxRows, null);
    if (page.length < limit) return rows;
  }
}

/**
 * Plausibility bounds on the numbers the indexer hands us.
 *
 * Koios is a public, key-less service and it is the one input on the build path
 * that no wallet re-checks: the UTxOs, the signature and the submit all go
 * through the user's extension, but the fee and min-ADA arithmetic is done here
 * from these values. A hostile or simply broken indexer cannot spend anyone's
 * money with them — it can only inflate what a transaction the user started
 * costs, and both our own review screen and the extension's signing popup show
 * that number before anything is signed. So this is not the thing standing
 * between the user and a loss; it is a cheap upper bound that turns a garbage
 * response into a refusal instead of a transaction nobody meant to build.
 *
 * The ceilings sit about ten times above real mainnet values (minFeeA 44,
 * minFeeB 155381, keyDeposit 2 ADA, utxoCostPerByte 4310): room for a genuine
 * parameter change, while the largest transaction the chain accepts cannot be
 * made to pay more than about 9 ADA of size fee.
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

function checked(name: keyof typeof PARAM_CEILING, raw: string | number): BigNumber {
  const v = new BigNumber(raw);
  if (!v.isFinite() || v.isNegative() || v.isGreaterThan(PARAM_CEILING[name])) {
    throw new Error(`Koios returned an implausible ${name}: ${String(raw)}`);
  }
  return v;
}

/**
 * The newest row of Koios `/epoch_params`, and only that row.
 *
 * Asking for the whole table and reading `rows[0]` worked while a network had
 * fewer than 1000 epochs. Preview passed that on its way to 1470 (measured
 * 2026-11-02: `content-range: 0-0/1470` for `limit=1`), so the unbounded read came back cut
 * at 1000 rows, the truncation guard in `koios` refused it, and every
 * transaction on Preview — send, delegation, governance — failed before a fee
 * could be computed. Mainnet reaches the same wall in a few years. One row,
 * ordered newest first, is the question every caller is actually asking.
 */
export async function fetchLatestEpochParams<T>(network: PhoenixNetwork): Promise<T | undefined> {
  const rows = await koios<T[]>(network, "/epoch_params", undefined, {
    limit: 1,
    order: "epoch_no.desc",
  });
  return rows[0];
}

/**
 * Ceilings for the two governance deposits, ten times mainnet's 500 ADA and
 * 100,000 ADA. A deposit leaves the wallet on the indexer's word alone.
 */
const GOV_DEPOSIT_CEILING = {
  drep_deposit: 5_000_000_000,
  gov_action_deposit: 1_000_000_000_000,
} as const;

/**
 * The current governance deposit, in lovelace: `drep_deposit` for registering a
 * DRep, `gov_action_deposit` for submitting a proposal. Read from the newest
 * epoch row like every other protocol parameter, so it cannot fall back to a
 * full-table read that Koios cuts at 1000 rows. `undefined` when the newest row
 * carries no such field (a network before Conway).
 */
export async function fetchGovDeposit(
  network: PhoenixNetwork,
  kind: "drep_deposit" | "gov_action_deposit",
): Promise<BigNumber | undefined> {
  const row = await fetchLatestEpochParams<Record<typeof kind, string | number | null>>(network);
  const raw = row?.[kind];
  if (raw == null) return undefined;
  const v = new BigNumber(raw);
  if (!v.isInteger() || v.isNegative() || v.isGreaterThan(GOV_DEPOSIT_CEILING[kind])) {
    throw new Error(`Koios returned an implausible ${kind}: ${String(raw)}`);
  }
  return v;
}

/** Current protocol parameters in typhon's `ProtocolParams` shape. */
export async function fetchProtocolParams(network: PhoenixNetwork): Promise<ProtocolParams> {
  const src = getChainSource(network);
  if (src.kind === "blockfrost") return bfProtocolParams(src);
  const p = await fetchLatestEpochParams<{
    min_fee_a: number;
    min_fee_b: number;
    key_deposit: string | number;
    coins_per_utxo_size: string | number;
    collateral_percent: number;
    price_step: number;
    price_mem: number;
    max_tx_size: number;
    max_val_size: string | number;
    min_fee_ref_script_cost_per_byte: number;
  }>(network);
  if (!p) throw new Error("Koios returned no protocol params");
  return {
    minFeeA: checked("minFeeA", p.min_fee_a),
    minFeeB: checked("minFeeB", p.min_fee_b),
    stakeKeyDeposit: checked("stakeKeyDeposit", p.key_deposit),
    utxoCostPerByte: checked("utxoCostPerByte", p.coins_per_utxo_size),
    collateralPercent: checked("collateralPercent", p.collateral_percent),
    priceSteps: checked("priceSteps", p.price_step),
    priceMem: checked("priceMem", p.price_mem),
    maxTxSize: p.max_tx_size,
    maxValueSize: Number(p.max_val_size),
    minFeeRefScriptCostPerByte: checked("minFeeRefScriptCostPerByte", p.min_fee_ref_script_cost_per_byte),
  };
}

/** Unix second of slot 0, counted back from each network's Shelley start (one
 *  slot per second since): mainnet 1596059091 at slot 4492800, preprod
 *  1655769600 at slot 86400, preview 1666656000 at slot 0. */
const SLOT_ZERO_UNIX: Record<PhoenixNetwork, number> = {
  0: 1_655_683_200,
  1: 1_591_566_291,
  2: 1_666_656_000,
};

/**
 * When a slot begins, or `null` for one so far off that no calendar date names
 * it — a transaction expiring then does not expire.
 */
export function slotTime(network: PhoenixNetwork, slot: bigint): Date | null {
  const at = new Date((SLOT_ZERO_UNIX[network] + Number(slot)) * 1000);
  return at.getTime() < Date.UTC(9999, 0) ? at : null;
}

/** How far the tip may run ahead of this device's clock. A transaction is given
 *  `TX_TTL_SLOTS` counted from the clock, so a lag eats into them one for one: up to
 *  this much still leaves ten minutes to sign, send and be put in a block. */
const MAX_CLOCK_LAG_SLOTS = TX_TTL_SLOTS - 600;

/** The message, and locale key, of the refusal in `clampTipToClock`. */
export const DEVICE_CLOCK_BEHIND = "device_clock_behind";

/**
 * The tip, but never later than this device's own clock says it can be.
 *
 * A transaction's expiry is set a fixed time after the tip. An indexer that
 * reports a tip months ahead would leave a signed transaction valid for months:
 * it could be reported as failed, held back, and sent long after the person had
 * paid again. A tip behind the clock only shortens the validity, so it stands.
 *
 * Far ahead, one of the two is wrong and this device cannot tell which. Counting
 * from its own clock would build a transaction that has expired, or is about to,
 * when the clock is the slow one, so nothing is built and the message names the
 * clock. A smaller lag (an hour, from a wrong time zone) still sends.
 */
export function clampTipToClock(tip: number, network: PhoenixNetwork, nowMs = Date.now()): number {
  const clockSlot = Math.floor(nowMs / 1000) - SLOT_ZERO_UNIX[network];
  if (tip - clockSlot > MAX_CLOCK_LAG_SLOTS) throw new Error(DEVICE_CLOCK_BEHIND);
  return Math.min(tip, clockSlot);
}

/** Current chain tip absolute slot — used to set a transaction TTL. */
export async function fetchTipSlot(network: PhoenixNetwork): Promise<number> {
  const src = getChainSource(network);
  if (src.kind === "blockfrost") return clampTipToClock(await bfTipSlot(src), network);
  const rows = await koios<Array<{ abs_slot: number }>>(network, "/tip");
  const slot = rows[0]?.abs_slot;
  if (typeof slot !== "number") throw new Error("Koios returned no tip slot");
  return clampTipToClock(slot, network);
}

/**
 * Block height of the chain tip.
 *
 * Separate from `fetchTipSlot` because they answer different questions and are
 * not interchangeable: a slot is a time coordinate and is what a transaction's
 * validity interval is expressed in, while a block height counts blocks and is
 * what a confirmation count is measured in. Slots pass whether or not a block
 * is minted, so subtracting slots would overstate confirmations — on mainnet by
 * roughly a factor of twenty.
 */
export async function fetchTipBlockHeight(network: PhoenixNetwork): Promise<number> {
  const src = getChainSource(network);
  if (src.kind === "blockfrost") return bfTipBlockHeight(src);
  const rows = await koios<Array<{ block_no: number }>>(network, "/tip");
  const height = rows[0]?.block_no;
  if (typeof height !== "number") throw new Error("Koios returned no tip block height");
  return height;
}

export type AddressBalance = {
  lovelace: bigint;
  assets: { unit: string; policyId: string; assetNameHex: string; quantity: bigint }[];
};

/** Aggregate balance across one or more bech32 addresses (watch-only view). */
export async function fetchAddressBalance(
  network: PhoenixNetwork,
  addresses: string[],
): Promise<AddressBalance> {
  if (addresses.length === 0) return { lovelace: BigInt("0"), assets: [] };
  const src = getChainSource(network);
  if (src.kind === "blockfrost") return bfAddressBalance(src, addresses);
  type KoiosAsset = { policy_id: string; asset_name: string | null; quantity: string };
  const rows = await koios<
    Array<{
      balance: string;
      /**
       * Absent from Koios v1 today. Kept in the type because its absence is the
       * whole reason the `utxo_set` branch below exists, and a reader who does
       * not see it named here will assume tokens were never asked for.
       */
      asset_list?: KoiosAsset[] | null;
      utxo_set?: Array<{ asset_list?: KoiosAsset[] | null }> | null;
    }>
  >(network, "/address_info", { _addresses: addresses });

  let lovelace = BigInt("0");
  const byUnit = new Map<string, { policyId: string; assetNameHex: string; quantity: bigint }>();
  for (const r of rows) {
    lovelace += BigInt(r.balance ?? "0");

    /**
     * Where the tokens are, and why this is not one line.
     *
     * `/address_info` used to carry `asset_list` beside `balance`, and this read
     * it with `?? []`. Koios v1 no longer returns that field — measured
     * 2026-09-09 on preprod, the row's keys are exactly `address`, `balance`,
     * `script_address`, `stake_address`, `utxo_set`. So `?? []` was answering
     * "does this address hold tokens?" with a confident **no** for every address
     * on the default source. The ADA figure was right, which is what kept it
     * invisible: the balance looked correct and the token list looked empty,
     * and an empty token list is what most addresses genuinely have. It surfaced
     * only against a second source — the same address reported 3 tokens there,
     * and the identical lovelace.
     *
     * `utxo_set` is in the same response, so this costs no extra request.
     * The row-level field is still preferred when a deployment does send it —
     * but only when it actually carries something. A deployment that retires
     * the field by emptying it rather than removing it (the more common way to
     * drop a field, since it keeps the response's shape stable) would otherwise
     * walk straight back into the bug above: `Array.isArray([])` is true, the
     * empty array wins the preference, and the wallet reports "no tokens" for
     * an address whose `utxo_set` — in the same response — lists them.
     */
    const hasRowShape = Array.isArray(r.asset_list);
    const hasUtxoShape = Array.isArray(r.utxo_set);
    const rowLevel: KoiosAsset[] = hasRowShape ? (r.asset_list as KoiosAsset[]) : [];
    const perUtxo: KoiosAsset[] = hasUtxoShape
      ? (r.utxo_set as Array<{ asset_list?: KoiosAsset[] | null }>).flatMap((u) => u.asset_list ?? [])
      : [];
    if (!hasRowShape && !hasUtxoShape) {
      // Neither shape present. Reporting "no tokens" here would be inventing an
      // answer to a question this response did not address — the failure this
      // whole comment is about.
      throw new Error("Koios /address_info carried neither asset_list nor utxo_set — token balances unknown");
    }
    /**
     * The same refusal one level down, where the field that can disappear is
     * the leaf rather than the container.
     *
     * `u.asset_list ?? []` per entry is fine when the key is missing because
     * the UTxO holds no tokens, and is the original bug when the key is missing
     * because the shape moved. Nothing in a per-entry `??` can tell those apart,
     * so the question is asked of the whole set: measured on live preprod
     * 2026-09-09, Koios v1 emits `asset_list` on **every** entry — `[]` for an
     * ADA-only UTxO (address `addr_test1vqutu…`, 1 UTxO, key present and empty)
     * and populated when there are tokens (`addr_test1wp5eh…`, 1 UTxO, 2 assets).
     * So a non-empty `utxo_set` where no entry carries the key at all is a
     * shape change, not an address without tokens, and saying "no tokens" there
     * would be the same confident wrong answer in a smaller place.
     *
     * Gated on `rowLevel` being **empty**, not on the row field being absent.
     * The selection below falls through to `perUtxo` whenever `rowLevel` has
     * nothing in it, and that includes the present-but-empty case this file
     * exists for. Guarding only the absent case left the two apart by exactly
     * one key: `{utxo_set:[{tx_hash}]}` threw, and `{asset_list:[], utxo_set:
     * [{tx_hash}]}` returned "no tokens" without a word — a deployment that
     * retires the field at both levels at once gets the confident wrong answer.
     */
    if (hasUtxoShape && rowLevel.length === 0) {
      const set = r.utxo_set as Array<Record<string, unknown>>;
      if (set.length > 0 && !set.some((u) => "asset_list" in u)) {
        throw new Error(
          "Koios /address_info utxo_set carried no asset_list on any entry — token balances unknown",
        );
      }
    }
    for (const a of rowLevel.length > 0 ? rowLevel : perUtxo) {
      const assetNameHex = a.asset_name ?? "";
      const unit = a.policy_id + assetNameHex;
      const prev = byUnit.get(unit);
      const quantity = (prev?.quantity ?? BigInt("0")) + BigInt(a.quantity);
      byUnit.set(unit, { policyId: a.policy_id, assetNameHex, quantity });
    }
  }
  return {
    lovelace,
    assets: [...byUnit.entries()].map(([unit, v]) => ({ unit, ...v })),
  };
}

/** ADA (6-decimals) display string from a lovelace bigint. */
export function formatAda(lovelace: bigint): string {
  const neg = lovelace < BigInt("0");
  const abs = neg ? -lovelace : lovelace;
  const whole = abs / BigInt("1000000");
  const frac = (abs % BigInt("1000000")).toString().padStart(6, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}${frac ? "." + frac : ""}`;
}

/**
 * The decoded asset name ON ITS OWN — printable utf8 if it decodes to that,
 * otherwise the hex.
 *
 * Not safe to show by itself, and the name of this function says so on
 * purpose. Whoever mints a token chooses this string and nothing stops two
 * mints choosing the same one: three distinct assets display `tLAMP` on
 * preprod today, and a token called `ADA` costs a minting fee. Only the
 * (policy id, asset name) pair identifies an asset. Use this function only
 * where the policy id is rendered beside it; everywhere else use
 * `assetLabel`, whose signature will not let the policy id be dropped.
 *
 * A name that is blank once trimmed falls back to hex. It would otherwise
 * render as an empty cell — HTML collapses runs of spaces — which reads as
 * a token with no name rather than as a token whose name is a lie.
 */
export function assetNameOnly(assetNameHex: string): string {
  try {
    const txt = Buffer.from(assetNameHex, "hex").toString("utf8");
    if (!/^[\x20-\x7e]+$/.test(txt) || txt.trim() === "") return assetNameHex;
    return txt;
  } catch {
    return assetNameHex;
  }
}

/** The leading and trailing fragments of a policy id, as every screen shows it. */
export function policyIdShort(policyId: string): string {
  return `${policyId.slice(0, 8)}…${policyId.slice(-4)}`;
}

/**
 * An asset named for a place where one line is all there is — a `<option>`, a
 * summary row, the list a dApp's transaction is described in.
 *
 * The policy id is a PARAMETER rather than something the caller remembers to
 * render next to the result, and that is the entire point: leaving it out is a
 * compile error instead of a review item. Four screens in this module each had
 * to remember independently and three of them did not — including the two on
 * the spending path, where the person is being asked to approve the movement.
 * A gate that greps for a policy id beside a name can be satisfied by the next
 * screen spelling it differently; a required parameter cannot.
 *
 * ## Why one object rather than two positional arguments
 *
 * Both values are hex strings, so to the compiler they are the same type. The
 * two-argument form made *omitting* the policy id a compile error but left
 * *swapping* the two a clean build: measured on this branch, changing one call
 * site to `assetLabel(a.assetNameHex, a.policyId)` passed `tsc --noEmit` and
 * all 700 tests. That reintroduces the defect this function exists to close —
 * the screen shows a string that is not the asset's name, beside a fragment
 * that is not its policy id, and nothing anywhere objects.
 *
 * Named fields make the compiler able to tell them apart, which is what the
 * argument for a required parameter was relying on in the first place. The gate
 * is only as good as the type system's ability to distinguish the things being
 * passed, and two `string`s cannot be distinguished.
 */
export function assetLabel(asset: { policyId: string; assetNameHex: string }): string {
  return `${assetNameOnly(asset.assetNameHex)} · ${policyIdShort(asset.policyId)}`;
}

/**
 * Spendable UTxOs for a set of addresses, in the shape the transaction builder
 * takes.
 *
 * Which UTxOs are kept is `walletOwnsOutput` (`ownUtxo.ts`), the one rule the
 * Blockfrost path, the CIP-30 path and the approval screen also use: a UTxO
 * carrying a reference script is skipped; one carrying a datum is kept when its
 * payment credential is a key — the ledger ignores the datum on a key-locked
 * input, and the LAMP drip-pot pays every claim to a key address under an
 * inline datum — and skipped when it is a script.
 *
 * The datum a kept UTxO carries rides along as `chainDatum`, so the CIP-30
 * `getUtxos` answer describes the output as the chain holds it.
 */
export async function fetchUtxos(
  network: PhoenixNetwork,
  addresses: string[],
): Promise<WalletInput[]> {
  return (await fetchOwnedUtxos(network, addresses)).spendable;
}

/**
 * The wallet's UTxOs split into what it may spend and the reference-script ones
 * it owns but the builder never touches (`walletOwnsRefScriptOutput`).
 *
 * `fetchUtxos` returns only `spendable`, which is every caller that builds a
 * transaction. The foreign-tx approval path takes `refScript` too, so it can
 * refuse a website's transaction that spends one of these rather than describe
 * it as a stranger's input and let this wallet's key sign it away unseen. One
 * indexer read answers both.
 */
export async function fetchOwnedUtxos(
  network: PhoenixNetwork,
  addresses: string[],
): Promise<{ spendable: WalletInput[]; refScript: WalletInput[] }> {
  if (addresses.length === 0) return { spendable: [], refScript: [] };
  const src = getChainSource(network);
  if (src.kind === "blockfrost") return bfOwnedUtxos(src, addresses);
  const refScript: WalletInput[] = [];
  const rows = await koios<
    Array<{
      tx_hash: string;
      tx_index: number;
      value: string;
      address: string;
      inline_datum: unknown;
      datum_hash?: unknown;
      reference_script: unknown;
      asset_list: Array<{ policy_id: string; asset_name: string | null; quantity: string }> | null;
    }>
  >(network, "/address_utxos", { _addresses: addresses, _extended: true });

  const out: WalletInput[] = [];
  for (const r of rows) {
    const where = `${r.tx_hash}#${r.tx_index}`;
    // Koios `_extended` carries an inline datum as `{ bytes, value }`; `bytes`
    // is the datum's CBOR. Anything else under that key is a shape change.
    let inlineHex: unknown = null;
    if (r.inline_datum != null) {
      const d = r.inline_datum as { bytes?: unknown };
      if (typeof d !== "object" || typeof d.bytes !== "string") {
        throw new Error(`Koios /address_utxos carried an inline datum this wallet cannot read on ${where}`);
      }
      inlineHex = d.bytes;
    }
    const chainDatum = readChainDatum(inlineHex, r.datum_hash, where);
    const address = tyUtils.getAddressFromString(r.address) as tyTypes.ShelleyAddress;
    const facts = {
      addressHex: addressHexOf(address),
      datum: chainDatum !== undefined,
      referenceScript: r.reference_script != null,
    };
    const spendable = walletOwnsOutput(facts);
    // A reference-script UTxO at a key address is kept apart, not dropped, so
    // the foreign-tx screen can refuse a website that spends it.
    const refScriptOwned = !spendable && walletOwnsRefScriptOutput(facts);
    if (!spendable && !refScriptOwned) {
      continue;
    }
    // The same distinction `fetchAddressBalance` draws, on the endpoint that
    // decides transaction *inputs* rather than a displayed number. `?? []` reads
    // "no tokens" out of two different facts: this UTxO holds only ADA, and this
    // response no longer carries the field. The first is ordinary; the second
    // has happened once already on the sibling endpoint, which is why the
    // balance path was rewritten — and leaving it here means the fix took its
    // scope from the symptom rather than the cause.
    //
    // Measured on live Koios preprod, 2026-09-09: `/address_utxos` with
    // `_extended: true` carries `asset_list` on every leaf — `[]` on an ADA-only
    // address (41 UTxOs, key present and empty on each) and populated where
    // tokens exist. So `null` is not a shape this endpoint produces, and reading
    // it as "no tokens" would be answering a question that was never asked.
    //
    // Costly if wrong in a way the user cannot diagnose: coin selection would
    // run on inputs claiming to be ADA-only, build change that drops the tokens,
    // and the node would reject with `ValueNotConservedUTxO`. Nothing is lost —
    // but the wallet stops being able to send anything, and the message names a
    // ledger rule instead of the indexer.
    if (!Array.isArray(r.asset_list)) {
      throw new Error(
        `Koios /address_utxos carried no asset_list on ${r.tx_hash}#${r.tx_index} — ` +
          `the tokens on this UTxO are unknown, and spending it as if it held none ` +
          `would build a transaction the ledger rejects`,
      );
    }
    (spendable ? out : refScript).push({
      txId: r.tx_hash,
      index: r.tx_index,
      amount: new BigNumber(r.value),
      tokens: r.asset_list.map((a) => ({
        policyId: a.policy_id,
        assetName: a.asset_name ?? "",
        amount: new BigNumber(a.quantity),
      })),
      address,
      ...(chainDatum ? { chainDatum } : {}),
    });
  }
  return { spendable: out, refScript };
}

/**
 * Submit a signed transaction.
 *
 * Koios `/submittx` takes the raw CBOR bytes, not hex and not JSON, so this is
 * the one call that does not go through `koios()`. A non-2xx response carries
 * the node's rejection reason in the body, and that text is the only useful
 * thing a user or a developer has when a transaction bounces — so it is put
 * into the error rather than swallowed behind the status code.
 */
export async function submitTx(network: PhoenixNetwork, signedCborHex: string): Promise<string> {
  const src = getChainSource(network);
  if (src.kind === "blockfrost") return bfSubmitTx(src, signedCborHex);
  const body = Buffer.from(signedCborHex, "hex");
  const res = await fetch(`${koiosBase(network)}/submittx`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: body as unknown as BodyInit,
    // A signed transaction must not be handed to a host nobody named.
    redirect: "manual",
  });
  assertNoRedirect(res, "Koios /submittx", koiosBase(network));
  const text = (await res.text()).trim();
  // Typed, not a bare Error: the caller has to be able to tell "the node said
  // no" from "no answer came back", and a status code inside a string cannot
  // carry that. See `submitError.ts`.
  if (!res.ok) throw new SubmitRejectedError(res.status, text.slice(0, SUBMIT_DETAIL_LIMIT), "Koios /submittx");
  const hash = text.replace(/^"|"$/g, "");
  if (!/^[0-9a-f]{64}$/i.test(hash)) {
    throw new Error(`Koios /submittx returned no tx hash: ${text.slice(0, SUBMIT_DETAIL_LIMIT)}`);
  }
  return hash.toLowerCase();
}

export { tyTypes };

/**
 * Does any address in this batch hold anything?
 *
 * The probe `gapScan` runs on. It asks `fetchAddressBalance`, whose response
 * shape is already load-bearing elsewhere in this file, rather than a
 * per-address history endpoint whose row format would have to be taken on
 * trust — a wrong assumption there would silently under-report a balance, which
 * is the exact bug the scan exists to fix.
 *
 * Every UTxO carries min-ADA, so an address holding anything at all has a
 * positive lovelace balance; there is no "holds only tokens" case to miss.
 */
export async function anyAddressFunded(
  network: PhoenixNetwork,
  addresses: string[],
): Promise<boolean> {
  if (addresses.length === 0) return false;
  const { lovelace } = await fetchAddressBalance(network, addresses);
  return lovelace > BigInt("0");
}
