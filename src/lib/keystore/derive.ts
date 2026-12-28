/**
 * CIP-1852 key derivation for a locally-held wallet.
 *
 *     m / 1852' / 1815' / account' / role / index
 *     role: 0 external payment · 1 internal change · 2 stake · 3 dRep
 *
 * Every step above `role` is **hardened**, and that is the whole security
 * argument for holding keys here at all. Soft (`CKDpub`) derivation is
 * invertible in the private direction — the account extended *public* key plus
 * the private key of any one soft child gives the account private key back, and
 * with it every address the account will ever have. Hardening the path down to
 * the account means a leaked child key stays a leaked child key.
 *
 * That is also why this module is separate from `../cardano/xpub.ts`. That one
 * does soft derivation on purpose, because watch-only mode only ever holds
 * public material. The two must never be confused, so they do not share code.
 */
import "../node-globals";
import { Buffer } from "buffer";
import { hmac } from "@noble/hashes/hmac";
import { sha512 } from "@noble/hashes/sha512";
import { Bip32PrivateKey, PrivateKey } from "@stricahq/bip32ed25519";
import { baseAddress, rewardAddress, type PhoenixNetwork } from "../cardano/address";

const PURPOSE = 1852;
const COIN_TYPE = 1815;

export const ROLE = {
  external: 0,
  internal: 1,
  stake: 2,
  drep: 3,
} as const;

/**
 * How many addresses of each role to materialise.
 *
 * BIP-44 sets the gap limit at 20: a wallet scanning for used addresses stops
 * after 20 unused ones in a row. Deriving the same 20 means a wallet restored
 * here finds the same funds any other BIP-44 wallet would, and — more to the
 * point for signing — that we hold a key for every input a restored wallet can
 * legitimately be asked to spend.
 */
export const GAP_LIMIT = 20;

export type DerivedAddress = {
  /** `1852'/1815'/a'/role/index`, shown in the UI so a path can be checked. */
  path: string;
  role: number;
  index: number;
  /** Payment key hash, hex. */
  keyHashHex: string;
  /** bech32 base address (payment + this account's stake credential). */
  address: string;
};

/**
 * An account with its private keys live in memory.
 *
 * `keyByHash` is the piece that actually matters at signing time: the
 * transaction builder reports which key hashes it needs a witness from, and
 * this map answers. Nothing signs by guessing.
 */
export type Account = {
  accountIndex: number;
  network: PhoenixNetwork;
  /** Account-level extended public key, bech32 `acct_xvk` — safe to display. */
  accountXvkHex: string;
  stakeKeyHashHex: string;
  drepKeyHashHex: string;
  rewardAddress: string;
  external: DerivedAddress[];
  internal: DerivedAddress[];
  /** payment/stake/dRep key hash (hex) → the private key that satisfies it. */
  keyByHash: Map<string, PrivateKey>;
  /**
   * True when this account opens at addresses other Cardano wallets do not
   * derive from the same phrase: it was made before `childKey` existed and one
   * of its nodes hit the library's short-key case. The money is safe and
   * spendable here; the phrase alone would not find it elsewhere, so the UI
   * asks the person to move it to a new wallet.
   */
  nonStandardAddresses: boolean;
  /** Best-effort scrub of the private key bytes held here. */
  wipe(): void;
};

/**
 * Which child derivation an account is opened with.
 *
 * `cip1852` is the standard, and what every wallet saved from now on uses.
 * `library` is `@stricahq/bip32ed25519`'s own `derive()`, wrong for about one
 * wallet in 18,700 (see `childKey`). A wallet saved while this module still
 * used it must keep opening at the addresses it has already shown and been paid
 * at, so its record — one without `derivation` — is opened with `library`. For
 * every other wallet the two give the same keys.
 */
export type Derivation = "cip1852" | "library";

/**
 * Overwrite the bytes a key object is still holding.
 *
 * Both `PrivateKey.toBytes()` and `Bip32PrivateKey.toBytes()` return the live
 * internal buffer rather than a copy, so filling it with zeroes really does
 * scrub the key — measured, not assumed. A frozen buffer is not worth failing a
 * lock over, so a throw here is swallowed.
 */
function zeroLiveBytes(key: { toBytes(): Uint8Array }): void {
  try {
    key.toBytes().fill(0);
  } catch {
    /* nothing useful to do: the lock must still complete */
  }
}

/** Root extended private key from BIP-39 entropy, per Icarus / CIP-3. */
export async function rootKeyFromEntropy(entropy: Uint8Array): Promise<Bip32PrivateKey> {
  return Bip32PrivateKey.fromEntropy(Buffer.from(entropy));
}

const HARDENED = 0x80000000;
const XPRV_LEN = 96;

