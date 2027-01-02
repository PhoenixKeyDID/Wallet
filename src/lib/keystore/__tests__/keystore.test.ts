/**
 * Tests for the locally-held wallet.
 *
 * The centre of gravity here is the golden-vector block. Everything else in
 * this module can be re-derived by reading it; whether a phrase generated in
 * this browser opens the same wallet in Lace, Yoroi or Eternl cannot. Getting
 * that wrong does not throw — it silently produces a *different, valid* wallet,
 * and the user discovers it when their funds are not where their backup says.
 * So the derivation is pinned against `cardano-serialization-lib`'s own
 * published test vectors, the same ones this platform's Rust core pins to
 * (`PhoenixKey-Core/rust_core/src/cardano.rs`). Three implementations, one
 * answer, or the build fails.
 */
import { describe, it, expect } from "vitest";
import { Buffer } from "buffer";
import BigNumber from "bignumber.js";
import { utils as tyUtils, types as tyTypes } from "@stricahq/typhonjs";

import {
  createMnemonic,
  normalizeMnemonic,
  mnemonicToEntropyBytes,
  entropyToMnemonicPhrase,
  suggestWords,
  isWordInList,
  MnemonicError,
} from "../mnemonic";
import {
  accountFromEntropy,
  rootKeyFromEntropy,
  buildAccount,
  primaryAddress,
  allAddresses,
  GAP_LIMIT,
} from "../derive";
import {
  sealVault,
  openVault,
  changeVaultPassword,
  vaultToJson,
  vaultFromJson,
  toBase64,
  fromBase64,
  VaultError,
  MIN_PASSWORD_LENGTH,
  DEFAULT_KDF,
  EXPORT_KDF,
  type Vault,
} from "../vault";
import { bech32 } from "bech32";
import { witnessesFor, signAndSubmitLocal, assertBodyNamesNetwork, LocalSignError } from "../signer";
import { buildMultiSend, buildSendOutputs } from "../../cardano/send";
import { buildDelegation } from "../../cardano/staking";
import { SubmitUncertainError } from "../../cardano/tx";
import { KoiosBaseError } from "../../cardano/provider";
import { setMainnetSpending } from "../../cardano/mainnetGate";
import { SubmitRejectedError } from "../../cardano/submitError";
import { baseAddress, type PhoenixNetwork } from "../../cardano/address";

// ─── Golden vectors ───────────────────────────────────────────────────────────
//
// Source: cardano-serialization-lib `tests/address.rs` (root_key_12/15/24),
// mirrored in PhoenixKey-Core `rust_core/src/cardano.rs`.

const VECTORS = [
  {
    name: "12-word",
    entropyHex: "df9ed25ed146bf43336a5d7cf7395994",
    phrase: "test walk nut penalty hip pave soap entry language right filter choice",
    testnet:
      "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp",
    mainnet:
      "addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwqfjkjv7",
  },
  {
    name: "15-word",
    entropyHex: "0ccb74f36b7da1649a8144675522d4d8097c6412",
    phrase:
      "art forum devote street sure rather head chuckle guard poverty release quote oak craft enemy",
    testnet:
      "addr_test1qpu5vlrf4xkxv2qpwngf6cjhtw542ayty80v8dyr49rf5ewvxwdrt70qlcpeeagscasafhffqsxy36t90ldv06wqrk2qum8x5w",
    mainnet: null,
  },
  {
    name: "24-word",
    entropyHex: "4e828f9a67ddcff0e6391ad4f26ddb7579f59ba14b6dd4baf63dcfdb9d2420da",
    phrase: null,
    testnet:
      "addr_test1qqy6nhfyks7wdu3dudslys37v252w2nwhv0fw2nfawemmn8k8ttq8f3gag0h89aepvx3xf69g0l9pf80tqv7cve0l33sw96paj",
    mainnet: null,
  },
] as const;

