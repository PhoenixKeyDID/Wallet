/**
 * Attaching an external wallet to a DID (`POST /wallet/imported/attach`).
 *
 * Two oracles that are not this file's own code:
 * - the message bytes are compared with the vector the server's own test pins
 *   for its message builder, so a drift in field order, a separator, a trailing
 *   newline or the expiry's text form fails here, not as a 1387 in use;
 * - the proof is signed by this repo's keystore — a real CIP-30 `signData` — and
 *   checked by the vendored LAMP CIP-8 verifier, which reads the same COSE fields
 *   the server reads (protected `address` header, `blake2b224(COSE_Key.x)`,
 *   payload equality, Ed25519 over Sig_structure).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { Buffer } from "buffer";
import { bech32 } from "bech32";
import { accountFromEntropy, type Account } from "../index";
import { planDataSign, signDataCip8 } from "../signData";
import { verifyCip8 } from "./vendor/lamp-drip-pot/cip8";
import { ApiError } from "../../api";
import {
  IMPORT_ADDRESS_FORM,
  IMPORT_NONCE_FORM,
  IMPORT_PROOF_LIFETIME_SEC,
  ImportFieldError,
  ImportProofLocalError,
  attachImportedWallet,
  checkImportAddress,
  classifyImportError,
  detachImportedWallet,
  importAttachMessage,
  listImportedWallets,
  newImportNonce,
  samePaymentKeyAs,
  signImportProof,
  type DataSigner,
} from "../../wallet";

/**
 * The server's published vector for the attach message (PhoenixKey-Database
 * a6667308, `WalletImportServiceTest.attachMessageVector`, after #910 added
 * `site:`): six plain-text lines joined by "\n", no trailing newline. Written out line by line here, not
 * built by the code under test.
 */
const VECTOR = {
  site: "https://app.example",
  did: "did:phoenix:alice",
  address: "addr_test1qpy3zykaqy24cp76kjzlwx6h9cx2uav79nfck8qwja2599ea26s5nj7ethl6pylth7rye6uxzy7lapc5dqfpfrs9ynnsqqalcej6",
  nonce: "0f1e2d3c4b5a69788796a5b4c3d2e1f0",
  expiresAt: 1763456789,
};
const VECTOR_TEXT =
  "PhoenixKey: attach wallet\n" +
  "site: https://app.example\n" +
  "did: did:phoenix:alice\n" +
  "address: addr_test1qpy3zykaqy24cp76kjzlwx6h9cx2uav79nfck8qwja2599ea26s5nj7ethl6pylth7rye6uxzy7lapc5dqfpfrs9ynnsqqalcej6\n" +
  "nonce: 0f1e2d3c4b5a69788796a5b4c3d2e1f0\n" +
  "expires_at: 1763456789";

const ENTROPY = Uint8Array.from(Buffer.alloc(32, 9));
const rawHex = (bech: string) =>
  Buffer.from(bech32.fromWords(bech32.decode(bech, 1023).words)).toString("hex");
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

let acct: Account;
beforeAll(async () => {
  acct = await accountFromEntropy(ENTROPY, 0, 0);
});

