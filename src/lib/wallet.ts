/**
 * PhoenixKey backend wallet API (read paths) — per `PhoenixKey-Wallet-API-v2-Feat.md`.
 *
 * The browser reads the Phoenix custody address (a script base address, derived on
 * the backend from `did + anchor_nft_policy`) and public balances here. The
 * backend serves it from its per-user wallet address field, so that field can
 * also hold a plain key address (DID registered before its anchor existed), an
 * enterprise address of an older `did_payment` build not yet resynced, or a
 * script address the user declared before anchoring. The last two are scripts
 * too, so a script shape does not prove custody; nothing here checks which
 * (Feat §3). Custody
 * derivation needs a Rust/UPLC apply-params step, so it is NOT done in the
 * browser — we read the ready address the backend already computes.
 */
import { bech32 } from "bech32";
// Through the alias, never `./api`: the host maps `@/lib/api` to its own
// session-authed client, but a relative path is resolved before any alias and
// would land on this repo's stand-in, which sends no session at all.
import { apiFetch, ApiError } from "@/lib/api";

export type WalletKind = "phoenix" | "standard";

export type WalletEntry = {
  kind: WalletKind;
  /**
   * Backend `StandardAddresses`. A phoenix wallet carries ONLY `fixed` — the
   * spec is explicit ("1 địa chỉ, KHÔNG active/stake") and `getAllWallets()`
   * builds it as `new StandardAddresses(walletAddress, null, null)`. There is
   * no `custody` field; it was never in the contract.
   *
   * Optional because the type describes what arrives, not what was promised: an
   * entry without it is one whose address could not be read, never "no wallet".
   */
  addresses?: {
    fixed?: string | null;
    active?: string | null;
    stake?: string | null;
    [k: string]: string | null | undefined;
  } | null;
  /**
   * On-chain quantities arrive as JSON **strings**: the backend serialises them
   * with `ToStringSerializer` because total supply exceeds
   * `Number.MAX_SAFE_INTEGER`. Parse with `BigInt`; never compare against a
   * number literal — `"0" === 0` is false and that mistake has shipped before.
   */
  balances?: {
    lovelace?: string | null;
    lamp?: string | null;
    ring?: string | null;
    [k: string]: string | null | undefined;
  } | null;
};

/** What a custody entry says, with `null` for each part that cannot be read. */
export type CustodyView = {
  address: string | null;
  /**
   * `unread` names the tokens the backend sent no figure for, `notMinted` those
   * it says do not exist on this network yet: neither is the same as 0.
   */
  balance: {
    lovelace: bigint;
    assets: CustodyAsset[];
    unread: CustodyToken[];
    notMinted: CustodyToken[];
  } | null;
};

type CustodyToken = "lamp" | "ring";
type CustodyAsset = { unit: CustodyToken; quantity: bigint };

/**
 * A non-negative whole quantity, or `null` — never a 0 standing in for "unknown".
 * A JSON number is taken only while it is a safe integer: past 2^53 `JSON.parse`
 * has already rounded it, and showing that would be an exact-looking wrong balance.
 */
function readQuantity(v: unknown): bigint | null {
  let s = "";
  if (typeof v === "string") s = v;
  else if (typeof v === "number" && Number.isSafeInteger(v)) s = String(v);
  return /^\d+$/.test(s) ? BigInt(s) : null;
}

/**
 * Reads a phoenix entry without trusting its shape. The panel renders the
 * result, so a throw here would take the whole page down, and a default would
 * show an unread balance as an empty wallet.
 *
 * The backend sends 0 for a token it marks `not_minted`, a figure that means
 * nothing. Only that word sets a token aside: no status, or one this version does
 * not know, leaves the figure as it is, and an amount above 0 is shown whatever
 * the status says.
 */
export function readCustodyEntry(entry: WalletEntry, status?: TokenStatus | null): CustodyView {
  const fixed: unknown = entry.addresses?.fixed;
  const address = typeof fixed === "string" && fixed.trim() !== "" ? fixed.trim() : null;

  const lovelace = readQuantity(entry.balances?.lovelace);
  if (lovelace === null) return { address, balance: null };
  const assets: CustodyAsset[] = [];
  const unread: CustodyToken[] = [];
  const notMinted: CustodyToken[] = [];
  for (const unit of ["lamp", "ring"] as const) {
    const sent = entry.balances?.[unit];
    const absent = status?.[unit] === "not_minted";
    if (sent == null) {
      (absent ? notMinted : unread).push(unit);
      continue;
    }
    const quantity = readQuantity(sent);
    if (quantity === null) return { address, balance: null };
    if (absent && quantity === BigInt(0)) {
      notMinted.push(unit);
      continue;
    }
    assets.push({ unit, quantity });
  }
  return { address, balance: { lovelace, assets, unread, notMinted } };
}