describe("golden vectors — a phrase made here opens the same wallet elsewhere", () => {
  for (const v of VECTORS) {
    it(`${v.name}: derives the address cardano-serialization-lib publishes`, async () => {
      const entropy = Uint8Array.from(Buffer.from(v.entropyHex, "hex"));

      // The words are a lossless view of the entropy, not an independent input.
      if (v.phrase) {
        expect(entropyToMnemonicPhrase(entropy)).toBe(v.phrase);
        expect(Buffer.from(mnemonicToEntropyBytes(v.phrase)).toString("hex")).toBe(v.entropyHex);
      }

      const preprod = await accountFromEntropy(entropy, 0, 0);
      expect(primaryAddress(preprod)).toBe(v.testnet);

      if (v.mainnet) {
        const mainnet = await accountFromEntropy(entropy, 0, 1);
        expect(primaryAddress(mainnet)).toBe(v.mainnet);
      }
    });
  }

  it("preview and preprod share one address — both are testnet id 0", async () => {
    const entropy = Uint8Array.from(Buffer.from(VECTORS[0].entropyHex, "hex"));
    const preprod = await accountFromEntropy(entropy, 0, 0);
    const preview = await accountFromEntropy(entropy, 0, 2);
    expect(primaryAddress(preview)).toBe(primaryAddress(preprod));
  });
});

// ─── Mnemonic ─────────────────────────────────────────────────────────────────

describe("mnemonic", () => {
  it("generates 24 words by default, and they round-trip through entropy", () => {
    const phrase = createMnemonic();
    expect(phrase.split(" ")).toHaveLength(24);
    const entropy = mnemonicToEntropyBytes(phrase);
    expect(entropy).toHaveLength(32);
    expect(entropyToMnemonicPhrase(entropy)).toBe(phrase);
  });

  it("never repeats itself", () => {
    const seen = new Set(Array.from({ length: 8 }, () => createMnemonic()));
    expect(seen.size).toBe(8);
  });

  it("accepts the messy whitespace and case a paste introduces", () => {
    const v = VECTORS[0];
    const messy = `  TEST\twalk   nut\npenalty hip pave soap entry language right filter CHOICE `;
    expect(normalizeMnemonic(messy)).toBe(v.phrase);
    expect(Buffer.from(mnemonicToEntropyBytes(messy)).toString("hex")).toBe(v.entropyHex);
  });

  it("tells a typo apart from a wrong order — they need different fixes", () => {
    // A word that is not in the list at all: one field is wrong.
    expect(() => mnemonicToEntropyBytes(VECTORS[0].phrase.replace("walk", "wallk"))).toThrow(
      "mnemonic_unknown_word",
    );

    // Real words, wrong arrangement: the checksum is what catches this.
    const words = VECTORS[0].phrase.split(" ");
    const swapped = [words[1], words[0], ...words.slice(2)].join(" ");
    expect(() => mnemonicToEntropyBytes(swapped)).toThrow("mnemonic_bad_checksum");
  });

  it("rejects a word count BIP-39 does not define", () => {
    expect(() => mnemonicToEntropyBytes("test walk nut")).toThrow("mnemonic_bad_word_count");
    expect(() => mnemonicToEntropyBytes("   ")).toThrow("mnemonic_empty");
    expect(() => createMnemonic(13 as never)).toThrow(MnemonicError);
  });

  it("suggests completions for a half-typed word during restore", () => {
    expect(suggestWords("abso")).toContain("absorb");
    expect(suggestWords("zzzz")).toEqual([]);
    expect(isWordInList("Walk")).toBe(true);
    expect(isWordInList("wallk")).toBe(false);
  });
});

// ─── Derivation ───────────────────────────────────────────────────────────────