/** The page the web wallet runs on; signImportProof reads `location.origin`. */
const PAGE = "https://phoenixkey.me";
beforeEach(() => {
  vi.stubGlobal("location", { origin: PAGE });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A CIP-30 wallet backed by this repo's keystore. */
function keystoreWallet(account: Account): DataSigner {
  return {
    async signData(addr: string, payload: string) {
      const p = planDataSign(account, addr, payload);
      if (!p.ok) throw { code: p.refusal.code, info: p.refusal.reason };
      return signDataCip8(account, p.plan);
    },
  };
}

describe("importAttachMessage — the bytes the server rebuilds", () => {
  it("matches the server's published vector byte for byte", () => {
    const got = importAttachMessage(VECTOR.did, VECTOR.address, VECTOR.nonce, VECTOR.expiresAt, VECTOR.site);
    expect(Buffer.from(got).toString("utf8")).toBe(VECTOR_TEXT);
    expect(hex(got)).toBe(Buffer.from(VECTOR_TEXT, "utf8").toString("hex"));
    expect(got[got.length - 1]).not.toBe(0x0a);
  });

  it("refuses every line break a wallet prompt might render, in each field, naming the field", () => {
    // U+0085, U+2028 and U+2029 are line breaks in some prompts and not to the
    // server, so the person approving would read different lines than are
    // checked. Refused here rather than signed.
    const ok = [VECTOR.did, VECTOR.address, VECTOR.nonce] as const;
    const fields = ["did", "address", "nonce"] as const;
    for (let i = 0; i < 3; i++) {
      for (const brk of ["\n", "\r", "\r\n", "\u0085", "\u2028", "\u2029"]) {
        const f: [string, string, string] = [...ok];
        f[i] = f[i]!.slice(0, 5) + brk + f[i]!.slice(5);
        let err: unknown;
        try {
          importAttachMessage(f[0], f[1], f[2], VECTOR.expiresAt, VECTOR.site);
        } catch (e) {
          err = e;
        }
        expect(err, `${fields[i]} + ${JSON.stringify(brk)}`).toBeInstanceOf(ImportFieldError);
        expect((err as ImportFieldError).field).toBe(fields[i]);
      }
    }
  });

  it("holds the DID to printable ASCII with no space", () => {
    for (const bad of ["did:phoenix:é", "did:phoenix: alice", "did:phoenix:\talice", "did:phoenix:\u0000", "", "did:phoenix:\u007f"]) {
      expect(() => importAttachMessage(bad, VECTOR.address, VECTOR.nonce, VECTOR.expiresAt, VECTOR.site), JSON.stringify(bad)).toThrow(
        /userDid must be printable ASCII/,
      );
    }
    // Both ends of the allowed range still pass.
    expect(() => importAttachMessage("did:!~", VECTOR.address, VECTOR.nonce, VECTOR.expiresAt, VECTOR.site)).not.toThrow();
  });

  it("holds the address to the server's pattern ^addr(_test1|1)[a-z0-9]+$", () => {
    const tail = VECTOR.address.slice("addr_test1".length);
    for (const bad of [
      "stake_test1" + tail, // another prefix
      "addr_test1", // nothing after the prefix
      "addr_test1" + tail.toUpperCase(), // bech32 upper case: valid bech32, not the server's form
      "addr_test" + tail, // missing separator digit
      "addr_test1" + tail + " ", // trailing space
      "xaddr_test1" + tail, // anchored at the start
    ]) {
      expect(() => importAttachMessage(VECTOR.did, bad, VECTOR.nonce, VECTOR.expiresAt, VECTOR.site), bad).toThrow(
        /address must be a bech32 payment address/,
      );
    }
    expect(() => importAttachMessage(VECTOR.did, "addr1" + tail, VECTOR.nonce, VECTOR.expiresAt, VECTOR.site)).not.toThrow();
  });

  it("holds the nonce to the server's pattern ^[0-9a-fA-F]{32,}$", () => {
    for (const bad of ["0".repeat(31), "g".repeat(32), "0".repeat(31) + "-", "0x" + "0".repeat(32), ""]) {
      expect(() => importAttachMessage(VECTOR.did, VECTOR.address, bad, VECTOR.expiresAt, VECTOR.site), bad).toThrow(
        /nonce must be at least 32 hex characters/,
      );
    }
    for (const good of ["0".repeat(32), "aB".repeat(16), "f".repeat(64)]) {
      expect(() => importAttachMessage(VECTOR.did, VECTOR.address, good, VECTOR.expiresAt, VECTOR.site), good).not.toThrow();
    }
  });

  it("a DID outside its form is a local refusal carrying the field, and the wallet is not asked", async () => {
    const signData = vi.fn();
    const entry = acct.external[0]!;
    let err: unknown;
    try {
      await signImportProof({ signData }, "did:phoenix:preprod:a b", rawHex(entry.address));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ImportProofLocalError);
    expect((err as ImportProofLocalError).cause).toBeInstanceOf(ImportFieldError);
    expect(((err as ImportProofLocalError).cause as ImportFieldError).field).toBe("did");
    expect(signData).not.toHaveBeenCalled();
  });

  it("signs the origin of the page it runs on", async () => {
    vi.stubGlobal("location", { origin: "https://staging.phoenixkey.me" });
    const entry = acct.external[0]!;
    const signData = vi.fn(keystoreWallet(acct).signData);
    const proof = await signImportProof({ signData }, "did:x", rawHex(entry.address), () => 1_763_300_000);
    const signed = Buffer.from(signData.mock.calls[0]![1] as string, "hex").toString("utf8");
    expect(signed.split("\n")[1]).toBe("site: https://staging.phoenixkey.me");
    expect(signed).toBe(
      Buffer.from(
        importAttachMessage("did:x", entry.address, proof.nonce, proof.expires_at, "https://staging.phoenixkey.me"),
      ).toString("utf8"),
    );
  });

  it("outside a web page the wallet is not asked to sign, and the refusal names the site", async () => {
    for (const loc of [undefined, { origin: "chrome-extension://abcdefghijklmnop" }]) {
      vi.stubGlobal("location", loc);
      const signData = vi.fn();
      let err: unknown;
      try {
        await signImportProof({ signData }, "did:x", rawHex(acct.external[0]!.address));
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ImportProofLocalError);
      expect(((err as ImportProofLocalError).cause as ImportFieldError).field).toBe("site");
      expect(signData).not.toHaveBeenCalled();
    }
  });

  it("the patterns are the server's, character for character", () => {
    // Copied from PhoenixKey-Database `WalletImportDtos.AttachRequest`; a
    // widened copy here would let the wallet sign what the server then refuses.
    expect(IMPORT_ADDRESS_FORM.source).toBe("^addr(_test1|1)[a-z0-9]+$");
    expect(IMPORT_NONCE_FORM.source).toBe("^[0-9a-fA-F]{32,}$");
    expect(IMPORT_ADDRESS_FORM.flags).toBe("");
    expect(IMPORT_NONCE_FORM.flags).toBe("");
  });

  it("is text this repo's own wallet shows as text in its sign prompt", () => {
    const entry = acct.external[0]!;
    const msg = importAttachMessage(VECTOR.did, entry.address, VECTOR.nonce, VECTOR.expiresAt, VECTOR.site);
    const p = planDataSign(acct, rawHex(entry.address), hex(msg));
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.plan.payloadText).toBe(Buffer.from(msg).toString("utf8"));
  });

  it("puts the site on the second line and signs the origin in the server's form", () => {
    const text = (site: string) =>
      Buffer.from(importAttachMessage(VECTOR.did, VECTOR.address, VECTOR.nonce, VECTOR.expiresAt, site)).toString("utf8");
    expect(text(VECTOR.site).split("\n")[1]).toBe("site: https://app.example");
    // Upper case, a default port and a trailing slash would each be a 1387 for a
    // legitimate user; the signed line is the normalised origin.
    expect(text("HTTPS://App.Example:443/")).toBe(VECTOR_TEXT);
    expect(text("https://app.example:8443").split("\n")[1]).toBe("site: https://app.example:8443");
    expect(text("http://localhost:3000").split("\n")[1]).toBe("site: http://localhost:3000");
    expect(text("http://127.0.0.1:80").split("\n")[1]).toBe("site: http://127.0.0.1");
  });

  it("refuses an origin the server would refuse, naming the site field", () => {
    for (const bad of [
      "", // no page
      "http://phoenixkey.me", // http on a host that is not loopback
      "chrome-extension://abcdefghijklmnop", // the extension's own pages
      "file:///tmp/x.html",
      "null",
      // A host ending in a dot reaches the same page, but the server compares
      // the host as written and refuses it; refusing here asks no wallet to sign.
      "https://phoenixkey.me.",
      "HTTPS://PhoenixKey.Me.:443/",
      "https://phoenixkey.me.:8443",
    ]) {
      let err: unknown;
      try {
        importAttachMessage(VECTOR.did, VECTOR.address, VECTOR.nonce, VECTOR.expiresAt, bad);
      } catch (e) {
        err = e;
      }
      expect(err, bad).toBeInstanceOf(ImportFieldError);
      expect((err as ImportFieldError).field, bad).toBe("site");
    }
  });

  it("refuses an expiry that is not a positive whole number", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, 2 ** 60]) {
      expect(() => importAttachMessage(VECTOR.did, VECTOR.address, VECTOR.nonce, bad, VECTOR.site)).toThrow(/expiresAt/);
    }
  });
});