/** Whether each token exists on the backend's network: `enabled` or `not_minted`. */
export type TokenStatus = { [token: string]: unknown };

export type AllWalletsResponse = {
  wallets: WalletEntry[];
  /** Absent on a backend older than PhoenixKey-Database#1160. */
  token_status?: TokenStatus | null;
  /**
   * MAGIC is a Vault accounting balance, not a wallet balance. Values are
   * **nanogic** (10⁹ nanogic = 1 MAGIC), as strings for the same overflow reason.
   * Vault reads are not wired yet — the backend returns 0 with
   * `source: "vault"`, and the spec says to render "—" rather than a 0 that
   * reads as "you have none".
   */
  magic?: { source: string; available: string; accrued: string };
};

/**
 * GET /wallet/{did}/all — combined phoenix + standard wallets.
 *
 * AUTHENTICATED. PhoenixKey-Database#116 put a Bearer-session guard on this
 * endpoint and enforces `caller_did == path_did`, so it only ever resolves the
 * CALLER'S OWN wallet — any other DID answers 401. Serving it publicly made it a
 * mass DID→address→balance linking oracle (Wallet#2).
 *
 * The host's `@/lib/api` attaches the session token; this module never holds it.
 * NOTE: `PhoenixKey-Wallet-API-v2-Feat.md` §2.3 still calls these reads
 * "public" — that text predates #116 and is being corrected.
 */
export async function getAllWallets(userDid: string): Promise<AllWalletsResponse> {
  return apiFetch<AllWalletsResponse>(
    `/wallet/${encodeURIComponent(userDid)}/all`,
    { method: "GET" },
  );
}

/** Backend code for "this DID has no Wakeme vault"; it rides on HTTP 404. */
const VAULT_NOT_FOUND_CODE = 1351;

/** Why `pending_settle` is null for vaults before v6: they have no daily settlement. */
const VAULT_WITHOUT_DAILY_SETTLE = "VAULT_NOT_V6";

/**
 * LAMP of the DID's Wakeme vault, in OILDROP (10^6 = 1 LAMP). The vault sits at
 * a script address shared by every DID, so `/wallet/{did}/all` does not count it
 * and this wallet cannot spend it: it is shown apart, never added to a balance.
 *
 * `owned` only says whose it is, not where it is: older vaults keep it inside,
 * vaults from v6 on have already paid it out to the owner's wallet, and the
 * reply does not say which. `estimated` means the backend could not work out some
 * or all days still to settle, so `locked` may be higher than what is really left.
 */
export type WakemeVaultRead =
  | { kind: "none" }
  | { kind: "ready"; locked: bigint; owned: bigint; estimated: boolean }
  | { kind: "unread" };

/**
 * GET /wakeme/vault/{did} — AUTHENTICATED, the caller's own DID only.
 *
 * Never throws. Only the backend's own "no vault" answer is `none`; any other
 * failure, or a reply of another shape, is `unread`, never a 0.
 */
export async function readWakemeVault(userDid: string): Promise<WakemeVaultRead> {
  let vault: Record<string, unknown> | null | undefined;
  try {
    vault = await apiFetch(`/wakeme/vault/${encodeURIComponent(userDid)}`, { method: "GET" });
  } catch (err) {
    const none = err instanceof ApiError && err.status === 404 && err.rawCode === VAULT_NOT_FOUND_CODE;
    return { kind: none ? "none" : "unread" };
  }
  const owned = readQuantity(vault?.owned_lamp);
  // The figure after the days still to settle on chain. `null` is the backend's
  // "could not work it out", not "nothing to settle" (that is a reply of its own),
  // except for a vault that never settles daily: its figure is already the final one.
  const pending = vault?.pending_settle;
  let locked: bigint | null = null;
  let estimated = false;
  if (pending === null) {
    locked = readQuantity(vault?.conditional_lamp);
    const reason = vault?.pending_settle_unavailable as { code?: unknown } | null | undefined;
    estimated = reason?.code !== VAULT_WITHOUT_DAILY_SETTLE;
  } else if (typeof pending === "object") {
    const settle = pending as Record<string, unknown>;
    locked = readQuantity(settle.effective_conditional_lamp);
    // Days waiting for a Repin are left out of that figure, so it may still drop.
    estimated = settle.needs_repin !== false;
  }
  return owned === null || locked === null ? { kind: "unread" } : { kind: "ready", locked, owned, estimated };
}

