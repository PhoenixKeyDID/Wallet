// @vitest-environment happy-dom
/**
 * The Phoenix account on the web panel: a copy counts only once it is read
 * back, and the phone's key opens the wallet without a password.
 *
 * Storage is replaced by a Map and Argon2id by a stand-in; the DID slot and
 * the backup record are the real ones. The overrides stay untyped, because a
 * typed keystore import in this file would widen check:keystore-boundary.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { act, render, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../../../../locales/en/wallet.json";
import { KoiosBaseMissingError } from "@/lib/cardano/provider";
import * as toast from "@/lib/toast";
import { askPhone, pageOnScreen, type PhoenixAccount } from "../phoenixAccount";

const { ADDRESS, MAINNET, BAD, PASSWORD, ID, records, opened, reading, deriving, writing } = vi.hoisted(() => ({
  ADDRESS: "addr_test1qtestaddressforphoenixaccount",
  MAINNET: "addr1qmainnetaddressforphoenixaccount",
  BAD: "vault_bad_password",
  PASSWORD: "correct horse battery staple",
  ID: "0123456789abcdef",
  records: new Map<string, Record<string, unknown>>(),
  opened: [] as string[],
  reading: { balance: (): unknown => ({ lovelace: BigInt(0), assets: [] }) },
  /** Lets a test hold a write open. */
  writing: { until: Promise.resolve() as Promise<void>, fails: false },
  /** Lets a test hold a derivation open. */
  deriving: { until: Promise.resolve() as Promise<void>, proofFails: false, wiped: 0 },
}));

vi.mock("@/lib/keystore/storage", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    isExtensionContext: () => false,
    vaultStore: () => ({
      list: async () => [...records.values()],
      get: async (id: string) => records.get(id),
      put: async (w: Record<string, unknown>) => void records.set(w.id as string, w),
      edit: async (id: string, change: (now?: Record<string, unknown>) => Record<string, unknown> | undefined) => {
        await writing.until;
        if (writing.fails) throw new Error("disk full");
        const next = change(records.get(id));
        if (next) records.set(id, next);
        return next !== undefined;
      },
      remove: async (id: string) => void records.delete(id),
      removeIf: async (id: string, test: (now: Record<string, unknown>) => boolean) => {
        const now = records.get(id);
        return now !== undefined && test(now) && records.delete(id);
      },
    }),
  };
});
vi.mock("@/lib/keystore", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    sealVault: async (_e: Uint8Array, _pw: string, opts: object) => ({
      ...(wallet().vault as object),
      ...opts,
      ct: btoa("y".repeat(32)),
    }),
    openVault: async (_v: unknown, password: string) => {
      if (password !== PASSWORD) throw Object.assign(new Error(BAD), { key: BAD });
      return new Uint8Array(16).fill(7);
    },
    accountFromEntropy: async (entropy: Uint8Array, index: number, network: number) => {
      await deriving.until;
      opened.push([...entropy].join());
      return { index, network, external: [{ address: ADDRESS }], internal: [], wipe: () => void (deriving.wiped += 1) };
    },
    primaryAddress: (acct: { network: number }) => {
      if (deriving.proofFails) throw new Error("no address");
      return acct.network === 1 ? MAINNET : ADDRESS;
    },
    allAddresses: () => [ADDRESS],
    localPort: () => ({ kind: "local" }),
    changeAddressHexFor: () => new Promise<string>(() => {}),
  };
});
vi.mock("@/lib/cardano", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, fetchAddressBalance: async () => reading.balance() };
});

import { LocalWalletPanel } from "../LocalWalletPanel";

const DID = "did:prism:owner";
const SEED = new Uint8Array(16).fill(7).join();

function wallet(): Record<string, unknown> {
  const b64 = (n: number) => btoa("x".repeat(n));
  return {
    id: ID,
    label: "Test wallet",
    vault: {
      v: 1,
      kdf: { alg: "argon2id", t: 2, m: 19456, p: 1, salt: b64(16) },
      cipher: { alg: "AES-256-GCM", iv: b64(12) },
      ct: b64(32),
    },
    firstAddress: ADDRESS,
    network: 0,
    createdAt: "2026-12-28T00:00:00.000Z",
    accountIndex: 0,
    derivation: "cip1852",
  };
}

/** A host whose phone always approves, unless a test says otherwise. */
function host(over: Partial<PhoenixAccount> = {}) {
  const kept = new Map<string, { rev: string; record: string }>();
  const account: PhoenixAccount = {
    did: DID,
    requestUnlockKey: async ({ onRequest }) => {
      onRequest({ qr: "phoenix-unlock-request" });
      return new Uint8Array(32).fill(9);
    },
    backup: {
      save: async ({ id, rev, record }) => void kept.set(id, { rev, record }),
      list: async () => [...kept].map(([id, { rev }]) => ({ id, rev })),
      load: async (id) => kept.get(id)?.record ?? "",
    },
    ...over,
  };
  return { account, kept };
}

async function show(account?: PhoenixAccount) {
  const i = i18next.createInstance();
  await i.use(initReactI18next).init({
    lng: "en",
    defaultNS: "wallet",
    ns: ["wallet"],
    resources: { en: { wallet: en } },
    interpolation: { escapeValue: false },
  });
  const panel = (as?: PhoenixAccount) => (
    <I18nextProvider i18n={i}>
      <LocalWalletPanel phoenixAccount={as} />
    </I18nextProvider>
  );
  const drawn = render(panel(account));
  /** The same page, and so the same panel, with another DID signed in. */
  const signInAs = (did: string) => drawn.rerender(panel(host({ did }).account));
  return { ...drawn, signInAs };
}