describe("checkImportAddress", () => {
  it("accepts a base address and returns its bech32 + network", () => {
    const a = acct.external[0]!.address;
    expect(checkImportAddress(rawHex(a))).toEqual({ ok: true, bech32: a, network: 0 });
  });

  it("names a script payment part as such", () => {
    const keyAddr = Buffer.from(rawHex(acct.external[0]!.address), "hex");
    keyAddr[0] = 0x10 | (keyAddr[0]! & 0x0f); // type 1: script payment, key stake
    expect(checkImportAddress(keyAddr.toString("hex"))).toEqual({ ok: false, reason: "script_payment" });
  });

  it("refuses reward, Byron and malformed input", () => {
    expect(checkImportAddress(rawHex(acct.rewardAddress))).toEqual({ ok: false, reason: "unsupported_type" });
    expect(checkImportAddress("82" + "00".repeat(40))).toEqual({ ok: false, reason: "unsupported_type" });
    expect(checkImportAddress("zz")).toEqual({ ok: false, reason: "not_an_address" });
    expect(checkImportAddress("00" + "11".repeat(10))).toEqual({ ok: false, reason: "not_an_address" });
  });

  it("refuses an address whose length does not fit its type", () => {
    const base = rawHex(acct.external[0]!.address); // 57 bytes, type 0
    expect(checkImportAddress(base.slice(0, 58))).toEqual({ ok: false, reason: "not_an_address" }); // 29 bytes
    expect(checkImportAddress(base + "00")).toEqual({ ok: false, reason: "not_an_address" });
    const enterprise = "60" + base.slice(2, 58); // type 6, 29 bytes
    expect(checkImportAddress(enterprise)).toMatchObject({ ok: true });
    expect(checkImportAddress(enterprise + "00".repeat(40))).toEqual({ ok: false, reason: "not_an_address" });
    const pointer = "40" + base.slice(2, 58); // type 4 without its pointer
    expect(checkImportAddress(pointer)).toEqual({ ok: false, reason: "not_an_address" });
    expect(checkImportAddress(pointer + "010203")).toMatchObject({ ok: true });
  });

  it("parses a pointer's three variable-length integers and refuses a byte after them", () => {
    const base = rawHex(acct.external[0]!.address); // 57 bytes, type 0
    const head = "40" + base.slice(2, 58); // type 4: key payment + the stake pointer
    // Three one-byte integers: slot 1, transaction 2, certificate 3.
    expect(checkImportAddress(head + "010203")).toMatchObject({ ok: true });
    // A byte with the high bit set continues its integer, so 0x82 0x2c is 300
    // and 0x81 0x80 0x00 is 16384; multi-byte integers are fine in any position.
    expect(checkImportAddress(head + "01822c03")).toMatchObject({ ok: true });
    expect(checkImportAddress(head + "8180000102")).toMatchObject({ ok: true });
    // A byte after the third integer belongs to nothing — before this check it
    // passed, because the shape rule only set a floor on the length.
    expect(checkImportAddress(head + "010203" + "00")).toEqual({ ok: false, reason: "not_an_address" });
    expect(checkImportAddress(head + "010203" + "0000")).toEqual({ ok: false, reason: "not_an_address" });
    // Two integers are not three, and an integer that runs past the end never ends.
    expect(checkImportAddress(head + "0102")).toEqual({ ok: false, reason: "not_an_address" });
    expect(checkImportAddress(head + "010280")).toEqual({ ok: false, reason: "not_an_address" });
  });
});

