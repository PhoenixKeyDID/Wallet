/** The two records behind the Phoenix account: the DID slot and the account copy. */
import { describe, it, expect } from "vitest";
import { newKeyRef, openDidSlot, sealDidSlot } from "../didSlot";
import { backupMark, backupRecord, backupState, walletFromBackup } from "../accountBackup";
import { openVault, sealVault } from "../vault";
import type { StoredWallet } from "../storage";

const PASSWORD = "correct horse battery staple";
const entropy = () => new Uint8Array(32).map((_, i) => i + 1);
const key = () => new Uint8Array(32).fill(9);
const where = () => ({ walletId: "0123456789abcdef", did: "did:prism:owner", keyRef: newKeyRef() });

async function stored(over: Partial<StoredWallet> = {}): Promise<StoredWallet> {
  return {
    id: "0123456789abcdef",
    label: "Savings",
    vault: await sealVault(entropy(), PASSWORD),
    firstAddress: "addr_test1q",
    network: 0,
    createdAt: "2026-12-28T00:00:00.000Z",
    accountIndex: 3,
    derivation: "cip1852",
    ...over,
  };
}

describe("DID slot", () => {
  it("gives back the entropy for the right key", async () => {
    const w = where();
    expect(await openDidSlot(await sealDidSlot(entropy(), key(), w), key(), w.walletId)).toEqual(entropy());
  });

  it("refuses another key, wallet, DID or key name", async () => {
    const w = where();
    const slot = await sealDidSlot(entropy(), key(), w);
    const refused = { key: "did_key_mismatch" };
    await expect(openDidSlot(slot, new Uint8Array(32).fill(8), w.walletId)).rejects.toMatchObject(refused);
    await expect(openDidSlot(slot, key(), "fedcba9876543210")).rejects.toMatchObject(refused);
    await expect(openDidSlot({ ...slot, did: "did:prism:x" }, key(), w.walletId)).rejects.toMatchObject(refused);
    await expect(openDidSlot({ ...slot, keyRef: newKeyRef() }, key(), w.walletId)).rejects.toMatchObject(refused);
  });

  it.each([
    ["short", new Uint8Array(16).fill(9)],
    ["wiped", new Uint8Array(32)],
  ])("refuses a %s key before sealing anything", async (_name, bad) => {
    await expect(sealDidSlot(entropy(), bad, where())).rejects.toMatchObject({ key: "did_key_invalid" });
  });

  it("refuses a format it does not know", async () => {
    const w = where();
    const slot = await sealDidSlot(entropy(), key(), w);
    await expect(openDidSlot({ ...slot, v: 2 as 1 }, key(), w.walletId)).rejects.toMatchObject({
      key: "did_slot_unsupported",
    });
  });
});

describe("account copy", () => {
  it("round-trips and opens with the password it had", async () => {
    const w = await stored();
    const back = walletFromBackup(backupRecord(w));
    // The address is what the copy says; nothing here has derived it yet.
    expect(back).toEqual({ ...w, addressUnproven: true });
    expect(await openVault(back.vault, PASSWORD)).toEqual(entropy());
  });

  it("keeps an old wallet on its old derivation", async () => {
    const w = await stored();
    delete w.derivation;
    expect(walletFromBackup(backupRecord(w))).not.toHaveProperty("derivation");
  });

  it("carries neither the DID slot nor the mark", async () => {
    const w = await stored({ addressUnproven: true });
    w.backup = backupMark(w, "did:prism:owner");
    w.didSlot = await sealDidSlot(entropy(), key(), where());
    const text = backupRecord(w);
    expect(text).not.toContain(w.didSlot.ct);
    expect(Object.keys(JSON.parse(text))).not.toContain("backup");
    expect(Object.keys(JSON.parse(text))).not.toContain("addressUnproven");
  });

  it.each([
    ["not JSON", () => "{"],
    ["null", () => "null"],
    ["another kind", (t: string) => t.replace("phoenix-wallet-backup", "other")],
    ["a newer version", (t: string) => t.replace('"v":1', '"v":2')],
    ["an odd id", (t: string) => t.replace("0123456789abcdef", "../x")],
    ["no derivation", (t: string) => t.replace('"cip1852"', "null")],
  ])("refuses %s", async (_name, spoil) => {
    const text = backupRecord(await stored());
    expect(() => walletFromBackup(spoil(text))).toThrow(expect.objectContaining({ key: "backup_malformed" }));
  });

  it("is stale once the password, account or network changed, and absent for another DID", async () => {
    const w = await stored();
    expect(backupState(w, "did:prism:owner")).toBe("none");
    w.backup = backupMark(w, "did:prism:owner");
    expect(backupState(w, "did:prism:owner")).toBe("current");
    expect(backupState(w, "did:prism:x")).toBe("none");
    expect(backupState({ ...w, vault: await sealVault(entropy(), PASSWORD) }, "did:prism:owner")).toBe("stale");
    expect(backupState({ ...w, accountIndex: 4 }, "did:prism:owner")).toBe("stale");
    expect(backupState({ ...w, network: 1 }, "did:prism:owner")).toBe("stale");
  });
});