// ---------------------------------------------------------------------------
// Imported external wallets — attach a Lace / Eternl / … address to the DID
// with a CIP-8 ownership proof (PhoenixKey-Database#738).
//
// The wallet extension signs; this module never sees its key. What the server
// checks, and therefore what this code must produce byte for byte:
//   - payload = UTF-8 of six plain-text lines joined by "\n", no trailing
//     newline (PhoenixKey-Database#763, `site:` added by #910):
//       PhoenixKey: attach wallet
//       site: <origin of the page asking>
//       did: <did>
//       address: <address>
//       nonce: <nonce>
//       expires_at: <expiresAt>
//     and no field may contain "\n" or "\r" (the server refuses it with 1387);
//     this side also refuses U+0085/U+2028/U+2029 and anything outside the
//     body patterns the server validates (see `importAttachMessage`);
//   - `address` is the bech32 string exactly as sent in the body;
//   - `nonce` is hex, at least 16 bytes, single use per DID;
//   - `expiresAt` is Unix seconds in decimal digits, in the future and at most
//     10 minutes after the server receives it;
//   - the address pays to a key hash, and the COSE_Key hashes to it.
// ---------------------------------------------------------------------------

/** First line of the attach message; a signature over it is useless elsewhere. */
export const IMPORT_ATTACH_TITLE = "PhoenixKey: attach wallet";

/**
 * How long the signed message stays valid. The server refuses more than ten
 * minutes; five leaves room for a slow approval popup and a few minutes of clock
 * drift between this device and the server, on either side.
 */
export const IMPORT_PROOF_LIFETIME_SEC = 5 * 60;

/** Bytes of nonce randomness. The server's floor is 16. */
export const IMPORT_NONCE_BYTES = 16;

/**
 * The forms the server's request validation accepts for the attach body
 * (PhoenixKey-Database `WalletImportDtos.AttachRequest`), copied as written
 * there. Checked here before signing so a value the server would refuse is
 * never put in front of the person to approve.
 */
export const IMPORT_ADDRESS_FORM = /^addr(_test1|1)[a-z0-9]+$/;
export const IMPORT_NONCE_FORM = /^[0-9a-fA-F]{32,}$/;
/**
 * The DID comes from the session, not the body, so the server has no pattern
 * for it here. Printable ASCII with no space is what every DID this platform
 * issues looks like, and it excludes every character a wallet prompt might
 * render as a line break (`\r`, `\n`, U+0085, U+2028, U+2029).
 */
export const IMPORT_DID_FORM = /^[\x21-\x7e]+$/;

/** Hosts the server lets use plain `http:`; every other host must be `https:`. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

/**
 * The `site:` line: the origin of the page asking for the signature, in the form
 * the server rebuilds from the request's `Origin` header — `scheme://host[:port]`,
 * lower case, default port dropped, no path and no trailing slash. The URL
 * parser's `origin` is exactly that form, so a page origin is passed through it
 * rather than trusted as typed. A signature names the page it was given to, so a
 * look-alike page that relays it to the server gets 1387, not an attached wallet.
 *
 * Refused here, before any wallet is asked to sign, is every origin whose SHAPE
 * the server refuses: no origin at all (code running outside a page), a scheme
 * other than `https:` — `http:` only on a loopback host — a host ending in a dot
 * (the web page's host written with a final dot reaches the same page, but it
 * is not the host the server compares against), and anything outside printable ASCII. An extension
 * page's origin is one of those; attaching works from the web page only.
 *
 * Which origins are the platform's own is NOT checked here. That list lives on
 * the server and only the server checks it: an origin of the right shape on
 * another host passes this function, is signed, and is refused there.
 */
export function importSite(origin: string | undefined): string {
  let url: URL;
  try {
    url = new URL(origin ?? "");
  } catch {
    throw new ImportFieldError("site", "the page has no origin the server can check");
  }
  const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if ((url.protocol !== "https:" && !loopbackHttp) || !url.host) {
    throw new ImportFieldError("site", `attach is refused from ${url.protocol}//${url.host}: https only`);
  }
  if (url.hostname.endsWith(".")) {
    throw new ImportFieldError("site", `attach is refused from ${url.host}: a host ending in a dot is not one the server accepts`);
  }
  const site = url.origin;
  if (!IMPORT_DID_FORM.test(site)) {
    throw new ImportFieldError("site", "the page origin is not printable ASCII");
  }
  return site;
}