describe("IMPORT_PROOF_LIFETIME_SEC", () => {
  it("stays within the server's ten-minute ceiling", () => {
    // Above 600 s every proof is refused with 1389; the signing case compares
    // against the constant itself, so only this pins the ceiling.
    expect(IMPORT_PROOF_LIFETIME_SEC).toBeGreaterThan(0);
    expect(IMPORT_PROOF_LIFETIME_SEC).toBeLessThanOrEqual(600);
  });
});

describe("signImportProof — a proof the server's checks accept", () => {
  it("signs with the payment key over exactly the server's message", async () => {
    const entry = acct.external[0]!;
    const addressHex = rawHex(entry.address);
    const did = "did:phoenix:preprod:7f3a";
    const proof = await signImportProof(keystoreWallet(acct), did, addressHex, () => 1_763_300_000);

    expect(proof.address).toBe(entry.address);
    expect(proof.expires_at).toBe(1_763_300_000 + IMPORT_PROOF_LIFETIME_SEC);
    expect(proof.nonce).toMatch(/^[0-9a-f]{32}$/);

    const pub = verifyCip8(proof.cose_sign1, proof.cose_key, {
      rewardAddressHex: addressHex, // the header must carry the attached address's bytes
      stakeKeyHash: entry.keyHashHex, // blake2b224(COSE_Key.x) = payment credential
      payload: importAttachMessage(did, entry.address, proof.nonce, proof.expires_at, PAGE),
    });
    expect(pub).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a proof for one DID does not verify as a proof for another", async () => {
    const entry = acct.external[0]!;
    const addressHex = rawHex(entry.address);
    const proof = await signImportProof(keystoreWallet(acct), "did:phoenix:preprod:aaaa", addressHex);
    expect(() =>
      verifyCip8(proof.cose_sign1, proof.cose_key, {
        rewardAddressHex: addressHex,
        stakeKeyHash: entry.keyHashHex,
        payload: importAttachMessage("did:phoenix:preprod:bbbb", entry.address, proof.nonce, proof.expires_at, PAGE),
      }),
    ).toThrow();
  });

  it("uses a fresh nonce each time", async () => {
    const addressHex = rawHex(acct.external[0]!.address);
    const a = await signImportProof(keystoreWallet(acct), "did:x", addressHex);
    const b = await signImportProof(keystoreWallet(acct), "did:x", addressHex);
    expect(a.nonce).not.toBe(b.nonce);
  });

  it("does not ask the wallet to sign for an address the server would refuse", async () => {
    const signData = vi.fn();
    const scriptAddr = Buffer.from(rawHex(acct.external[0]!.address), "hex");
    scriptAddr[0] = 0x10 | (scriptAddr[0]! & 0x0f);
    await expect(
      signImportProof({ signData }, "did:x", scriptAddr.toString("hex")),
    ).rejects.toThrow(/script_payment/);
    expect(signData).not.toHaveBeenCalled();
  });

  it("passes the wallet's DataSignError through untouched", async () => {
    const declined = { code: 3, info: "user declined" };
    const wallet: DataSigner = { signData: async () => Promise.reject(declined) };
    await expect(
      signImportProof(wallet, "did:x", rawHex(acct.external[0]!.address)),
    ).rejects.toBe(declined);
  });

  it("refuses a wallet reply that is not hex signature + key", async () => {
    const wallet = { signData: async () => ({ signature: "not hex", key: "a0" }) } as DataSigner;
    await expect(
      signImportProof(wallet, "did:x", rawHex(acct.external[0]!.address)),
    ).rejects.toThrow(/not hex/);
  });
});

