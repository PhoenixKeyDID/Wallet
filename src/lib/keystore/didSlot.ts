/**
 * A second way to open a stored wallet: a key released by the Phoenix app.
 *
 * The password vault is untouched and stays required. Turning this on puts a
 * slot beside it, holding the same entropy sealed under a 32-byte key that the
 * app gives out after the owner approves on their phone. The slot never leaves
 * this device: it is not in the exported file and not in the account backup.
 *
 * What it does not do: the slot holds the whole seed, so whoever has both the
 * slot and the key has the seed. "Opens but does not export" is a rule of the
 * screens, not of the cryptography. See `Specs/phoenix-account.md`.
 */
import { VaultError, fromBase64, toBase64 } from "./vault";

export type DidSlot = {
  v: 1;
  /** The DID that turned this on. Another account cannot be asked for the key. */
  did: string;
  /** 16 random bytes, base64. Names the key to the app; not a secret. */
  keyRef: string;
  /** base64, 12 bytes. */
  iv: string;
  /** base64 of ciphertext ‖ GCM tag. */
  ct: string;
};

const INFO = "phoenix-wallet-did-slot-v1";
const KEY_BYTES = 32;

function webCrypto(): Crypto {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c?.subtle) throw new VaultError("vault_no_webcrypto");
  return c;
}

/** A fresh name for a key, chosen each time the feature is turned on. */
export function newKeyRef(): string {
  return toBase64(webCrypto().getRandomValues(new Uint8Array(16)));
}

/**
 * Everything the slot must not be moved between: another wallet record,
 * another account, another key. An array, so that no two different inputs
 * serialise to the same bytes.
 */
function slotAad(walletId: string, did: string, keyRef: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify([INFO, walletId, did, keyRef]));
}

async function slotKey(unlockKey: Uint8Array, use: "encrypt" | "decrypt"): Promise<CryptoKey> {
  if (!(unlockKey instanceof Uint8Array) || unlockKey.length !== KEY_BYTES) {
    throw new VaultError("did_key_invalid");
  }
  // An all-zero key is what a wiped or never-filled buffer looks like.
  if (unlockKey.every((b) => b === 0)) throw new VaultError("did_key_invalid");
  const { subtle } = webCrypto();
  const ikm = new Uint8Array(unlockKey);
  try {
    const base = await subtle.importKey("raw", ikm, "HKDF", false, ["deriveKey"]);
    return await subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode(INFO) },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      [use],
    );
  } finally {
    ikm.fill(0);
  }
}

/** Seal the wallet's entropy under the app's key. The caller wipes both. */
export async function sealDidSlot(
  entropy: Uint8Array,
  unlockKey: Uint8Array,
  where: { walletId: string; did: string; keyRef: string },
): Promise<DidSlot> {
  const key = await slotKey(unlockKey, "encrypt");
  const iv = webCrypto().getRandomValues(new Uint8Array(12));
  const plain = new Uint8Array(entropy);
  try {
    const ct = await webCrypto().subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: slotAad(where.walletId, where.did, where.keyRef) },
      key,
      plain,
    );
    return {
      v: 1,
      did: where.did,
      keyRef: where.keyRef,
      iv: toBase64(iv),
      ct: toBase64(new Uint8Array(ct)),
    };
  } finally {
    plain.fill(0);
  }
}

/** Open a slot. The caller wipes the returned entropy and the key. */
export async function openDidSlot(
  slot: DidSlot,
  unlockKey: Uint8Array,
  walletId: string,
): Promise<Uint8Array> {
  if (slot.v !== 1) throw new VaultError("did_slot_unsupported");
  // Told apart from a wrong key: approving again cannot repair a damaged slot.
  let iv: Uint8Array<ArrayBuffer>;
  let ct: Uint8Array<ArrayBuffer>;
  try {
    iv = new Uint8Array(fromBase64(slot.iv));
    ct = new Uint8Array(fromBase64(slot.ct));
  } catch {
    throw new VaultError("did_slot_damaged");
  }
  if (iv.length !== 12 || ct.length < 32) throw new VaultError("did_slot_damaged");
  const key = await slotKey(unlockKey, "decrypt");
  try {
    const plain = await webCrypto().subtle.decrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: slotAad(walletId, slot.did, slot.keyRef),
      },
      key,
      ct,
    );
    return new Uint8Array(plain);
  } catch {
    throw new VaultError("did_key_mismatch");
  }
}