describe("derivation", () => {
  const entropy = Uint8Array.from(Buffer.from(VECTORS[0].entropyHex, "hex"));

  it("materialises a full gap-limit window on both chains", async () => {
    const acct = await accountFromEntropy(entropy, 0, 0);
    expect(acct.external).toHaveLength(GAP_LIMIT);
    expect(acct.internal).toHaveLength(GAP_LIMIT);
    expect(new Set(allAddresses(acct)).size).toBe(GAP_LIMIT * 2);
    expect(acct.external[0]!.path).toBe("1852'/1815'/0'/0/0");
    expect(acct.internal[0]!.path).toBe("1852'/1815'/0'/1/0");
  });

  it("holds a private key for every address it shows, plus stake and dRep", async () => {
    const acct = await accountFromEntropy(entropy, 0, 0);
    // Every address the UI can hand out must be one we can sign for; otherwise
    // funds arrive somewhere the wallet cannot spend from.
    for (const a of [...acct.external, ...acct.internal]) {
      expect(acct.keyByHash.has(a.keyHashHex)).toBe(true);
    }
    expect(acct.keyByHash.has(acct.stakeKeyHashHex)).toBe(true);
    expect(acct.keyByHash.has(acct.drepKeyHashHex)).toBe(true);
    expect(acct.keyByHash.size).toBe(GAP_LIMIT * 2 + 2);
  });

  it("gives different accounts different money", async () => {
    const a0 = await accountFromEntropy(entropy, 0, 0);
    const a1 = await accountFromEntropy(entropy, 1, 0);
    expect(primaryAddress(a1)).not.toBe(primaryAddress(a0));
    expect(a1.rewardAddress).not.toBe(a0.rewardAddress);
  });

  it("is deterministic — the same entropy always rebuilds the same wallet", async () => {
    const root = await rootKeyFromEntropy(entropy);
    const a = buildAccount(root, 0, 0);
    const b = buildAccount(root, 0, 0);
    expect(allAddresses(a)).toEqual(allAddresses(b));
    expect(a.accountXvkHex).toBe(b.accountXvkHex);
  });

  it("wipe() empties the key map so a locked wallet cannot sign", async () => {
    const acct = await accountFromEntropy(entropy, 0, 0);
    expect(acct.keyByHash.size).toBeGreaterThan(0);
    acct.wipe();
    expect(acct.keyByHash.size).toBe(0);
  });
});

// ─── Vault ────────────────────────────────────────────────────────────────────

/** Argon2 at the shipped cost is slow on purpose; tests use a cheap one. */
const FAST_KDF = { t: 1, m: 256, p: 1 };
const PASSWORD = "correct horse battery staple";