describe("samePaymentKeyAs", () => {
  it("finds the attached address that shares the payment key, not one that only shares the stake", () => {
    const a = acct.external[0]!.address;
    const raw = Buffer.from(rawHex(a), "hex");
    const otherStake = Buffer.from(raw);
    otherStake.fill(0x42, 29); // same header + payment hash, another stake hash
    const variant = bech32.encode("addr_test", bech32.toWords(otherStake), 1023);
    const otherPay = Buffer.from(raw);
    otherPay.fill(0x42, 1, 29);
    const unrelated = bech32.encode("addr_test", bech32.toWords(otherPay), 1023);
    expect(samePaymentKeyAs(variant, [unrelated, a])).toBe(a);
    expect(samePaymentKeyAs(variant, [unrelated])).toBeNull();
    expect(samePaymentKeyAs(a, [a])).toBeNull();
    expect(samePaymentKeyAs("garbage", [a])).toBeNull();
  });
});

describe("newImportNonce", () => {
  it("throws rather than inventing a nonce without a CSPRNG", () => {
    vi.stubGlobal("crypto", undefined);
    expect(() => newImportNonce()).toThrow(/random/);
  });
});

describe("the three routes", () => {
  function stubFetch(body: unknown, status = 200) {
    const f = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(body, { status }));
    vi.stubGlobal("fetch", f);
    return f;
  }

  it("attach POSTs the snake_case body the backend binds", async () => {
    const f = stubFetch({ code: 1000, message: "ok" });
    const proof = { address: "addr_test1x", cose_sign1: "84", cose_key: "a4", nonce: "00".repeat(16), expires_at: 9 };
    await attachImportedWallet(proof);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toMatch(/\/wallet\/imported\/attach$/);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual(proof);
    expect(Object.keys(JSON.parse(String(init?.body))).sort()).toEqual(
      ["address", "cose_key", "cose_sign1", "expires_at", "nonce"],
    );
  });

  it("detach encodes the address into the path", async () => {
    const f = stubFetch({ code: 1000, message: "ok" });
    await detachImportedWallet("addr_test1/../x");
    const [url, init] = f.mock.calls[0]!;
    expect(url).toMatch(/\/wallet\/imported\/addr_test1%2F\.\.%2Fx$/);
    expect(init?.method).toBe("DELETE");
  });

  it("list returns the wallets", async () => {
    stubFetch({
      code: 1000,
      message: "ok",
      result: { wallets: [{ address: "addr_test1a", kind: "imported", attached_at: "2026-11-18T00:00:00Z" }] },
    });
    await expect(listImportedWallets()).resolves.toEqual([
      { address: "addr_test1a", kind: "imported", attached_at: "2026-11-18T00:00:00Z" },
    ]);
  });

  it("list throws on a body without a wallets array — empty and broken must differ", async () => {
    stubFetch({ code: 1000, message: "ok", result: {} });
    await expect(listImportedWallets()).rejects.toThrow(/wallets array/);
    stubFetch({ code: 1000, message: "ok", result: { wallets: [{ kind: "imported" }] } });
    await expect(listImportedWallets()).rejects.toThrow(/address/);
  });

  it("list reads the kind from the response and refuses a row of a kind it does not know", async () => {
    // A kind this screen has never heard of must not reach the list: the screen
    // offers Detach for what it lists, and Detach may not mean for another kind
    // what it means for an imported address.
    stubFetch({
      code: 1000,
      message: "ok",
      result: { wallets: [{ address: "addr_test1a", kind: "custody", attached_at: "t" }] },
    });
    await expect(listImportedWallets()).rejects.toThrow(/kind/);
    stubFetch({
      code: 1000,
      message: "ok",
      result: { wallets: [{ address: "addr_test1a", attached_at: "t" }] },
    });
    await expect(listImportedWallets()).rejects.toThrow(/kind/);
  });
});

