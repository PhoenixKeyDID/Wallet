/**
 * The data a transaction carries beside its body (auxiliary data: memos, tags,
 * anything a site wants on chain), as the approval screen shows it.
 *
 * It sits outside the bytes the signature covers. What the signature does cover
 * is its Blake2b-256 hash, in body field 7. So data is shown only when the raw
 * bytes in the request hash to that field; otherwise the page could print one
 * memo on this screen and put another on chain. Anything that fails that check,
 * or that this file cannot read, is reported as unreadable and never guessed at.
 * It is not a refusal: attached data moves no money.
 */
import { Buffer } from "buffer";
import { arrayElementSpan } from "./cborDupKeys";
import { blake2b256, toHex } from "./hash";
import { RIGHT_TO_LEFT } from "./rightToLeft";

export type AttachedData =
  | {
      readable: true;
      /** Size of the attached data as it goes on chain. */
      bytes: number;
      entries: { label: string; value: string }[];
      /** Script code is attached too; it is named, not printed. */
      scripts: boolean;
    }
  | { readable: false };

/** No transaction on chain is larger than this, so nothing larger can be attached. */
const MAX_BYTES = 16_384;

/** Letters, digits, punctuation, symbols and the plain space: what draws as itself. */
const DRAWN = /^[\p{L}\p{M}\p{N}\p{P}\p{S} ]$/u;
/** Of those, the ones that draw as nothing: default-ignorable, and the Braille blank. */
const INVISIBLE = /^[\p{Default_Ignorable_Code_Point}\u2800]$/u;
/** Marks drawn so like `"` that a text could seem to close its quote with one. */
const LIKE_A_QUOTE =
  /^[\u00a8\u02ba\u02dd\u02ee\u02f5\u02f6\u201c-\u201f\u2033\u2034\u2036\u2037\u2057\u275d\u275e\u2e42\u3003\u301d-\u301f\uff02\u{1f676}-\u{1f678}]$/u;
/** Single quotes and their look-alikes: two side by side read as one `"`. */
const LIKE_AN_APOSTROPHE = /^['`\u00b4\u02b9\u02bb-\u02bd\u02ca\u02cb\u2018-\u201b\u2032\u2035\ua78c\uff07]$/;
/** What an accent belongs on. Anywhere else it draws alone, and some look like `"`. */
const CARRIES_MARKS = /^[\p{L}\p{N}]$/u;
/** More accents than this on one letter spill over the neighbouring lines. */
const MAX_MARKS = 3;
/** More spaces than this in a row could push the rest out of the box. */
const MAX_SPACES = 3;

/**
 * A quoted string in which every character that would not be drawn, or would
 * move its neighbours, or passes for a double quote (alone, as a pair, or as
 * an accent on no letter), is written as its code point. Quotes and backslashes are escaped, so a text cannot close its own
 * quote and pose as the next field.
 */
function quoted(text: string): string {
  let out = "";
  let marks = 0;
  let spaces = 0;
  let apostrophes = 0;
  let onLetter = false;
  for (const c of text) {
    const mark = /^\p{M}$/u.test(c);
    marks = mark ? marks + 1 : 0;
    spaces = c === " " ? spaces + 1 : 0;
    apostrophes = LIKE_AN_APOSTROPHE.test(c) ? apostrophes + 1 : 0;
    const clear = DRAWN.test(c) && !INVISIBLE.test(c) && !RIGHT_TO_LEFT.test(c) && !LIKE_A_QUOTE.test(c);
    const alone = mark && !onLetter;
    if (!mark) onLetter = clear && CARRIES_MARKS.test(c);
    if (c === '"' || c === "\\") out += `\\${c}`;
    else if (clear && !alone && apostrophes < 2 && marks <= MAX_MARKS && spaces <= MAX_SPACES) out += c;
    else out += `\\u{${c.codePointAt(0)!.toString(16)}}`;
  }
  return `"${out}"`;
}

/** A whole number as decimal digits, or `null`. Large ones arrive as BigNumber. */
function wholeNumber(v: unknown): string | null {
  if (typeof v === "number") return Number.isSafeInteger(v) ? String(v) : null;
  if (typeof v === "bigint") return v.toString();
  if (v && typeof v === "object" && typeof (v as { toFixed?: unknown }).toFixed === "function") {
    const s = (v as { toFixed(n: number): string }).toFixed(0);
    return /^-?\d+$/.test(s) ? s : null;
  }
  return null;
}

/** One metadata value: a whole number, text, bytes, a list or a map. Nothing else exists. */
function metadatum(v: unknown): string {
  if (typeof v === "string") return quoted(v);
  if (v instanceof Uint8Array) return `0x${toHex(v)}`;
  if (Array.isArray(v)) return `[${v.map(metadatum).join(", ")}]`;
  if (v instanceof Map) {
    return `{${[...v].map(([k, x]) => `${metadatum(k)}: ${metadatum(x)}`).join(", ")}}`;
  }
  const n = wholeNumber(v);
  if (n === null) throw new Error("not a metadata value");
  return n;
}

function entriesOf(labels: unknown): { label: string; value: string }[] {
  if (!(labels instanceof Map)) throw new Error("metadata is not a map");
  return [...labels].map(([k, v]) => {
    const label = wholeNumber(k);
    if (label === null || label.startsWith("-")) throw new Error("a metadata label is not a number");
    return { label, value: metadatum(v) };
  });
}

/** The three encodings the ledger accepts: bare map, `[metadata, scripts]`, tag 259. */
function read(aux: unknown): { entries: { label: string; value: string }[]; scripts: boolean } {
  if (aux instanceof Map) return { entries: entriesOf(aux), scripts: false };
  if (Array.isArray(aux)) {
    if (aux.length !== 2 || !Array.isArray(aux[1])) throw new Error("unexpected shape");
    return { entries: entriesOf(aux[0]), scripts: aux[1].length > 0 };
  }
  const tagged = aux as { tag?: unknown; value?: unknown };
  if (tagged.tag !== 259 || !(tagged.value instanceof Map)) throw new Error("unexpected shape");
  const fields = tagged.value as Map<unknown, unknown>;
  for (const k of fields.keys()) {
    if (typeof k !== "number" || k < 0 || k > 4) throw new Error("unexpected field");
  }
  return {
    entries: fields.has(0) ? entriesOf(fields.get(0)) : [],
    scripts: [...fields.keys()].some((k) => k !== 0),
  };
}

/**
 * The attached data of a decoded transaction, `null` when it has none.
 * `txBytes` are the bytes `decoded` came from; `committed` is body field 7.
 */
export function readAttachedData(
  txBytes: Uint8Array,
  decoded: unknown[],
  committed: unknown,
): AttachedData | null {
  // `[body, witnesses, aux]` is the older form, without the is_valid flag.
  const at = decoded.length === 3 && typeof decoded[2] !== "boolean" ? 2 : 3;
  const aux = decoded[at] ?? null;
  if (aux === null && committed === undefined) return null;
  try {
    const span = aux === null ? null : arrayElementSpan(txBytes, at);
    if (!span || !(committed instanceof Uint8Array)) return { readable: false };
    const raw = txBytes.subarray(span[0], span[1]);
    if (raw.length > MAX_BYTES) return { readable: false };
    if (toHex(blake2b256(raw)) !== Buffer.from(committed).toString("hex")) return { readable: false };
    return { readable: true, bytes: raw.length, ...read(aux) };
  } catch {
    return { readable: false };
  }
}