/** The origin of the page this code runs in, or undefined outside a page. */
function pageOrigin(): string | undefined {
  const loc = (globalThis as { location?: { origin?: unknown } }).location;
  return typeof loc?.origin === "string" ? loc.origin : undefined;
}

/** Which attach field is outside its form; the screen picks its sentence by it. */
export class ImportFieldError extends Error {
  constructor(
    readonly field: "site" | "did" | "address" | "nonce",
    message: string,
  ) {
    super(message);
    this.name = "ImportFieldError";
  }
}

/** Backend error codes this flow answers with its own message. */
export const IMPORT_ERROR = {
  proofInvalid: 1387,
  alreadyAttached: 1388,
  proofExpired: 1389,
  networkMismatch: 1390,
  /** Detach of an address this DID does not hold; the server answers 400, not 404. */
  notAttached: 1320,
  nonceReused: 3006,
} as const;

export type ImportedWallet = {
  address: string;
  kind: "imported";
  /** ISO-8601 timestamp from the server. */
  attached_at: string;
};

const utf8 = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error("not a hex string");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * The exact bytes the server rebuilds and compares against the COSE payload.
 * Any drift here — field order, a separator, a trailing newline, the expiry as a
 * float — and every proof is refused with 1387, so this function is pinned by
 * the server's published vector.
 *
 * The message is readable text so the wallet's own prompt shows the DID and the
 * address being signed for. Lines carry no length prefix; what keeps two
 * different sets of fields from producing the same text is that no field may hold
 * a line break, so one is refused here rather than signed and sent.
 *
 * "Line break" is wider than `\r` and `\n`: U+2028, U+2029 and U+0085 render as
 * one in some wallet prompts, so the person approving would read lines the
 * server does not see. Each field is therefore held to the narrowest form that
 * can legitimately occur — the address and nonce to the exact patterns the
 * server's request validation applies (`IMPORT_ADDRESS_FORM`,
 * `IMPORT_NONCE_FORM`), the DID to printable ASCII with no space. A field
 * outside its form throws `ImportFieldError` naming the field, before any
 * wallet is asked to sign.
 *
 * `site` is normalised by `importSite` before it is written, so an origin with
 * upper case, a default port or a trailing slash signs the form the server
 * rebuilds instead of drawing a 1387 for a legitimate user.
 */
export function importAttachMessage(
  userDid: string,
  address: string,
  nonce: string,
  expiresAt: number,
  site: string,
): Uint8Array {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
    throw new Error("expiresAt must be a positive whole number of seconds");
  }
  const origin = importSite(site);
  if (!IMPORT_DID_FORM.test(userDid)) {
    throw new ImportFieldError("did", "userDid must be printable ASCII with no space or line break");
  }
  if (!IMPORT_ADDRESS_FORM.test(address)) {
    throw new ImportFieldError("address", "address must be a bech32 payment address (addr1… or addr_test1…)");
  }
  if (!IMPORT_NONCE_FORM.test(nonce)) {
    throw new ImportFieldError("nonce", "nonce must be at least 32 hex characters");
  }
  return utf8.encode(
    `${IMPORT_ATTACH_TITLE}\n` +
      `site: ${origin}\n` +
      `did: ${userDid}\n` +
      `address: ${address}\n` +
      `nonce: ${nonce}\n` +
      `expires_at: ${expiresAt}`,
  );
}

export type ImportAddressCheck =
  | { ok: true; bech32: string; network: 0 | 1 }
  | { ok: false; reason: "not_an_address" | "script_payment" | "unsupported_type" };

/**
 * The stake pointer of a type-4/5 address: three variable-length integers
 * (slot number, transaction index, certificate index — CIP-19's `POINTER`
 * grammar), each a run of bytes with the high bit set closed by one without it,
 * starting right after the payment hash. `true` only when the third integer's
 * closing byte is the address's last byte: a byte after the pointer belongs to
 * nothing, and before this check it passed as a pointer with a byte to spare.
 */
function pointerEndsAtLastByte(bytes: Uint8Array): boolean {
  let i = 29; // past the header byte and the payment hash
  for (let n = 0; n < 3; n++) {
    if (i >= bytes.length) return false; // fewer than three integers
    while (bytes[i] & 0x80) {
      i++;
      if (i >= bytes.length) return false; // an integer that runs past the end
    }
    i++; // its closing byte, the one without the high bit
  }
  return i === bytes.length;
}