describe("classifyImportError — read from the backend's integer code", () => {
  async function failWith(status: number, code: number) {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code, message: "m" }, { status })));
    return attachImportedWallet({ address: "a", cose_sign1: "84", cose_key: "a4", nonce: "00", expires_at: 1 }).then(
      () => {
        throw new Error("expected a failure");
      },
      (e: unknown) => e,
    );
  }

  it("a bad proof on 403 is not 'signed out'", async () => {
    const e = await failWith(403, 1387);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).rawCode).toBe(1387);
    expect(classifyImportError(e)).toBe("proof_invalid");
  });

  it("maps 1388, 1389 and 3006 on their HTTP statuses", async () => {
    expect(classifyImportError(await failWith(409, 1388))).toBe("already_attached");
    expect(classifyImportError(await failWith(400, 1389))).toBe("proof_expired");
    expect(classifyImportError(await failWith(409, 3006))).toBe("nonce_reused");
  });

  it("a 1388 inside a 200 envelope classifies the same", async () => {
    expect(classifyImportError(await failWith(200, 1388))).toBe("already_attached");
  });

  it("maps 1390 (wrong network) and 1320 on 400, the status the server sends them with", async () => {
    expect(classifyImportError(await failWith(400, 1390))).toBe("network_mismatch");
    expect(classifyImportError(await failWith(400, 1320))).toBe("not_attached");
  });

  it("falls back to the status when there is no known code", async () => {
    expect(classifyImportError(await failWith(401, 1001))).toBe("unauthorized");
    expect(classifyImportError(await failWith(500, 9999))).toBe("other");
    expect(classifyImportError(new Error("x"))).toBe("other");
  });

  it("a 404 with no backend code is a missing route; a coded 404 is not", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Not Found", { status: 404 })));
    expect(classifyImportError(await listImportedWallets().catch((x: unknown) => x))).toBe("unavailable");
    expect(classifyImportError(await failWith(404, 2002))).toBe("other");
  });

  it("a non-JSON error body still yields the status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 403 })));
    const e = await detachImportedWallet("a").catch((x: unknown) => x);
    expect((e as ApiError).rawCode).toBeUndefined();
    expect(classifyImportError(e)).toBe("unauthorized");
  });
});