describe("vault", () => {
  const entropy = Uint8Array.from(Buffer.from(VECTORS[0].entropyHex, "hex"));

  it("round-trips entropy through a password", async () => {
    const vault = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF });
    const out = await openVault(vault, PASSWORD);
    expect(Buffer.from(out).toString("hex")).toBe(VECTORS[0].entropyHex);
  });

  it("writes every parameter needed to decrypt it, in the clear", async () => {
    const vault = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF });
    // This is the transparency contract: someone holding only this JSON and
    // the password must be able to decrypt it with their own code.
    expect(vault.v).toBe(1);
    expect(vault.kdf.alg).toBe("argon2id");
    expect(vault.cipher.alg).toBe("AES-256-GCM");
    expect(fromBase64(vault.kdf.salt)).toHaveLength(32);
    expect(fromBase64(vault.cipher.iv)).toHaveLength(12);
    // …and the secret is not in there in the clear.
    expect(JSON.stringify(vault)).not.toContain(VECTORS[0].entropyHex);
    expect(vault.ct).not.toContain(toBase64(entropy));
  });

  it("gives two identical passwords two different vaults", async () => {
    const a = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF });
    const b = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF });
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.cipher.iv).not.toBe(b.cipher.iv);
    expect(a.ct).not.toBe(b.ct);
  });

  it("refuses the wrong password", async () => {
    const vault = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF });
    await expect(openVault(vault, PASSWORD + "!")).rejects.toThrow("vault_bad_password");
  });

  it("refuses a password an offline guesser would walk through", async () => {
    await expect(sealVault(entropy, "short", { kdf: FAST_KDF })).rejects.toThrow(
      "vault_password_too_short",
    );
    expect(MIN_PASSWORD_LENGTH).toBeGreaterThanOrEqual(10);
  });

  it("detects a flipped bit in the ciphertext", async () => {
    const vault = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF });
    const ct = fromBase64(vault.ct);
    ct[0] ^= 0x01;
    await expect(openVault({ ...vault, ct: toBase64(ct) }, PASSWORD)).rejects.toThrow(
      "vault_bad_password",
    );
  });

  it("refuses a vault whose KDF cost was quietly turned down", async () => {
    // The attack: rewrite the stored header to t=1,m=8 so the password becomes
    // cheap to brute-force, and let it still decrypt. Binding the header as
    // AES-GCM additional data is what makes that fail instead of succeed.
    const vault = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF });
    const weakened: Vault = { ...vault, kdf: { ...vault.kdf, t: 1, m: 8 } };
    await expect(openVault(weakened, PASSWORD)).rejects.toThrow("vault_bad_password");
  });

  /**
   * "Wrong password" and "your stored vault is damaged" need opposite reactions:
   * type it again, versus stop typing and get the paper phrase. Reporting both
   * the same way is what makes someone with the correct password spend an hour
   * guessing it. The oracle argument that justifies merging *wrong password* and
   * *tampered ciphertext* does not extend to a vault that will not even decode.
   */
  it("tells a damaged vault apart from a wrong password", async () => {
    const vault = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF });
    const damaged: Vault = { ...vault, ct: vault.ct.slice(0, -2) + "!!" };
    await expect(openVault(damaged, PASSWORD)).rejects.toThrow("vault_malformed");
    // And the correct password still opens the undamaged one, so the check above
    // is not passing for the trivial reason that nothing opens.
    expect(Buffer.from(await openVault(vault, PASSWORD)).toString("hex")).toBe(
      VECTORS[0].entropyHex,
    );
  });

  it("refuses a KDF cost high enough to wedge the machine", async () => {
    // The mirror image of the downgrade attack: anyone who can write to the
    // browser's storage can also raise the cost, and the wallet would try to
    // allocate it the moment the owner types their password.
    const vault = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF });
    const bloated: Vault = { ...vault, kdf: { ...vault.kdf, m: 1 << 22 } };
    await expect(openVault(bloated, PASSWORD)).rejects.toThrow("vault_bad_kdf_params");
  });

  it("survives a trip through export and import", async () => {
    const vault = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF, label: "Ví chính" });
    const reloaded = vaultFromJson(vaultToJson(vault));
    expect(reloaded.label).toBe("Ví chính");
    expect(Buffer.from(await openVault(reloaded, PASSWORD)).toString("hex")).toBe(
      VECTORS[0].entropyHex,
    );
  });

  it("still opens after its label is swapped, so a restore can rename it without re-sealing", async () => {
    // The restore screen keeps each saved copy's own name by replacing the
    // label on the new vault. That is only safe while the label stays outside
    // the sealed data: if it ever joins the AAD, this test breaks first.
    const vault = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF, label: "Ví chính" });
    const renamed: Vault = { ...vault, label: "Ví tiết kiệm" };
    expect(Buffer.from(await openVault(renamed, PASSWORD)).toString("hex")).toBe(
      VECTORS[0].entropyHex,
    );
  });

  it("rejects a file that is not a vault, without a stack trace at the user", async () => {
    expect(() => vaultFromJson("not json")).toThrow("vault_not_json");
    expect(() => vaultFromJson('{"v":1}')).toThrow("vault_malformed");
  });

  it("changes the password without changing the wallet", async () => {
    const vault = await sealVault(entropy, PASSWORD, { kdf: FAST_KDF });
    const rekeyed = await changeVaultPassword(vault, PASSWORD, "a whole new passphrase");
    await expect(openVault(rekeyed, PASSWORD)).rejects.toThrow("vault_bad_password");
    expect(Buffer.from(await openVault(rekeyed, "a whole new passphrase")).toString("hex")).toBe(
      VECTORS[0].entropyHex,
    );
  });

  it("ships a cost that is actually memory-hard", () => {
    // 19 MiB / 2 passes is the OWASP baseline. A regression that drops this to
    // PBKDF2-like cost would not fail any other test in this file.
    expect(DEFAULT_KDF.alg).toBe("argon2id");
    expect(DEFAULT_KDF.m).toBeGreaterThanOrEqual(19456);
    expect(DEFAULT_KDF.t).toBeGreaterThanOrEqual(2);
  });
});

// ─── Signing ──────────────────────────────────────────────────────────────────

const NETWORK: PhoenixNetwork = 0;

const PROTOCOL_PARAMS: tyTypes.ProtocolParams = {
  minFeeA: new BigNumber(44),
  minFeeB: new BigNumber(155381),
  stakeKeyDeposit: new BigNumber(2_000_000),
  utxoCostPerByte: new BigNumber(4310),
  collateralPercent: new BigNumber(150),
  priceSteps: new BigNumber(0),
  priceMem: new BigNumber(0),
  maxTxSize: 16384,
  maxValueSize: 5000,
  minFeeRefScriptCostPerByte: new BigNumber(15),
};