/**
 * Read a CIP-30 address (hex of the raw address bytes) and decide whether the
 * server could accept a proof for it, before asking the user to sign anything.
 *
 * The server only attaches an address whose payment part is a key hash: the
 * proof is a signature by that key. Header types 0, 2, 4 and 6 have a key
 * payment part; 1, 3, 5 and 7 a script; Byron (8) and reward (14, 15) addresses
 * are not payment addresses the server takes at all.
 */
export function checkImportAddress(addressHex: string): ImportAddressCheck {
  let bytes: Uint8Array;
  try {
    bytes = fromHex(addressHex);
  } catch {
    return { ok: false, reason: "not_an_address" };
  }
  if (bytes.length < 29) return { ok: false, reason: "not_an_address" };
  const type = bytes[0] >> 4;
  const net = bytes[0] & 0x0f;
  if (type === 1 || type === 3 || type === 5 || type === 7) {
    return { ok: false, reason: "script_payment" };
  }
  if (type !== 0 && type !== 2 && type !== 4 && type !== 6) {
    return { ok: false, reason: "unsupported_type" };
  }
  if (net !== 0 && net !== 1) return { ok: false, reason: "unsupported_type" };
  // Exact shape per type: base = header + payment hash + stake hash (57);
  // enterprise = header + payment hash (29); pointer = header + payment hash +
  // the stake pointer's three integers, which must end at the address's last
  // byte. A truncated or padded address would only come back from the server as
  // 1387, whose sentence ("sign with the right account") would mislead.
  const shapeOk =
    type === 0 || type === 2
      ? bytes.length === 57
      : type === 6
        ? bytes.length === 29
        : pointerEndsAtLastByte(bytes);
  if (!shapeOk) return { ok: false, reason: "not_an_address" };
  const prefix = net === 1 ? "addr" : "addr_test";
  return { ok: true, bech32: bech32.encode(prefix, bech32.toWords(bytes), 1023), network: net };
}

/** A fresh single-use nonce, hex. Throws when the platform has no CSPRNG. */
export function newImportNonce(): string {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (!c || typeof c.getRandomValues !== "function") {
    throw new Error("No secure random source on this platform");
  }
  return toHex(c.getRandomValues(new Uint8Array(IMPORT_NONCE_BYTES)));
}

/** The part of a CIP-30 wallet this flow needs: one `signData` call. */
export type DataSigner = {
  signData(addr: string, payload: string): Promise<{ signature: string; key: string }>;
};

export type AttachProof = {
  address: string;
  cose_sign1: string;
  cose_key: string;
  nonce: string;
  expires_at: number;
};

/**
 * Ask the external wallet to sign the attach message for `addressHex`.
 * Nothing is sent to the server here.
 *
 * The message is plain text naming the DID and the address, so a wallet that
 * shows text can let the user check both in its own prompt. How a third-party
 * wallet displays it is its choice, so the screen still shows the address first
 * and tells the user to approve only a request they started there.
 *
 * `addressHex` goes to `signData` as raw address hex, the form CIP-30 defines and
 * every wallet accepts; it also becomes the COSE `address` header the server
 * compares with the bech32 in the body, which is the same bytes.
 */
/**
 * The proof could not be built on this device, so the wallet was never asked:
 * an address it cannot attach, a DID that would break the signed message, or no
 * secure random source for the nonce. Kept apart from wallet failures so the
 * screen does not blame the wallet for them.
 */