/**
 * One BIP32-Ed25519 (V2) child step: `kl ‖ kr ‖ chain code`, 96 bytes, always.
 *
 * `@stricahq/bip32ed25519` 1.1.2 drops the leading zero of `kr` when the sum
 * comes out shorter than 32 bytes, and its padding is measured in hex digits
 * instead of bytes, so it never pads. The node is then 95 bytes long, every
 * later read of its chain code is shifted by one, and everything below it is a
 * valid key at an address no other wallet derives from that phrase. Over the
 * seven nodes an account hangs on, that is about one wallet in 18,700.
 *
 * The sums are done byte by byte into fixed 32-byte halves, so there is no
 * length to get wrong and no copy of the key left behind as a big number.
 */
export function childKey(parent: Bip32PrivateKey, index: number): Bip32PrivateKey {
  const x = parent.toBytes();
  if (x.length !== XPRV_LEN) throw new Error(`extended private key must be ${XPRV_LEN} bytes, got ${x.length}`);
  const hardened = index >= HARDENED;
  const body = hardened ? x.subarray(0, 64) : parent.toBip32PublicKey().toBytes().subarray(0, 32);
  const data = Buffer.alloc(1 + body.length + 4);
  data.set(body, 1);
  data.writeUInt32LE(index, 1 + body.length);
  const chainCode = x.subarray(64, 96);
  data[0] = hardened ? 0x00 : 0x02;
  const z = hmac(sha512, chainCode, data);
  data[0] = hardened ? 0x01 : 0x03;
  const c = hmac(sha512, chainCode, data);

  const out = Buffer.alloc(XPRV_LEN);
  // kl' = kl + 8 · z[0..28], little-endian.
  for (let i = 0, carry = 0; i < 32; i += 1) {
    carry += x[i]! + (i < 28 ? 8 * z[i]! : 0);
    out[i] = carry & 0xff;
    carry >>>= 8;
  }
  // kr' = (kr + z[32..64]) mod 2^256, little-endian.
  for (let i = 0, carry = 0; i < 32; i += 1) {
    carry += x[32 + i]! + z[32 + i]!;
    out[32 + i] = carry & 0xff;
    carry >>>= 8;
  }
  out.set(c.subarray(32, 64), 64);
  data.fill(0);
  z.fill(0);
  c.fill(0);
  return new Bip32PrivateKey(out);
}

const step = (derivation: Derivation) =>
  derivation === "library"
    ? (parent: Bip32PrivateKey, index: number) => parent.derive(index)
    : childKey;

/** `m/1852'/1815'/account'` — the account extended private key. */
export function accountKey(
  root: Bip32PrivateKey,
  accountIndex: number,
  derivation: Derivation = "cip1852",
): Bip32PrivateKey {
  const child = step(derivation);
  const purpose = child(root, HARDENED + PURPOSE);
  const coin = child(purpose, HARDENED + COIN_TYPE);
  const acct = child(coin, HARDENED + accountIndex);
  // Either of these regenerates every account; neither is needed again.
  zeroLiveBytes(purpose);
  zeroLiveBytes(coin);
  return acct;
}

function pathOf(accountIndex: number, role: number, index: number): string {
  return `1852'/1815'/${accountIndex}'/${role}/${index}`;
}

/**
 * Materialise an account: derive the stake key, the dRep key, and `GAP_LIMIT`
 * addresses on each of the external and internal chains, and index every
 * private key by its hash.
 */
