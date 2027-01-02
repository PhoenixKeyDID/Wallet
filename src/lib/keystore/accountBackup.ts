/**
 * The copy of a wallet that goes to the owner's Phoenix account.
 *
 * It carries the password vault as it is stored here — still sealed under the
 * wallet password. So nobody who handles the copy can read the seed: not the
 * host, not the storage, and not a person who tricked the owner into approving
 * a restore on the phone. The price is stated on the screen: opening a restored
 * wallet takes the password it had when the copy was made.
 *
 * The host seals this text again for the account before it stores it, because
 * the address and the label in it would tie a DID to a wallet.
 */
import { VaultError, toBase64, vaultFromJson, vaultIsOpenable, type Vault } from "./vault";
import type { StoredWallet } from "./storage";

/** What this device remembers about the copy it last saw stored and read back. */
export type BackupMark = {
  did: string;
  at: string;
  /** Which saving this was. The account names another one when a device replaced it. */
  rev: string;
  /** `ct` of the vault that was copied; a new password makes a new one. */
  vaultCt: string;
  accountIndex: number;
  network: number;
  firstAddress: string;
};

/** A fresh name for one saving of a copy. */
export function newCopyRev(): string {
  return toBase64(crypto.getRandomValues(new Uint8Array(16)));
}

/** What to remember once `w` is known to be in the account of `did` as `rev`. */
export function backupMark(w: StoredWallet, did: string, rev: string): BackupMark {
  return {
    did,
    rev,
    at: new Date().toISOString(),
    vaultCt: w.vault.ct,
    accountIndex: w.accountIndex ?? 0,
    network: w.network,
    firstAddress: w.firstAddress,
  };
}

const KIND = "phoenix-wallet-backup";

/** Longer than anyone names a wallet. A copy's label is cut here, not refused. */
const LABEL_MAX = 200;

/** The text handed to the host. Never includes the DID slot. */
export function backupRecord(w: StoredWallet): string {
  return JSON.stringify({
    kind: KIND,
    v: 1,
    id: w.id,
    label: w.label,
    vault: w.vault,
    firstAddress: w.firstAddress,
    network: w.network,
    createdAt: w.createdAt,
    accountIndex: w.accountIndex ?? 0,
    // Which derivation the wallet opens with. Lost, one old wallet in 18,700
    // would come back at other addresses and look empty.
    derivation: w.derivation ?? "library",
  });
}

/**
 * Read a copy back. Anything not written by `backupRecord` is refused.
 *
 * The vault proves itself when it is opened; the address beside it does not. So
 * the wallet comes back marked, and shows no address until the first opening
 * has derived it.
 */
export function walletFromBackup(text: string): StoredWallet {
  let r: Record<string, unknown>;
  try {
    r = (JSON.parse(text) ?? {}) as Record<string, unknown>;
  } catch {
    throw new VaultError("backup_malformed");
  }
  const { kind, v, id, label, firstAddress, createdAt, network, accountIndex, derivation } = r;
  if (
    kind !== KIND ||
    v !== 1 ||
    typeof id !== "string" ||
    !/^[0-9a-f]{16}$/.test(id) ||
    typeof label !== "string" ||
    typeof firstAddress !== "string" ||
    typeof createdAt !== "string" ||
    Number.isNaN(Date.parse(createdAt)) ||
    !(network === 0 || network === 1 || network === 2) ||
    typeof accountIndex !== "number" ||
    !Number.isInteger(accountIndex) ||
    accountIndex < 0 ||
    accountIndex >= 2 ** 31 ||
    !(derivation === "cip1852" || derivation === "library")
  ) {
    throw new VaultError("backup_malformed");
  }
  let vault: Vault;
  try {
    vault = vaultFromJson(JSON.stringify(r.vault ?? null));
  } catch {
    throw new VaultError("backup_malformed");
  }
  if (!vaultIsOpenable(vault)) throw new VaultError("backup_malformed");
  return {
    id,
    label: label.slice(0, LABEL_MAX),
    vault,
    firstAddress,
    addressUnproven: true,
    network,
    createdAt,
    accountIndex,
    // Absent means "library": see `StoredWallet.derivation`.
    ...(derivation === "cip1852" ? { derivation } : {}),
  };
}

/**
 * `none`: never copied to this account. `stale`: the password, account or
 * network changed since, or the address in the copy turned out wrong. Says what this device remembers; whether the account
 * still has the copy is asked of the account.
 */
export function backupState(w: StoredWallet, did: string): "none" | "stale" | "current" {
  const m = w.backup;
  if (!m || m.did !== did) return "none";
  return m.vaultCt === w.vault.ct &&
    m.accountIndex === (w.accountIndex ?? 0) &&
    m.network === w.network &&
    m.firstAddress === w.firstAddress
    ? "current"
    : "stale";
}
