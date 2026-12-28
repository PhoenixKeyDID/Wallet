/**
 * The child derivation, against another implementation.
 *
 * The case that matters is one wallet in about 18,700, so no ordinary vector
 * reaches it: the library this module used to derive with passes every one of
 * the usual test phrases and still opens some wallets at addresses that no
 * other Cardano wallet finds from the same phrase.
 */
import { describe, it, expect } from "vitest";
import { Buffer } from "buffer";
import { accountFromEntropy, childKey, rootKeyFromEntropy, type Account } from "../derive";
import { derivationOf } from "../storage";
import { ACCOUNT_XPUB_HEX, KEY_HASH_HEX, SHORT_KEY_ENTROPY_HEX } from "./fixtures/shortKeyNode";

const short = () => Uint8Array.from(Buffer.from(SHORT_KEY_ENTROPY_HEX, "hex"));
const ordinary = () => new Uint8Array(16).fill(7);

const hashes = (a: Account) => ({
  "0/0": a.external[0]!.keyHashHex,
  "0/1": a.external[1]!.keyHashHex,
  "1/0": a.internal[0]!.keyHashHex,
  "2/0": a.stakeKeyHashHex,
  "3/0": a.drepKeyHashHex,
});

describe("a phrase that hits the short key half", () => {
  it("opens at the keys another implementation derives", async () => {
    const a = await accountFromEntropy(short(), 0, 0);
    expect(a.accountXvkHex).toBe(ACCOUNT_XPUB_HEX);
    expect(hashes(a)).toEqual(KEY_HASH_HEX);
    expect(a.nonStandardAddresses).toBe(false);
  });

  it("a wallet saved before the correction still opens where it was paid, and is marked", async () => {
    const a = await accountFromEntropy(short(), 0, 0, undefined, derivationOf({}));
    expect(hashes(a)).not.toEqual(KEY_HASH_HEX);
    expect(a.nonStandardAddresses).toBe(true);
  });
});

describe("every other phrase", () => {
  it("opens at the same keys either way, and is not marked", async () => {
    const now = await accountFromEntropy(ordinary(), 0, 0);
    const before = await accountFromEntropy(ordinary(), 0, 0, undefined, "library");
    expect(hashes(before)).toEqual(hashes(now));
    expect(before.nonStandardAddresses).toBe(false);
  });

  it("a child is 96 bytes, and equals the library's whenever the library's is", async () => {
    const root = await rootKeyFromEntropy(ordinary());
    let compared = 0;
    let shorter = 0;
    for (let i = 0; i < 600; i += 1) {
      const index = i % 2 === 0 ? 0x80000000 + i : i;
      const mine = childKey(root, index).toBytes();
      expect(mine.length).toBe(96);
      const theirs = root.derive(index).toBytes();
      if (theirs.length === 96) {
        expect(Buffer.from(mine).equals(Buffer.from(theirs))).toBe(true);
        compared += 1;
      } else shorter += 1;
    }
    expect(compared + shorter).toBe(600);
    expect(compared).toBeGreaterThan(550);
  });
});

describe("which derivation a saved wallet opens with", () => {
  it("the standard one when its record says so, the earlier one when it says nothing", () => {
    expect(derivationOf({ derivation: "cip1852" })).toBe("cip1852");
    expect(derivationOf({})).toBe("library");
  });
});