const button = (name: string) => screen.findByRole("button", { name });
const typePassword = (text: string) =>
  fireEvent.change(document.querySelector('input[type="password"]') as HTMLInputElement, { target: { value: text } });

/** What the card itself reports; a toast from elsewhere is an alert too. */
const cardAlert = () => within(screen.getByTestId("phoenix-account")).queryByRole("alert");

/** Long enough for an answer already on its way to be drawn. */
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

async function openWithPassword() {
  fireEvent.click(await button(en.local_unlock_cta));
  await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
  typePassword(PASSWORD);
  fireEvent.click(await button(en.local_unlock_cta));
  await button(en.local_account_switch);
}

async function turnOn() {
  typePassword(PASSWORD);
  fireEvent.click(await button(en.did_unlock_enable));
  await button(en.did_unlock_disable);
}

beforeEach(() => {
  records.clear();
  records.set(ID, wallet());
  opened.length = 0;
  reading.balance = () => ({ lovelace: BigInt(0), assets: [] });
  Object.assign(writing, { until: Promise.resolve(), fails: false });
  Object.assign(deriving, { until: Promise.resolve(), proofFails: false, wiped: 0 });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("without a Phoenix account", () => {
  it("keeps the address of the network the wallet was moved to", async () => {
    records.set(ID, { ...wallet(), network: 1 });
    await show();
    await openWithPassword();
    await waitFor(() => expect(records.get(ID)?.firstAddress).toBe(MAINNET));
  });

  it("does not tell the owner how the page should have been built", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const said = vi.spyOn(toast, "toastApiError").mockImplementation(() => {});
    reading.balance = () => Promise.reject(new KoiosBaseMissingError(0));
    await show();
    await openWithPassword();
    await waitFor(() => expect(said).toHaveBeenCalled());
    expect((said.mock.calls[0]![0] as Error).message).toBe(en.chain_read_not_set_up);
  });

  it("draws nothing about it", async () => {
    await show();
    await openWithPassword();
    expect(screen.queryByTestId("phoenix-account")).toBeNull();
  });
});

describe("the copy in the account", () => {
  it("is marked only after reading back the same text", async () => {
    const { account, kept } = host();
    await show(account);
    await openWithPassword();
    fireEvent.click(await button(en.account_backup_cta));
    await screen.findByText(en.account_backup_current);
    expect(kept.size).toBe(1);
    expect(records.get(ID)?.backup).toMatchObject({ did: DID });
  });

  it("is not believed when what comes back differs", async () => {
    const { account } = host({
      backup: { save: async () => {}, list: async () => [], load: async () => "{}" },
    });
    await show(account);
    await openWithPassword();
    fireEvent.click(await button(en.account_backup_cta));
    await screen.findByText(en.account_backup_unconfirmed);
    expect(records.get(ID)?.backup).toBeUndefined();
    expect(screen.queryByText(en.account_backup_current)).toBeNull();
  });

  it("never carries the DID slot", async () => {
    const { account, kept } = host();
    await show(account);
    await openWithPassword();
    await turnOn();
    fireEvent.click(await button(en.account_backup_cta));
    await screen.findByText(en.account_backup_current);
    expect(kept.get(ID)?.record).not.toContain("didSlot");
  });

  it("comes back on a device that lacks it, and never replaces a wallet that is here", async () => {
    const { account } = host();
    const first = await show(account);
    await openWithPassword();
    fireEvent.click(await button(en.account_backup_cta));
    await screen.findByText(en.account_backup_current);
    first.unmount();

    records.set(ID, { ...wallet(), label: "Newer here" });
    const second = await show(account);
    fireEvent.click(await button(en.account_restore_cta));
    await screen.findByText(en.account_restore_none);
    expect(records.get(ID)?.label).toBe("Newer here");
    second.unmount();

    records.clear();
    await show(account);
    fireEvent.click(await button(en.account_restore_cta));
    await waitFor(() => expect(records.get(ID)?.label).toBe("Test wallet"));
    expect(opened).toHaveLength(1);
  });
});

describe("the copy, when the account misbehaves", () => {
  const copies = (kept: Record<string, string>) =>
    host({ backup: { save: async () => {}, list: async () => Object.keys(kept).map((id) => ({ id, rev: "1" })), load: async (id) => kept[id] } }).account;
  const copyOf = (id: string, over: object = {}) =>
    JSON.stringify({ kind: "phoenix-wallet-backup", v: 1, ...wallet(), id, label: id, ...over });
  const [A, B, C] = ["a", "b", "c"].map((x) => x.repeat(16));

  async function saved() {
    const { account, kept } = host();
    const first = await show(account);
    await openWithPassword();
    fireEvent.click(await button(en.account_backup_cta));
    await screen.findByText(en.account_backup_current);
    first.unmount();
    return { account, kept };
  }

  it("says the account lost it, and saves it again", async () => {
    const { account, kept } = await saved();
    kept.clear();
    await show(account);
    await openWithPassword();
    await screen.findByText(en.account_backup_missing);
    fireEvent.click(await button(en.account_backup_again));
    await screen.findByText(en.account_backup_current);
    expect(kept.size).toBe(1);
  });

  it("says another device replaced it, and saving again takes it back", async () => {
    const { account, kept } = await saved();
    kept.set(ID, { ...kept.get(ID)!, rev: "from-another-device" });
    await show(account);
    await openWithPassword();
    await screen.findByText(en.account_backup_replaced);
    fireEvent.click(await button(en.account_backup_again));
    await screen.findByText(en.account_backup_current);
    expect(records.get(ID)?.backup).toMatchObject({ rev: kept.get(ID)?.rev });
  });

  it("believes what it read back over a list that lags", async () => {
    const { account } = host();
    await show({ ...account, backup: { ...account.backup!, list: async () => [] } });
    await openWithPassword();
    fireEvent.click(await button(en.account_backup_cta));
    await screen.findByText(en.account_backup_current);
    await settled();
    await screen.findByText(en.account_backup_current);
  });

  it("can still turn the DID off while a save never ends, and stop waiting for it", async () => {
    const { account } = host();
    await show({ ...account, backup: { ...account.backup!, save: () => new Promise(() => {}) } });
    await openWithPassword();
    await turnOn();
    fireEvent.click(await button(en.account_backup_cta));
    fireEvent.click(await button(en.did_unlock_disable));
    await button(en.did_unlock_enable);
    fireEvent.click(await button(en.local_cancel));
    await waitFor(async () => expect(((await button(en.account_backup_cta)) as HTMLButtonElement).disabled).toBe(false));
    expect(cardAlert()).toBeNull();
    expect(records.get(ID)?.backup).toBeUndefined();
  });

  /** A fetch of one copy whose text arrives when the test says so. */
  function slowFetch() {
    let arrive = (_text: string) => {};
    const text = new Promise<string>((resolve) => (arrive = resolve));
    const load = vi.fn(() => text);
    const { account } = host({ backup: { save: async () => {}, list: async () => [{ id: A, rev: "1" }], load } });
    return { account, load, arrive: () => arrive(copyOf(A)) };
  }

  it("never replaces a wallet that arrived while its copy was loading", async () => {
    const { account, load, arrive } = slowFetch();
    await show(account);
    fireEvent.click(await button(en.account_restore_cta));
    await waitFor(() => expect(load).toHaveBeenCalled());
    records.set(A, { ...wallet(), id: A, label: "Newer here" });
    arrive();
    await screen.findByText(en.account_restore_none);
    expect(records.get(A)?.label).toBe("Newer here");
  });

  it("opens a wallet by password while the account does not answer, and can call the fetch off", async () => {
    const { account } = host();
    await show({ ...account, backup: { ...account.backup!, list: () => new Promise(() => {}) } });
    fireEvent.click(await button(en.account_restore_cta));
    await screen.findByText(en.account_restore_waiting);
    fireEvent.click(await button(en.local_cancel));
    await screen.findByText(en.account_restore_note);
    fireEvent.click(await button(en.account_restore_cta));
    await screen.findByText(en.account_restore_waiting);
    await openWithPassword();
  });

  it("stops fetching when another DID signs in", async () => {
    const { account, load, arrive } = slowFetch();
    const { signInAs } = await show(account);
    fireEvent.click(await button(en.account_restore_cta));
    await waitFor(() => expect(load).toHaveBeenCalled());
    signInAs("did:prism:somebody-else");
    arrive();
    await settled();
    expect([...records.keys()]).toEqual([ID]);
    await screen.findByText(en.account_restore_note);
  });

  it("stores nothing when another DID signs in while a copy is being written", async () => {
    const { account, load, arrive } = slowFetch();
    const { signInAs } = await show(account);
    fireEvent.click(await button(en.account_restore_cta));
    await waitFor(() => expect(load).toHaveBeenCalled());
    let write = () => {};
    writing.until = new Promise((resolve) => (write = resolve));
    arrive();
    await settled();
    signInAs("did:prism:somebody-else");
    write();
    await settled();
    writing.until = Promise.resolve();
    expect([...records.keys()]).toEqual([ID]);
  });

  it("does not show the last DID's result to the next one", async () => {
    const { account } = host();
    const load = async (id: string) => (id === A ? copyOf(A) : new Promise<string>(() => {}));
    const list = async () => [A, B].map((id) => ({ id, rev: "1" }));
    const { signInAs } = await show({ ...account, backup: { ...account.backup!, list, load } });
    fireEvent.click(await button(en.account_restore_cta));
    await waitFor(() => expect(records.has(A)).toBe(true));
    signInAs("did:prism:somebody-else");
    await settled();
    await screen.findByText(en.account_restore_note);
  });

  it("does not store a copy under another wallet's name", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await show(copies({ [A]: copyOf(ID, { label: "Swapped in" }) }));
    fireEvent.click(await button(en.account_restore_cta));
    await screen.findByText(en.account_restore_unread.replace("{{n}}", "1"));
    expect([...records.keys()]).toEqual([ID]);
    expect(records.get(ID)?.label).toBe("Test wallet");
  });

  it.each(["fails", "is called off"])("asks the account again when saving again %s", async (how) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { account, kept } = host();
    let ends: Promise<string> | null = null;
    const load = (id: string) => ends ?? account.backup!.load(id);
    await show({ ...account, backup: { ...account.backup!, load } });
    await openWithPassword();
    fireEvent.click(await button(en.account_backup_cta));
    await screen.findByText(en.account_backup_current);
    const before = kept.get(ID)?.rev;
    ends = how === "fails" ? Promise.resolve("{}") : new Promise(() => {});
    fireEvent.click(await button(en.account_backup_again));
    if (how === "fails") await screen.findByText(en.account_backup_unconfirmed);
    else {
      await waitFor(() => expect(kept.get(ID)?.rev).not.toBe(before));
      fireEvent.click(await button(en.local_cancel));
    }
    await screen.findByText(en.account_backup_replaced);
    expect(screen.queryByText(en.account_backup_current)).toBeNull();
  });

  it("refuses a list that is not one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { account } = host();
    await show({ ...account, backup: { ...account.backup!, list: async () => [ID] as never } });
    fireEvent.click(await button(en.account_restore_cta));
    await screen.findByText(en.phoenix_account_failed);
  });

  it.each([0, 2])("wipes the keys when the real address cannot be derived (account %i)", async (accountIndex) => {
    records.clear();
    await show(copies({ [A]: copyOf(A, { accountIndex }) }));
    fireEvent.click(await button(en.account_restore_cta));
    fireEvent.click(await button(en.local_unlock_cta));
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    deriving.proofFails = true;
    typePassword(PASSWORD);
    fireEvent.click(await button(en.local_unlock_cta));
    await waitFor(() => expect(opened).toHaveLength(accountIndex === 0 ? 1 : 2));
    await waitFor(() => expect(deriving.wiped).toBe(opened.length));
    expect(screen.queryByRole("button", { name: en.local_account_switch })).toBeNull();
  });

  it.each(["save", "load", "list"] as const)("does not take a key of the host's for one of its own (%s)", async (call) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { account } = host();
    await show({
      ...account,
      backup: { ...account.backup!, [call]: () => Promise.reject({ key: "did_unlock_late" }) },
    });
    if (call === "list") {
      fireEvent.click(await button(en.account_restore_cta));
    } else {
      await openWithPassword();
      fireEvent.click(await button(en.account_backup_cta));
    }
    await screen.findByText(en.phoenix_account_failed);
    expect(screen.queryByText(en.did_unlock_late)).toBeNull();
  });

  it("does not claim a copy it could not check", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { account } = await saved();
    const backup = { ...account.backup!, list: () => Promise.reject(new Error("offline")) };
    await show({ ...account, backup });
    await openWithPassword();
    await screen.findByText(en.account_backup_unchecked);
    expect(screen.queryByText(en.account_backup_current)).toBeNull();
  });

  it("fetches the others when one cannot be read, and counts both", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    records.clear();
    await show(copies({ [A]: copyOf(A), [B]: "{damaged", [C]: copyOf(C) }));
    fireEvent.click(await button(en.account_restore_cta));
    const n = (text: string, count: number) => text.replace("{{n}}", String(count));
    await screen.findByText(`${n(en.account_restore_done, 2)} ${n(en.account_restore_unread, 1)}`);
    expect([...records.keys()]).toEqual([A, C]);
  });

  it.each([0, 2])("never shows the address a copy claims (account %i)", async (accountIndex) => {
    records.clear();
    await show(copies({ [A]: copyOf(A, { firstAddress: "addr_test1swapped", accountIndex }) }));
    fireEvent.click(await button(en.account_restore_cta));
    await screen.findByText(en.account_address_unproven);
    expect(document.body.textContent).not.toContain("swapped");
    await openWithPassword();
    await waitFor(() => expect(records.get(A)?.firstAddress).toBe(ADDRESS));
    fireEvent.click(await button(en.local_lock_cta));
    await screen.findByText(ADDRESS);
    expect(screen.queryByText(en.account_address_unproven)).toBeNull();
    expect(screen.queryByRole("button", { name: en.account_copy_remove })).toBeNull();
  });

  it("removes a copy that never opened here, and only that", async () => {
    await show(copies({ [A]: copyOf(A), [B]: copyOf(B) }));
    fireEvent.click(await button(en.account_restore_cta));
    await waitFor(() => expect(records.size).toBe(3));
    const [first] = await screen.findAllByRole("button", { name: en.account_copy_remove });
    fireEvent.click(first as HTMLElement);
    fireEvent.click(await button(en.account_copy_keep));
    expect(records.size).toBe(3);

    fireEvent.click(screen.getAllByRole("button", { name: en.account_copy_remove })[0] as HTMLElement);
    fireEvent.click(await button(en.account_copy_remove_confirm));
    await waitFor(() => expect([...records.keys()]).toEqual([ID, B]));

    // Opened in another window after the list was drawn: it stays, and the
    // screen says that nothing went.
    const said = vi.spyOn(toast, "toastInfo").mockImplementation(() => {});
    fireEvent.click(await button(en.account_copy_remove));
    records.set(B, { ...records.get(B), addressUnproven: undefined });
    fireEvent.click(await button(en.account_copy_remove_confirm));
    await waitFor(() => expect(screen.queryByRole("button", { name: en.account_copy_remove_confirm })).toBeNull());
    expect([...records.keys()]).toEqual([ID, B]);
    await waitFor(() => expect(said).toHaveBeenCalledWith("account_copy_not_removed"));
    expect(said).toHaveBeenCalledTimes(1);
  });

  it("opens a copy whose record cannot be written, says so, and does not offer to remove it", async () => {
    records.clear();
    await show(copies({ [A]: copyOf(A) }));
    fireEvent.click(await button(en.account_restore_cta));
    await button(en.account_copy_remove);
    const said = vi.spyOn(toast, "toastApiError").mockImplementation(() => {});
    writing.fails = true;
    await openWithPassword();
    expect(said).toHaveBeenCalledTimes(1);
    expect(records.get(A)?.addressUnproven).toBe(true);
    fireEvent.click(await button(en.local_lock_cta));
    await button(en.local_unlock_cta);
    expect(screen.queryByRole("button", { name: en.account_copy_remove })).toBeNull();
  });

  it("says a wallet that just opened is no longer stored here", async () => {
    records.clear();
    await show(copies({ [A]: copyOf(A) }));
    fireEvent.click(await button(en.account_restore_cta));
    await button(en.account_copy_remove);
    const said = vi.spyOn(toast, "toastApiError").mockImplementation(() => {});
    let write = () => {};
    writing.until = new Promise((resolve) => (write = resolve));
    const open = openWithPassword();
    await waitFor(() => expect(opened).toHaveLength(1));
    await settled();
    records.delete(A);
    write();
    await open;
    expect((said.mock.calls[0]![0] as Error).message).toBe(en.local_wallet_open_unsaved);
  });

  /** An account whose copy of A is replaced `times` times while it is fetched. */
  function moving(times: number) {
    let rev = 0;
    const load = vi.fn(async () => {
      const text = copyOf(A, { label: `rev ${rev}` });
      if (rev < times) rev += 1;
      return text;
    });
    return { load, account: host({ backup: { save: async () => {}, list: async () => [{ id: A, rev: String(rev) }], load } }).account };
  }

  it("fetches a copy again when it was replaced while it was read, and marks the one it kept", async () => {
    records.clear();
    const { account, load } = moving(1);
    await show(account);
    fireEvent.click(await button(en.account_restore_cta));
    await waitFor(() => expect(records.get(A)).toMatchObject({ label: "rev 1", backup: { rev: "1" } }));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("counts a copy that never holds still as unread", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    records.clear();
    const { account, load } = moving(Infinity);
    await show(account);
    fireEvent.click(await button(en.account_restore_cta));
    await screen.findByText(new RegExp(en.account_restore_unread.replace("{{n}}", "1").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    expect(load).toHaveBeenCalledTimes(3);
    expect(records.size).toBe(0);
  });

  it("does not mark a copy for a DID that signed out while the mark was written", async () => {
    const { signInAs } = await show(host().account);
    await openWithPassword();
    let write = () => {};
    writing.until = new Promise((resolve) => (write = resolve));
    fireEvent.click(await button(en.account_backup_cta));
    await settled();
    signInAs("did:prism:somebody-else");
    write();
    await settled();
    expect(records.get(ID)?.backup).toBeUndefined();
  });
});

describe("opening with the DID", () => {
  it("opens with the phone's key and no password", async () => {
    const { account } = host();
    const first = await show(account);
    await openWithPassword();
    await turnOn();
    first.unmount();

    await show(account);
    fireEvent.click(await button(en.local_unlock_cta));
    fireEvent.click(await button(en.did_unlock_cta));
    await button(en.local_account_switch);
    expect(opened).toEqual([SEED, SEED]);
  });

  it("does not ask the phone before the password is proved", async () => {
    const ask = vi.fn(host().account.requestUnlockKey);
    await show(host({ requestUnlockKey: ask }).account);
    await openWithPassword();
    typePassword("not the password");
    fireEvent.click(await button(en.did_unlock_enable));
    await waitFor(() => expect(cardAlert()?.textContent).toBe(en[BAD as keyof typeof en]));
    expect(ask).not.toHaveBeenCalled();
    expect(records.get(ID)?.didSlot).toBeUndefined();
  });

  it("stays shut on another key", async () => {
    const first = await show(host().account);
    await openWithPassword();
    await turnOn();
    first.unmount();

    await show(host({ requestUnlockKey: async () => new Uint8Array(32).fill(8) }).account);
    fireEvent.click(await button(en.local_unlock_cta));
    fireEvent.click(await button(en.did_unlock_cta));
    // The button returns once the attempt is over.
    await waitFor(async () => expect(((await button(en.did_unlock_cta)) as HTMLButtonElement).disabled).toBe(false));
    expect(opened).toHaveLength(1);
    expect(screen.queryByRole("button", { name: en.local_account_switch })).toBeNull();
  });

  it("is not offered to another DID", async () => {
    const first = await show(host().account);
    await openWithPassword();
    await turnOn();
    first.unmount();

    await show(host({ did: "did:prism:somebody-else" }).account);
    fireEvent.click(await button(en.local_unlock_cta));
    expect(screen.queryByRole("button", { name: en.did_unlock_cta })).toBeNull();
  });

  it("ignores an approval that arrives after Cancel", async () => {
    const first = await show(host().account);
    await openWithPassword();
    await turnOn();
    first.unmount();

    let approve: (key: Uint8Array) => void = () => {};
    const late = new Promise<Uint8Array>((resolve) => (approve = resolve));
    await show(host({ requestUnlockKey: () => late }).account);
    fireEvent.click(await button(en.local_unlock_cta));
    fireEvent.click(await button(en.did_unlock_cta));
    const waiting = await screen.findByTestId("phone-approval");
    fireEvent.click(waiting.querySelector("button") as HTMLButtonElement);
    const key = new Uint8Array(32).fill(9);
    approve(key);
    await waitFor(() => expect(key.every((b) => b === 0)).toBe(true));
    expect(opened).toHaveLength(1);
  });

  it("does not open when Cancel lands while the key is being used", async () => {
    const first = await show(host().account);
    await openWithPassword();
    await turnOn();
    first.unmount();

    let go = () => {};
    deriving.until = new Promise((resolve) => (go = resolve));
    const key = new Uint8Array(32).fill(9);
    await show(host({ requestUnlockKey: async () => key }).account);
    fireEvent.click(await button(en.local_unlock_cta));
    fireEvent.click(await button(en.did_unlock_cta));
    const cancel = (await screen.findByTestId("phone-approval")).querySelector("button") as HTMLButtonElement;
    await new Promise((resolve) => setTimeout(resolve, 50));
    fireEvent.click(cancel);
    go();
    // Wiped at the end of the attempt: the derivation did run.
    await waitFor(() => expect(key.every((b) => b === 0)).toBe(true));
    await button(en.did_unlock_cta);
    expect(opened).toHaveLength(2);
    expect(screen.queryByRole("button", { name: en.local_account_switch })).toBeNull();
  });

  it("gives the password back on Cancel, even if the host never answers", async () => {
    const first = await show(host().account);
    await openWithPassword();
    await turnOn();
    first.unmount();

    await show(host({ requestUnlockKey: () => new Promise(() => {}) }).account);
    fireEvent.click(await button(en.local_unlock_cta));
    fireEvent.click(await button(en.did_unlock_cta));
    const waiting = await screen.findByTestId("phone-approval");
    fireEvent.click(waiting.querySelector("button") as HTMLButtonElement);
    await button(en.did_unlock_cta);
    typePassword(PASSWORD);
    fireEvent.click(await button(en.local_unlock_cta));
    await button(en.local_account_switch);
  });

  it("takes the password while the phone is asked, and ends the request", async () => {
    const first = await show(host().account);
    await openWithPassword();
    await turnOn();
    first.unmount();

    let asked: AbortSignal | undefined;
    await show(host({ requestUnlockKey: ({ signal }) => ((asked = signal), new Promise(() => {})) }).account);
    fireEvent.click(await button(en.local_unlock_cta));
    fireEvent.click(await button(en.did_unlock_cta));
    await screen.findByTestId("phone-approval");
    // Held open, so the end of the phone's request lands while the password's
    // own work is running: it must not hand the form back.
    let derive = () => {};
    deriving.until = new Promise((resolve) => (derive = resolve));
    typePassword(PASSWORD);
    fireEvent.click(await button(en.local_unlock_cta));
    await waitFor(() => expect(asked?.aborted).toBe(true));
    await settled();
    expect(screen.queryByTestId("phone-approval")).toBeNull();
    expect(((await button(en.local_unlocking)) as HTMLButtonElement).disabled).toBe(true);
    derive();
    await button(en.local_account_switch);
    expect(opened).toHaveLength(2);
  });

  it("drops the request when another DID signs in", async () => {
    let asked: AbortSignal | undefined;
    const waiting = host({ requestUnlockKey: ({ signal }) => ((asked = signal), new Promise(() => {})) });
    const { signInAs } = await show(waiting.account);
    await openWithPassword();
    typePassword(PASSWORD);
    fireEvent.click(await button(en.did_unlock_enable));
    await waitFor(() => expect(asked).toBeDefined());
    signInAs("did:prism:somebody-else");
    await waitFor(() => expect(asked?.aborted).toBe(true));
  });

  it("shows a slot another DID turned on, and turns it off", async () => {
    const first = await show(host({ did: "did:prism:somebody-else" }).account);
    await openWithPassword();
    await turnOn();
    first.unmount();

    await show(host().account);
    await openWithPassword();
    await screen.findByText(en.did_unlock_other);
    fireEvent.click(await button(en.did_unlock_disable));
    await button(en.did_unlock_enable);
    expect(records.get(ID)).not.toHaveProperty("didSlot");
  });

  it.each([
    ["too long to draw", "x".repeat(2954)],
    ["too long once encoded", "ệ".repeat(1000)],
    ["empty", ""],
    ["not text", undefined],
  ])("refuses a code that is %s, and wipes the key that follows", async (_name, qr) => {
    const key = new Uint8Array(32).fill(9);
    let approve = () => {};
    const late = new Promise<Uint8Array>((resolve) => (approve = () => resolve(key)));
    await show(host({ requestUnlockKey: ({ onRequest }) => (onRequest({ qr: qr as string }), late) }).account);
    await openWithPassword();
    typePassword(PASSWORD);
    fireEvent.click(await button(en.did_unlock_enable));
    await screen.findByText(en.did_unlock_bad_code);
    approve();
    await waitFor(() => expect(key.every((b) => b === 0)).toBe(true));
    expect(records.get(ID)?.didSlot).toBeUndefined();
  });

  it("draws the longest code a QR holds", async () => {
    await show(host({ requestUnlockKey: ({ onRequest }) => (onRequest({ qr: "x".repeat(2953) }), new Promise(() => {})) }).account);
    await openWithPassword();
    typePassword(PASSWORD);
    fireEvent.click(await button(en.did_unlock_enable));
    await waitFor(() => expect(screen.getByTestId("phone-approval").querySelector("svg")).not.toBeNull());
  });

  it.each([
    ["hidden", 5, true],
    ["hidden", 60, false],
    ["visible", 5, true],
    ["visible", 60, false],
  ] as const)("key that reaches a %s page %i minutes after the asking: still good is %s", async (at, minutes, good) => {
    let seen: DocumentVisibilityState = at;
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => seen);
    const back = pageOnScreen(new AbortController().signal, Date.now() - minutes * 60_000);
    seen = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await back).toBe(good);
  });

  it("does not use a key whose page thawed too late, with its timers frozen", async () => {
    let seen: DocumentVisibilityState = "hidden";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => seen);
    const asked = Date.now();
    const back = pageOnScreen(new AbortController().signal, asked);
    vi.spyOn(Date, "now").mockReturnValue(asked + 60 * 60_000);
    seen = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await back).toBe(false);
  });

  it("stays shut when the key itself arrives an hour late on a page already back", async () => {
    const first = await show(host().account);
    await openWithPassword();
    await turnOn();
    first.unmount();

    const said = vi.spyOn(toast, "toastApiError").mockImplementation(() => {});
    const key = new Uint8Array(32).fill(9);
    const requestUnlockKey = async () => {
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now + 60 * 60_000);
      return key;
    };
    await show(host({ requestUnlockKey }).account);
    fireEvent.click(await button(en.local_unlock_cta));
    fireEvent.click(await button(en.did_unlock_cta));
    await waitFor(() => expect(said).toHaveBeenCalled());
    expect((said.mock.calls[0]![0] as Error).message).toBe(en.did_unlock_late);
    expect(opened).toHaveLength(1);
    expect(key.every((b) => b === 0)).toBe(true);
  });

  it("is not turned on when the password changed while the phone was asked", async () => {
    const changed = btoa("z".repeat(32));
    const requestUnlockKey = async () => {
      const now = records.get(ID)!;
      records.set(ID, { ...now, vault: { ...(now.vault as object), ct: changed } });
      return new Uint8Array(32).fill(9);
    };
    await show(host({ requestUnlockKey }).account);
    await openWithPassword();
    typePassword(PASSWORD);
    fireEvent.click(await button(en.did_unlock_enable));
    await screen.findByText(en.phoenix_account_failed);
    expect(records.get(ID)).not.toHaveProperty("didSlot");
    expect(records.get(ID)).toHaveProperty("vault.ct", changed);
  });

  it("waits for the page to be back on screen before it opens", async () => {
    const first = await show(host().account);
    await openWithPassword();
    await turnOn();
    first.unmount();

    await show(host().account);
    fireEvent.click(await button(en.local_unlock_cta));
    let seen: DocumentVisibilityState = "hidden";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => seen);
    fireEvent.click(await button(en.did_unlock_cta));
    await settled();
    expect(opened).toHaveLength(1);
    seen = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await button(en.local_account_switch);
    expect(opened).toHaveLength(2);
  });

  it("does not wait for the page once called off", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    expect(await pageOnScreen(AbortSignal.abort(), Date.now())).toBe(false);
  });

  it("offers the same-phone link to open, not to turn on", async () => {
    const asking = ({ onRequest }: Parameters<PhoenixAccount["requestUnlockKey"]>[0]) => {
      onRequest({ qr: "x", appLink: "https://app.example/unlock" });
      return new Promise<Uint8Array>(() => {});
    };
    const first = await show(host().account);
    await openWithPassword();
    await turnOn();
    const slotted = records.get(ID);
    first.unmount();

    records.set(ID, wallet());
    const second = await show(host({ requestUnlockKey: asking }).account);
    await openWithPassword();
    typePassword(PASSWORD);
    fireEvent.click(await button(en.did_unlock_enable));
    await screen.findByText(en.did_unlock_other_device);
    expect(screen.queryByText(en.did_unlock_same_phone)).toBeNull();
    second.unmount();

    records.set(ID, slotted!);
    await show(host({ requestUnlockKey: asking }).account);
    fireEvent.click(await button(en.local_unlock_cta));
    fireEvent.click(await button(en.did_unlock_cta));
    await screen.findByText(en.did_unlock_same_phone);
    expect(screen.queryByText(en.did_unlock_other_device)).toBeNull();
  });

  it("tells the host to stop when its code cannot be drawn", async () => {
    let asked: AbortSignal | undefined;
    const requestUnlockKey: PhoenixAccount["requestUnlockKey"] = ({ signal, onRequest }) => {
      asked = signal;
      onRequest({ qr: "" });
      return new Promise(() => {});
    };
    const work = askPhone(host({ requestUnlockKey }).account, {
      keyRef: "k",
      signal: new AbortController().signal,
      onRequest: () => {},
    });
    await expect(work).rejects.toHaveProperty("key", "did_unlock_bad_code");
    expect(asked?.aborted).toBe(true);
  });

  it.each(["javascript:alert(1)", "http://app.example/unlock", "/unlock"])("refuses the app link %s", async (appLink) => {
    const requestUnlockKey: PhoenixAccount["requestUnlockKey"] = ({ onRequest }) => {
      onRequest({ qr: "x", appLink });
      return new Promise(() => {});
    };
    const onRequest = vi.fn();
    const work = askPhone(host({ requestUnlockKey }).account, {
      keyRef: "k",
      signal: new AbortController().signal,
      onRequest,
    });
    await expect(work).rejects.toHaveProperty("key", "did_unlock_bad_code");
    expect(onRequest).not.toHaveBeenCalled();
  });

  it("draws what it checked, whatever the host does to its object after", async () => {
    let reads = 0;
    const shown = {
      qr: "x",
      get appLink() {
        return reads++ === 0 ? "https://app.example/unlock" : "javascript:alert(1)";
      },
    };
    const onRequest = vi.fn();
    void askPhone(host({ requestUnlockKey: (ask) => (ask.onRequest(shown), new Promise(() => {})) }).account, {
      keyRef: "k",
      signal: new AbortController().signal,
      onRequest,
    });
    expect(onRequest.mock.calls[0]![0]).not.toBe(shown);
    expect(onRequest.mock.calls[0]![0].appLink).toBe("https://app.example/unlock");
  });

  it("shows nothing for a request that is over", async () => {
    let late = (_shown: { qr: string }) => {};
    const requestUnlockKey: PhoenixAccount["requestUnlockKey"] = async ({ onRequest }) => {
      late = onRequest;
      return new Uint8Array(32).fill(9);
    };
    const onRequest = vi.fn();
    await askPhone(host({ requestUnlockKey }).account, { keyRef: "k", signal: new AbortController().signal, onRequest });
    await settled();
    late({ qr: "x" });
    expect(onRequest).not.toHaveBeenCalled();
  });

  it.each([
    ["gave its key", async () => new Uint8Array(32).fill(9)],
    ["was declined", async () => Promise.reject(new Error("declined"))],
  ])("shows nothing from the moment a request %s", async (_how, answer) => {
    let late = (_shown: { qr: string }) => {};
    const onRequest = vi.fn();
    const asked = askPhone(
      host({
        requestUnlockKey: (ask) => {
          late = ask.onRequest;
          return answer();
        },
      }).account,
      { keyRef: "k", signal: new AbortController().signal, onRequest },
    );
    // The first thing that runs once the caller hears.
    const lateShow = () => late({ qr: "x" });
    await asked.then(lateShow, lateShow);
    expect(onRequest).not.toHaveBeenCalled();
  });

  it.each([
    ["an ArrayBuffer", (b: Uint8Array) => b.buffer],
    ["another view", (b: Uint8Array) => new DataView(b.buffer)],
  ])("wipes a key handed over as %s", async (_name, wrap) => {
    const bytes = new Uint8Array(32).fill(9);
    const asked = askPhone(host({ requestUnlockKey: async () => wrap(bytes) as never }).account, {
      keyRef: "k",
      signal: new AbortController().signal,
      onRequest: () => {},
    });
    await expect(asked).rejects.toMatchObject({ key: "did_key_invalid" });
    expect(bytes.every((b) => b === 0)).toBe(true);
  });

  it("leaves nothing listening on the caller's signal once a code was refused", async () => {
    const { signal } = new AbortController();
    const on = vi.spyOn(signal, "addEventListener");
    const off = vi.spyOn(signal, "removeEventListener");
    const requestUnlockKey: PhoenixAccount["requestUnlockKey"] = ({ onRequest }) => (onRequest({ qr: "" }), new Promise(() => {}));
    await expect(askPhone(host({ requestUnlockKey }).account, { keyRef: "k", signal, onRequest: () => {} })).rejects.toBeDefined();
    expect(on).toHaveBeenCalled();
    for (const [type, listener] of on.mock.calls) expect(off).toHaveBeenCalledWith(type, listener);
  });

  it("names a key of the wrong type", async () => {
    await show(host({ requestUnlockKey: async () => "09".repeat(32) as never }).account);
    await openWithPassword();
    typePassword(PASSWORD);
    fireEvent.click(await button(en.did_unlock_enable));
    await screen.findByText(en.did_key_invalid);
  });

  it("ends when the password changes, and the account copy turns stale", async () => {
    await show(host().account);
    await openWithPassword();
    await turnOn();
    fireEvent.click(await button(en.account_backup_cta));
    await screen.findByText(en.account_backup_current);
    const type = (label: string, text: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
    type(en.local_change_password_current, PASSWORD);
    type(en.local_change_password_new, "another long passphrase");
    type(en.local_change_password_again, "another long passphrase");
    fireEvent.click(await button(en.local_change_password_cta));
    await screen.findByText(en.account_backup_stale);
    expect(records.get(ID)).not.toHaveProperty("didSlot");
    await button(en.did_unlock_enable);
  });

  it("shows the host's sentence only when it was written for the owner", async () => {
    const declined = { key: "relay.declined", ownerMessage: "You declined on your phone." };
    const refusals: unknown[] = [new Error("ERR_RELAY_410"), { key: "did_unlock_late" }, declined];
    vi.spyOn(console, "error").mockImplementation(() => {});
    await show(host({ requestUnlockKey: () => Promise.reject(refusals.shift()) }).account);
    await openWithPassword();
    for (const said of [en.phoenix_account_failed, en.phoenix_account_failed, "You declined on your phone."]) {
      typePassword(PASSWORD);
      fireEvent.click(await button(en.did_unlock_enable));
      await screen.findByText(said);
    }
    expect(refusals).toHaveLength(0);
    expect(document.body.textContent).not.toContain("ERR_RELAY_410");
    expect(records.get(ID)?.didSlot).toBeUndefined();
  });

  it("can be turned off", async () => {
    await show(host().account);
    await openWithPassword();
    await turnOn();
    fireEvent.click(await button(en.did_unlock_disable));
    await button(en.did_unlock_enable);
    expect(records.get(ID)).not.toHaveProperty("didSlot");
  });
});