const PAYEE = baseAddress("cc".repeat(28), "dd".repeat(28), NETWORK);

function shelley(bech32Addr: string): tyTypes.ShelleyAddress {
  return tyUtils.getAddressFromString(bech32Addr) as tyTypes.ShelleyAddress;
}

async function walletWithFunds(network: PhoenixNetwork = NETWORK) {
  const entropy = Uint8Array.from(Buffer.from(VECTORS[0].entropyHex, "hex"));
  const account = await accountFromEntropy(entropy, 0, network);
  const payee = network === NETWORK ? PAYEE : baseAddress("cc".repeat(28), "dd".repeat(28), network);
  const inputs: tyTypes.Input[] = [
    {
      txId: "11".repeat(32),
      index: 0,
      amount: new BigNumber("10000000"),
      tokens: [],
      address: shelley(account.external[0]!.address),
    },
  ];
  const built = buildMultiSend({
    outputs: buildSendOutputs([{ address: payee, ada: "3", tokens: [] }], network),
    inputs,
    changeAddress: shelley(account.internal[0]!.address),
    protocolParams: PROTOCOL_PARAMS,
    ttl: 50_000_000,
  });
  return { account, built };
}

describe("local signing", () => {
  it("signs exactly the witnesses the transaction asks for — no extras", async () => {
    const { account, built } = await walletWithFunds();
    const required = [...built.transaction.getRequiredWitnesses().keys()];
    const ws = witnessesFor(built, account);

    // One witness per required key hash. An extra witness makes the
    // transaction larger than the fee that was already computed for it, and
    // the node rejects it — so "sign everything we own" is a real bug, not a
    // harmless belt-and-braces.
    expect(ws).toHaveLength(required.length);
    expect(ws.every((w) => w.publicKey.length === 32 && w.signature.length === 64)).toBe(true);

    // The signature must verify against the body hash under that public key.
    const bodyHash = Buffer.from(built.hash, "hex");
    for (const hashHex of required) {
      const prv = account.keyByHash.get(hashHex)!;
      expect(prv.toPublicKey().verify(prv.sign(bodyHash), bodyHash)).toBe(true);
    }
  });

  it("refuses to sign for a key the wallet does not hold", async () => {
    const { account, built } = await walletWithFunds();
    account.keyByHash.clear();
    expect(() => witnessesFor(built, account)).toThrow(LocalSignError);
    expect(() => witnessesFor(built, account)).toThrow("sign_key_not_in_wallet");
  });

  it("refuses an account belonging to another network", async () => {
    const { account, built } = await walletWithFunds();
    await expect(signAndSubmitLocal(built, account, 1, async () => "x")).rejects.toThrow(
      "sign_network_mismatch",
    );
  });

  /**
   * The host's mainnet switch holds at the signer, not only on the three
   * screens: a host that assembles its own screen from the exported builders
   * and this function must not reach the node on mainnet with the switch off.
   */
  it("refuses to sign on mainnet while the host has not turned mainnet spending on", async () => {
    // A real mainnet body: its outputs carry the mainnet header, so the only
    // thing standing between it and a signature is the host's switch.
    const { account: mainnet, built } = await walletWithFunds(1);
    let submits = 0;
    const submit = async () => {
      submits++;
      return "ff".repeat(32);
    };
    await expect(signAndSubmitLocal(built, mainnet, 1, submit)).rejects.toThrow("mainnet_spending_blocked");
    expect(submits).toBe(0);
    // A host calling the exported signer directly is held to the same switch.
    expect(() => witnessesFor(built, mainnet)).toThrow("mainnet_spending_blocked");
    setMainnetSpending(true);
    try {
      await expect(signAndSubmitLocal(built, mainnet, 1, submit)).resolves.toBe("ff".repeat(32));
      expect(submits).toBe(1);
    } finally {
      setMainnetSpending(false);
    }
  });

  /**
   * One seed, same keys on every chain. A body with no output names no chain
   * (the builders never write field 15), so a preprod signature over it is a
   * mainnet signature too. typhon builds such a body whenever the change is
   * too small to carry its own change output: here a delegation funded by a 1 ADA input, the shape a read
   * source that lies about UTxOs can steer a wallet into.
   */
  it("refuses to sign a body with no output on the account's network", async () => {
    const entropy = Uint8Array.from(Buffer.from(VECTORS[0].entropyHex, "hex"));
    const account = await accountFromEntropy(entropy, 0, NETWORK);
    const built = buildDelegation({
      rewardAddress: (tyUtils.getAddressFromString(account.rewardAddress) as { getHex(): string }).getHex(),
      poolId: bech32.encode("pool", bech32.toWords(Buffer.alloc(28, 0xab)), 200),
      needsRegistration: false,
      inputs: [
        {
          txId: "22".repeat(32),
          index: 0,
          amount: new BigNumber("1000000"),
          tokens: [],
          address: shelley(account.external[0]!.address),
        },
      ],
      changeAddress: shelley(account.internal[0]!.address),
      protocolParams: PROTOCOL_PARAMS,
      tip: 50_000_000,
    });
    // The attack shape is real, not hand-made: the builder itself left no output.
    expect(built.transaction.getOutputs()).toHaveLength(0);
    expect(built.transaction.getCertificates()).toHaveLength(1);

    let submits = 0;
    await expect(
      signAndSubmitLocal(built, account, NETWORK, async () => {
        submits++;
        return "ff".repeat(32);
      }),
    ).rejects.toThrow("sign_body_names_no_network");
    expect(submits).toBe(0);
    expect(() => assertBodyNamesNetwork(built, NETWORK)).toThrow(LocalSignError);
    // The exported signer on its own refuses too, not only the submit path.
    expect(() => witnessesFor(built, account)).toThrow("sign_body_names_no_network");
  });

  it("refuses a body whose only outputs are on another network", async () => {
    const { built } = await walletWithFunds();
    // Every output of this preprod body carries the testnet header: it names
    // preprod (and preview, which shares the header), and not mainnet.
    expect(() => assertBodyNamesNetwork(built, 0)).not.toThrow();
    expect(() => assertBodyNamesNetwork(built, 2)).not.toThrow();
    expect(() => assertBodyNamesNetwork(built, 1)).toThrow("sign_body_names_no_network");
  });

  it("submits the signed bytes, which are longer than the unsigned ones", async () => {
    const { account, built } = await walletWithFunds();
    const unsignedLen = built.unsignedCbor.length;
    let submitted = "";
    const hash = await signAndSubmitLocal(built, account, NETWORK, async (cbor) => {
      submitted = cbor;
      return "ff".repeat(32);
    });
    expect(hash).toBe("ff".repeat(32));
    expect(submitted.length).toBeGreaterThan(unsignedLen);
  });

  it("hands back the tx hash when the submit's outcome is unknown", async () => {
    const { account, built } = await walletWithFunds();
    const err = await signAndSubmitLocal(built, account, NETWORK, async () => {
      throw new Error("indexer unreachable");
    }).catch((e) => e);
    // Same contract as the CIP-30 path: without the hash the only way to
    // resolve the doubt is to resend and risk paying twice.
    expect(err).toBeInstanceOf(SubmitUncertainError);
    expect((err as SubmitUncertainError).txHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("does not call it unknown when there was nowhere to send it", async () => {
    // A hash handed back here sends the person to look up a payment that never
    // left the device, and locks the form until they do.
    const { account, built } = await walletWithFunds();
    const noRoot = new KoiosBaseError("no root in this build");
    await expect(
      signAndSubmitLocal(built, account, NETWORK, async () => {
        throw noRoot;
      }),
    ).rejects.toBe(noRoot);
  });

  it("does not call a rejection unknown — the node answering no is an answer", async () => {
    // The direction that decides whether the uncertain notice keeps being read.
    // A 4xx means the node read the transaction and refused it: nothing was
    // recorded, and no hash exists on any explorer. Wrapping it as uncertain
    // locks the screen and sends the reader to look up something that is not
    // there — and after that, the notice means nothing to them.
    const { account, built } = await walletWithFunds();
    const err = await signAndSubmitLocal(built, account, NETWORK, async () => {
      throw new SubmitRejectedError(400, "FeeTooSmallUTxO", "Koios /submittx");
    }).catch((e) => e);
    expect(err).toBeInstanceOf(SubmitRejectedError);
    expect(err).not.toBeInstanceOf(SubmitUncertainError);
    // The node's own words reach the screen. "Something went wrong" cannot tell
    // anyone what to change.
    expect((err as Error).message).toContain("FeeTooSmallUTxO");
  });

  it("calls a 400 for already spent inputs unknown, and hands the hash back to look up", async () => {
    const { account, built } = await walletWithFunds();
    const err = await signAndSubmitLocal(built, account, NETWORK, async () => {
      throw new SubmitRejectedError(400, "BadInputsUTxO", "Koios /submittx");
    }).catch((e) => e);
    expect(err).toBeInstanceOf(SubmitUncertainError);
    expect((err as SubmitUncertainError).txHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("calls a 400 with no ledger rule unknown — a proxy can answer it after the bytes reached a node", async () => {
    // Issue #71: the status alone cannot say the node never read the bytes.
    // Rethrowing this one as the node's own refusal tells the caller the send
    // failed; the payment gets built again from other inputs, and the person
    // pays twice.
    const { account, built } = await walletWithFunds();
    const err = await signAndSubmitLocal(built, account, NETWORK, async () => {
      throw new SubmitRejectedError(400, "upstream connect error or disconnect/reset before headers", "Koios /submittx");
    }).catch((e) => e);
    expect(err).toBeInstanceOf(SubmitUncertainError);
    expect((err as SubmitUncertainError).txHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("still calls the measured socket 400 a rejection — the bytes were refused before any node read them", async () => {
    // The one non-ledger 400 measured as pre-node (Koios's own backend
    // failing to connect to a node). It is as definite as a ledger refusal.
    const { account, built } = await walletWithFunds();
    const err = await signAndSubmitLocal(built, account, NETWORK, async () => {
      throw new SubmitRejectedError(
        400,
        "TxCmdTxSubmitConnectionError: Network.Socket.connect: <socket: 14>: does not exist (No such file or directory)",
        "Koios /submittx",
      );
    }).catch((e) => e);
    expect(err).toBeInstanceOf(SubmitRejectedError);
    expect(err).not.toBeInstanceOf(SubmitUncertainError);
  });

  it("still calls a 5xx unknown — a failure on the way back says nothing about the way in", async () => {
    // The boundary, from the other side. `SubmitRejectedError` alone is not the
    // test: a gateway that dies after forwarding the transaction produces one
    // too, and that transaction may well be on-chain.
    const { account, built } = await walletWithFunds();
    const err = await signAndSubmitLocal(built, account, NETWORK, async () => {
      throw new SubmitRejectedError(503, "upstream unavailable", "Koios /submittx");
    }).catch((e) => e);
    expect(err).toBeInstanceOf(SubmitUncertainError);
    expect((err as SubmitUncertainError).txHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

// ─── The escape hatch ─────────────────────────────────────────────────────────

describe("independent recovery", () => {
  it.each([
    ["stores", FAST_KDF],
    ["exports", EXPORT_KDF],
  ])("scripts/decrypt-vault.mjs opens a vault this wallet %s", async (_name, kdf) => {
    // The vault docs promise a user can get their key out without this
    // wallet. A promise in a comment rots; this runs the actual script, in a
    // separate process, sharing no code with `vault.ts`, and checks it returns
    // the exact entropy that went in.
    const { execFileSync } = await import("node:child_process");
    const { writeFileSync, rmSync, mkdtempSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");

    const entropy = Uint8Array.from(Buffer.from(VECTORS[0].entropyHex, "hex"));
    const vault = await sealVault(entropy, PASSWORD, { kdf });
    expect((await openVault(vault, PASSWORD)).length).toBe(entropy.length);

    const dir = mkdtempSync(join(tmpdir(), "phoenix-vault-"));
    const file = join(dir, "w.vault.json");
    try {
      writeFileSync(file, vaultToJson(vault));
      const out = execFileSync(process.execPath, ["scripts/decrypt-vault.mjs", file], {
        // On stdin, never in the environment or the command line: both are
        // readable by other programs of the same user.
        input: PASSWORD,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "ignore"],
      });
      expect(out).toContain(VECTORS[0].entropyHex);
      // The words too: they are what every other wallet asks for.
      expect(out).toContain(VECTORS[0].phrase);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // Three derivations at the export cost: 6 s on an idle laptop, over 30 s on
    // a busy build machine.
  }, 180_000);
});
