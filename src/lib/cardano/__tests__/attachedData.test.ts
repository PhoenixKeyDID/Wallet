/**
 * The data that goes on chain beside a transaction's body. The signature covers
 * only its hash, so what this reads is shown only when the bytes match it.
 */
import { describe, it, expect } from "vitest";
import { Buffer } from "buffer";
import { Decoder } from "@stricahq/cbors";
import { readAttachedData } from "../attachedData";
import { arrayElementSpan } from "../cborDupKeys";
import { blake2b256 } from "../hash";

const NO_HASH = Symbol("the body carries no hash");
/** `[{}, {}, true, aux]`, read the way `summariseTx` reads it. */
function read(auxHex: string, hash: unknown = blake2b256(Buffer.from(auxHex, "hex")), head = "84a0a0f5") {
  const committed = hash === NO_HASH ? undefined : hash;
  const tx = Buffer.from(head + auxHex, "hex");
  return readAttachedData(tx, Decoder.decode(tx).value as unknown[], committed);
}
const textHex = (s: string) => {
  const b = Buffer.from(s, "utf8");
  return (b.length < 24 ? (0x60 + b.length).toString(16) : "78" + b.length.toString(16).padStart(2, "0")) + b.toString("hex");
};
const one = (valueHex: string) => {
  const r = read("a101" + valueHex);
  if (!r?.readable) throw new Error("not readable");
  return r.entries[0]!.value;
};
const UNREADABLE = { readable: false };

describe("readAttachedData — what it reads", () => {
  it("is null when there is neither data nor a hash", () => {
    expect(read("f6", NO_HASH)).toBeNull();
    const without = Buffer.from("83a0a0f5", "hex");
    expect(readAttachedData(without, Decoder.decode(without).value as unknown[], undefined)).toBeNull();
  });

  it("reads a memo, with its label and its size", () => {
    // {674: {"msg": ["hi"]}}
    const aux = "a11902a2a1" + textHex("msg") + "81" + textHex("hi");
    expect(read(aux)).toEqual({
      readable: true,
      bytes: aux.length / 2,
      entries: [{ label: "674", value: '{"msg": ["hi"]}' }],
      scripts: false,
    });
  });

  it("reads numbers of any size, bytes, lists and nested maps", () => {
    expect(one("20")).toBe("-1");
    expect(one("1bffffffffffffffff")).toBe("18446744073709551615");
    expect(one("42beef")).toBe("0xbeef");
    expect(one("5f41be41efff")).toBe("0xbeef");
    expect(one("8201a102" + textHex("a"))).toBe('[1, {2: "a"}]');
  });

  it("reads the two newer encodings and says when scripts come along", () => {
    expect(read("82a1010280")).toMatchObject({ entries: [{ label: "1", value: "2" }], scripts: false });
    expect(read("82a101028141aa")).toMatchObject({ scripts: true });
    expect(read("d90103a100a10102")).toMatchObject({ entries: [{ label: "1", value: "2" }], scripts: false });
    expect(read("d90103a1028141aa")).toMatchObject({ entries: [], scripts: true });
  });

  it("reads the older three-element transaction", () => {
    expect(read("a10102", blake2b256(Buffer.from("a10102", "hex")), "83a0a0")).toMatchObject({ readable: true });
  });
});

describe("readAttachedData — what it will not show", () => {
  it("data the signature does not commit to", () => {
    expect(read("a10102", blake2b256(Buffer.from("a10103", "hex")))).toEqual(UNREADABLE);
    expect(read("a10102", NO_HASH)).toEqual(UNREADABLE);
  });

  it("a hash with no data behind it", () => {
    expect(read("f6", new Uint8Array(32))).toEqual(UNREADABLE);
  });

  it("values metadata cannot hold, labels that are not numbers, unknown shapes", () => {
    for (const aux of ["a101f5", "a101fb3ff8000000000000", "a1" + textHex("a") + "01", "a12001", "01", "83a08080", "d90103a10501", "d90102a100a0"]) {
      expect(read(aux), aux).toEqual(UNREADABLE);
    }
  });

  it("more than a transaction can carry", () => {
    const aux = (n: number) => "a10159" + n.toString(16).padStart(4, "0") + "00".repeat(n);
    expect(read(aux(16_384 - 5))).toMatchObject({ readable: true, bytes: 16_384 });
    expect(read(aux(16_384 - 4))).toEqual(UNREADABLE);
  });
});

describe("readAttachedData — text cannot pass for something else", () => {
  it("escapes quotes and backslashes, so a value cannot close itself", () => {
    expect(one(textHex('a", "b\\'))).toBe('"a\\", \\"b\\\\"');
    expect(one(textHex("a\uff02, 675: \u201cb"))).toBe('"a\\u{ff02}, 675: \\u{201c}b"');
    expect(one(textHex("a\u{1f676}b\u02f5c\u00a8"))).toBe('"a\\u{1f676}b\\u{2f5}c\\u{a8}"');
    // Two single quotes, or an accent with no letter under it, draw as one `"`.
    expect(one(textHex("a'', 2: \u2019'b"))).toBe('"a\'\\u{27}, 2: \u2019\\u{27}b"');
    expect(one(textHex("a \u030e, 2: .\u030bb"))).toBe('"a \\u{30e}, 2: .\\u{30b}b"');
    expect(one(textHex("\u030ea"))).toBe('"\\u{30e}a"');
  });

  it("writes out what would not draw, or would reorder its neighbours", () => {
    expect(one(textHex("a\nb"))).toBe('"a\\u{a}b"');
    expect(one(textHex("a\u202eb"))).toBe('"a\\u{202e}b"');
    expect(one(textHex("a\u200bb"))).toBe('"a\\u{200b}b"');
    expect(one(textHex("a\u3164b"))).toBe('"a\\u{3164}b"');
    expect(one(textHex("a\u2800b"))).toBe('"a\\u{2800}b"');
    expect(one(textHex("a\u05d0b"))).toBe('"a\\u{5d0}b"');
    expect(one(textHex("a\u00a0b"))).toBe('"a\\u{a0}b"');
  });

  it("leaves ordinary text alone in every script read left to right", () => {
    expect(one(textHex("Ký 1 lần, ok?"))).toBe('"Ký 1 lần, ok?"');
    expect(one(textHex("署名 €5"))).toBe('"署名 €5"');
    expect(one(textHex("it's o\u030b and ไม้"))).toBe('"it\'s o\u030b and ไม้"');
  });

  it("writes out stacked accents and long runs of spaces past the limit", () => {
    expect(one(textHex("a" + "\u0301".repeat(4)))).toBe('"a' + "\u0301".repeat(3) + '\\u{301}"');
    expect(one(textHex("a" + " ".repeat(4) + "b"))).toBe('"a   \\u{20}b"');
  });
});

describe("arrayElementSpan", () => {
  const span = (hex: string, i: number) => arrayElementSpan(Buffer.from(hex, "hex"), i);
  it("finds an element in definite and indefinite arrays", () => {
    expect(span("83010243aabbcc", 2)).toEqual([3, 7]);
    expect(span("9f010243aabbccff", 2)).toEqual([3, 7]);
    expect(span("9802a001", 1)).toEqual([3, 4]);
  });
  it("is null past the end, and for anything that is not an array", () => {
    expect(span("8101", 1)).toBeNull();
    expect(span("9f01ff", 1)).toBeNull();
    expect(span("a10102", 0)).toBeNull();
    expect(span("", 0)).toBeNull();
  });
});
