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
import { VaultError, vaultFromJson, type Vault } from "./vault";
import type { StoredWallet } from "./storage";

/** What this device remembers about the copy it last saw stored and read back. */
export type BackupMark = {
  did: string;
  at: string;
  /** `ct` of the vault that was copied; a new password makes a new one. */
  vaultCt: string;
};

const KIND = "phoenix-wallet-backup";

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

/** Read a copy back. Anything not written by `backupRecord` is refused. */
export function walletFromBackup(text: string): StoredWallet {
  let r: Record<string, unknown>;
  try {
    r = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new VaultError("backup_malformed");
  }
  const bad =
    r === null ||
    typeof r !== "object" ||
    r.kind !== KIND ||
    r.v !== 1 ||
    typeof r.id !== "string" ||
    !/^[0-9a-f]{16}$/.test(r.id) ||
    typeof r.label !== "string" ||
    typeof r.firstAddress !== "string" ||
    typeof r.createdAt !== "string" ||
    !(r.network === 0 || r.network === 1 || r.network === 2) ||
    !Number.isInteger(r.accountIndex) ||
    (r.accountIndex as number) < 0 ||
    (r.accountIndex as number) >= 2 ** 31 ||
    !(r.derivation === "cip1852" || r.derivation === "library");
  if (bad) throw new VaultError("backup_malformed");
  const vault: Vault = vaultFromJson(JSON.stringify(r.vault ?? null));
  return {
    id: r.id as string,
    label: r.label as string,
    vault,
    firstAddress: r.firstAddress as string,
    network: r.network as number,
    createdAt: r.createdAt as string,
    accountIndex: r.accountIndex as number,
    // Absent means "library": see `StoredWallet.derivation`.
    ...(r.derivation === "cip1852" ? { derivation: "cip1852" as const } : {}),
  };
}

/** `none`: no copy in this account. `stale`: the password changed since. */
export function backupState(w: StoredWallet, did: string): "none" | "stale" | "current" {
  if (!w.backup || w.backup.did !== did) return "none";
  return w.backup.vaultCt === w.vault.ct ? "current" : "stale";
}