export class ImportProofLocalError extends Error {
  constructor(readonly cause: unknown) {
    super(`attach proof not built: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "ImportProofLocalError";
  }
}

export async function signImportProof(
  wallet: DataSigner,
  userDid: string,
  addressHex: string,
  now: () => number = () => Math.floor(Date.now() / 1000),
  site: string | undefined = pageOrigin(),
): Promise<AttachProof> {
  let checked: { ok: true; bech32: string };
  let nonce: string;
  let expiresAt: number;
  let payload: string;
  try {
    const c = checkImportAddress(addressHex);
    if (!c.ok) throw new Error(`address cannot be attached: ${c.reason}`);
    checked = c;
    nonce = newImportNonce();
    expiresAt = now() + IMPORT_PROOF_LIFETIME_SEC;
    payload = toHex(importAttachMessage(userDid, checked.bech32, nonce, expiresAt, importSite(site)));
  } catch (err) {
    throw new ImportProofLocalError(err);
  }
  const signed = await wallet.signData(addressHex, payload);
  if (
    !signed ||
    typeof signed.signature !== "string" ||
    typeof signed.key !== "string" ||
    !/^([0-9a-fA-F]{2})+$/.test(signed.signature) ||
    !/^([0-9a-fA-F]{2})+$/.test(signed.key)
  ) {
    // A wallet that answers with something else has not signed; sending its
    // reply on would only turn into a 1387 the user cannot act on.
    throw new Error("wallet returned a signData result that is not hex signature + key");
  }
  return {
    address: checked.bech32,
    cose_sign1: signed.signature,
    cose_key: signed.key,
    nonce,
    expires_at: expiresAt,
  };
}

/** POST /wallet/imported/attach — the session must belong to `userDid`. */
export async function attachImportedWallet(proof: AttachProof): Promise<void> {
  await apiFetch<void>("/wallet/imported/attach", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(proof),
  });
}

/** DELETE /wallet/imported/{address} — only the session DID's own wallets. */
export async function detachImportedWallet(address: string): Promise<void> {
  await apiFetch<void>(`/wallet/imported/${encodeURIComponent(address)}`, { method: "DELETE" });
}

/**
 * GET /wallet/imported — the session DID's attached wallets, oldest first.
 * A body that is not `{wallets: [...]}` throws: an empty list and a broken read
 * must not look the same. So does a row whose kind is anything but "imported":
 * the kind is read from the response, never assumed, and this screen offers
 * Detach for what it lists — a kind it has never heard of is refused rather
 * than shown with a button that may not mean for it what it means here.
 */
export async function listImportedWallets(): Promise<ImportedWallet[]> {
  const res = await apiFetch<{ wallets?: unknown }>("/wallet/imported", { method: "GET" });
  if (!res || !Array.isArray(res.wallets)) {
    throw new Error("GET /wallet/imported returned no wallets array");
  }
  return res.wallets.map((w) => {
    const e = w as Partial<ImportedWallet>;
    if (typeof e?.address !== "string" || typeof e?.attached_at !== "string") {
      throw new Error("GET /wallet/imported returned an entry without address/attached_at");
    }
    if (e.kind !== "imported") {
      throw new Error(`GET /wallet/imported returned an entry whose kind is not "imported": ${String(e.kind)}`);
    }
    return { address: e.address, kind: e.kind, attached_at: e.attached_at };
  });
}

/**
 * Which message an attach / detach failure deserves. Reads the backend's integer
 * code (`rawCode`, set by both this repo's client and the host's), so a 403 that
 * means "this proof is wrong" is not shown as "you are signed out".
 */
export type ImportFailure =
  | "proof_invalid"
  | "already_attached"
  | "proof_expired"
  | "network_mismatch"
  | "nonce_reused"
  | "not_attached"
  | "unauthorized"
  | "unavailable"
  | "other";

export function classifyImportError(err: unknown): ImportFailure {
  if (!(err instanceof ApiError)) return "other";
  switch (err.rawCode) {
    case IMPORT_ERROR.proofInvalid:
      return "proof_invalid";
    case IMPORT_ERROR.alreadyAttached:
      return "already_attached";
    case IMPORT_ERROR.proofExpired:
      return "proof_expired";
    case IMPORT_ERROR.networkMismatch:
      return "network_mismatch";
    case IMPORT_ERROR.notAttached:
      return "not_attached";
    case IMPORT_ERROR.nonceReused:
      return "nonce_reused";
  }
  if (err.status === 401 || err.status === 403) return "unauthorized";
  // A 404 carrying no backend code is the route itself missing: this server does
  // not have the imported-wallet endpoints yet. A coded 404 (e.g. DID not found)
  // is not that, and gets the generic sentence.
  if (err.status === 404 && err.rawCode === undefined) return "unavailable";
  return "other";
}

/**
 * The bech32 address in `others` that has the same payment key as `address`, if
 * any. The server keeps one row per payment key per DID: attaching a variant of
 * an already-attached key (same payment part, another stake part) succeeds
 * without adding a row, and the list then shows the earlier address instead.
 */
export function samePaymentKeyAs(address: string, others: string[]): string | null {
  const key = (a: string): string | null => {
    try {
      const bytes = bech32.fromWords(bech32.decode(a, 1023).words);
      return bytes.length >= 29 ? toHex(Uint8Array.from(bytes.slice(1, 29))) : null;
    } catch {
      return null;
    }
  };
  const mine = key(address);
  if (!mine) return null;
  return others.find((o) => o !== address && key(o) === mine) ?? null;
}