export function buildAccount(
  root: Bip32PrivateKey,
  accountIndex: number,
  network: PhoenixNetwork,
  /**
   * Addresses to derive per chain. Defaults to `GAP_LIMIT`, which is right for
   * a wallet created here and wrong for one restored from an account with a
   * longer history — see `cardano/gapScan.ts`. Passing a scanned depth is what
   * turns "balance smaller than the truth, silently" into a correct balance,
   * and it must be passed at build time because an `Account` deliberately does
   * not retain the account private key it would need to extend itself later.
   */
  depth: number = GAP_LIMIT,
  derivation: Derivation = "cip1852",
): Account {
  if (!Number.isInteger(depth) || depth < GAP_LIMIT) {
    throw new Error(`depth must be an integer of at least GAP_LIMIT (${GAP_LIMIT})`);
  }
  const child = step(derivation);
  const acct = accountKey(root, accountIndex, derivation);

  // `toPrivateKey` copies, so the extended leaf is scrubbed as soon as the
  // signing key is out of it, and each role node once its leaves are.
  const leaf = (branch: Bip32PrivateKey, index: number): PrivateKey => {
    const node = child(branch, index);
    const prv = node.toPrivateKey();
    zeroLiveBytes(node);
    return prv;
  };
  const single = (role: number): PrivateKey => {
    const branch = child(acct, role);
    const prv = leaf(branch, 0);
    zeroLiveBytes(branch);
    return prv;
  };

  const stakePrv = single(ROLE.stake);
  const drepPrv = single(ROLE.drep);
  const stakeKeyHashHex = stakePrv.toPublicKey().hash().toString("hex");
  const drepKeyHashHex = drepPrv.toPublicKey().hash().toString("hex");

  const keyByHash = new Map<string, PrivateKey>();
  keyByHash.set(stakeKeyHashHex, stakePrv);
  keyByHash.set(drepKeyHashHex, drepPrv);

  const chain = (role: number): DerivedAddress[] => {
    const branch = child(acct, role);
    const out: DerivedAddress[] = [];
    for (let i = 0; i < depth; i += 1) {
      const prv = leaf(branch, i);
      const keyHashHex = prv.toPublicKey().hash().toString("hex");
      keyByHash.set(keyHashHex, prv);
      out.push({
        path: pathOf(accountIndex, role, i),
        role,
        index: i,
        keyHashHex,
        address: baseAddress(keyHashHex, stakeKeyHashHex, network),
      });
    }
    zeroLiveBytes(branch);
    return out;
  };

  return {
    accountIndex,
    network,
    accountXvkHex: acct.toBip32PublicKey().toBytes().toString("hex"),
    stakeKeyHashHex,
    drepKeyHashHex,
    rewardAddress: rewardAddress(stakeKeyHashHex, network),
    external: chain(ROLE.external),
    internal: chain(ROLE.internal),
    keyByHash,
    nonStandardAddresses: derivation === "library" && differsFromStandard(root, accountIndex, keyByHash),
    wipe() {
      for (const prv of keyByHash.values()) {
        // `toBytes()` hands back the live buffer, so zeroing it scrubs the key.
        // JavaScript gives no guarantee the engine kept no other copy — this
        // shortens the window, it does not close it. The honest mitigation for
        // a compromised machine is a hardware wallet, and the UI says so.
        zeroLiveBytes(prv);
      }
      keyByHash.clear();
      // The account extended key is the one that mattered most and was the one
      // being missed: every key above is derived *from* it, so leaving it intact
      // meant a lock that scrubbed the leaves and left the trunk. It is wiped
      // last, after the keys derived from it, so an exception part-way through
      // cannot leave the trunk alive while the leaves are already gone.
      zeroLiveBytes(acct);
    },
  };
}

/**
 * Whether the keys just derived with the library differ from the standard's.
 * One leaf per role answers for the whole role: a node that differs moves every
 * key below it.
 */
function differsFromStandard(
  root: Bip32PrivateKey,
  accountIndex: number,
  keyByHash: ReadonlyMap<string, PrivateKey>,
): boolean {
  const acct = accountKey(root, accountIndex);
  try {
    return Object.values(ROLE).some((role) => {
      const branch = childKey(acct, role);
      const node = childKey(branch, 0);
      const prv = node.toPrivateKey();
      const known = keyByHash.has(prv.toPublicKey().hash().toString("hex"));
      zeroLiveBytes(prv);
      zeroLiveBytes(node);
      zeroLiveBytes(branch);
      return !known;
    });
  } finally {
    zeroLiveBytes(acct);
  }
}

/** Entropy → fully derived account, the whole path in one call. */
export async function accountFromEntropy(
  entropy: Uint8Array,
  accountIndex: number,
  network: PhoenixNetwork,
  depth: number = GAP_LIMIT,
  derivation: Derivation = "cip1852",
): Promise<Account> {
  const root = await rootKeyFromEntropy(entropy);
  // The scrub below only happens on the way out through `wipe()`, and `wipe()`
  // only exists once this function returns. `buildAccount` throws for a bad
  // depth (three of the existing tests take exactly that path) and for a network
  // byte that fails address encoding — and on those paths the root, which
  // regenerates every key of every account, is left in the heap with nothing
  // able to reach it. The caller's `finally` scrubs the *entropy*; this is the
  // secret derived from it, and it is worth the same.
  let account;
  try {
    account = buildAccount(root, accountIndex, network, depth, derivation);
  } catch (e) {
    zeroLiveBytes(root);
    throw e;
  }
  // The root belongs to this function, not to `buildAccount`, so this is the
  // only place allowed to scrub it — `buildAccount` is also called with a root
  // the caller still owns and must not destroy. The root regenerates every key
  // for every account, so a lock that leaves it in the heap is a lock in name.
  //
  // `depth` changes how many keys hang off that root, and changes nothing about
  // this: a deeper account has more leaves to scrub, all of them reachable from
  // `keyByHash`, and the root still has to die here.
  return {
    ...account,
    wipe() {
      account.wipe();
      zeroLiveBytes(root);
    },
  };
}

/** The first external address — what "your address" means in the UI. */
export function primaryAddress(account: Account): string {
  const first = account.external[0];
  if (!first) throw new Error("account has no external addresses");
  return first.address;
}

/** Every address the account controls, for balance lookups and ownership checks. */
export function allAddresses(account: Account): string[] {
  return [...account.external, ...account.internal].map((a) => a.address);
}
