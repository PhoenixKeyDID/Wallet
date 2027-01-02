// @vitest-environment happy-dom
/**
 * The three safety controls of a saved wallet, in the popup:
 *
 * - **Remove** asks for proof of a different kind than a ticked box: the
 *   wallet's own password (it must open that wallet's vault), then three words
 *   of its recovery phrase. Wrong password or wrong words remove nothing, and
 *   the seed decrypted for the comparison is wiped afterwards.
 * - **Change password** (Settings › Security) re-encrypts the open wallet; a
 *   wrong current password changes nothing, and afterwards the new password
 *   opens the wallet and the old one does not.
 * - **Forgot password?** on the unlock screen leads into the existing restore
 *   flow, and says what will happen there.
 *
 * The vault is a stand-in: `{ pw, entropyHex }`, opened only by its own `pw`
 * and refused with the real `VaultError("vault_bad_password")` otherwise. What
 * is under test is the screen's gating, not Argon2id or AES-GCM — those have
 * their own vectors in `keystore.test.ts`.
 * The overrides stay untyped so this file does not widen check:keystore-boundary.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18next from "i18next";
import type { ReactElement } from "react";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../../../../locales/en/wallet.json";

type FakeVault = { pw: string; entropyHex: string; ct?: string; label?: string; kdf?: object };
type FakeWallet = {
  id: string;
  label: string;
  vault: FakeVault;
  firstAddress: string;
  network: number;
  createdAt: string;
  accountIndex: number;
  derivation?: "cip1852";
};

const ctx = vi.hoisted(() => ({
  wallets: [] as FakeWallet[],
  /** Ids the store was asked to delete. */
  removed: [] as string[],
  /** Wallets the store was asked to write. */
  puts: [] as FakeWallet[],
  /** Every seed buffer handed out by `openVault`, to check it was wiped. */
  handedOut: [] as Uint8Array[],
  /** What each account was asked to be derived with. */
  derivations: [] as unknown[],
  /** When set, `openVault` waits for it: a vault that is still opening. */
  gate: null as null | Promise<void>,
  /** The real phrase encoder, kept from the real module (untyped on purpose). */
  phraseOf: null as null | ((e: Uint8Array) => string),
  ADDRESS: "addr_test1qsafetytestaddress000000000000000000000000000000000000000000",
}));

vi.mock("@/lib/keystore/storage", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    isExtensionContext: () => true,
    vaultStore: () => ({
      list: async () => ctx.wallets,
      get: async (id: string) => ctx.wallets.find((w) => w.id === id),
      put: async (w: FakeWallet) => {
        ctx.puts.push(w);
        ctx.wallets = ctx.wallets.map((x) => (x.id === w.id ? w : x));
      },
      edit: async (id: string, change: (now?: FakeWallet) => FakeWallet | undefined) => {
        const next = change(ctx.wallets.find((w) => w.id === id));
        if (!next) return false;
        ctx.puts.push(next);
        ctx.wallets = ctx.wallets.map((x) => (x.id === id ? next : x));
        return true;
      },
      remove: async (id: string) => {
        ctx.removed.push(id);
        ctx.wallets = ctx.wallets.filter((w) => w.id !== id);
      },
    }),
  };
});
vi.mock("@/lib/keystore", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  const VaultError = real.VaultError as new (key: string) => Error;
  ctx.phraseOf = real.entropyToMnemonicPhrase as (e: Uint8Array) => string;
  const open = async (v: FakeVault, pw: string) => {
    if (ctx.gate) await ctx.gate;
    if (pw !== v.pw) throw new VaultError("vault_bad_password");
    const out = Uint8Array.from(Buffer.from(v.entropyHex, "hex"));
    ctx.handedOut.push(out);
    return out;
  };
  return {
    ...real,
    openVault: open,
    // Sealed as the stand-in vault, so a restored wallet opens with the same `open`.
    sealVault: async (e: Uint8Array, pw: string, opts: { label?: string; kdf?: object } = {}) => {
      if (pw.length < 10) throw new VaultError("vault_password_too_short");
      return { pw, entropyHex: Buffer.from(e).toString("hex"), ...opts };
    },
    accountFromEntropy: async (_e: Uint8Array, index: number, network: number, _depth?: unknown, derivation?: unknown) => {
      ctx.derivations.push(derivation);
      return {
        index,
        network,
        external: [{ address: ctx.ADDRESS }],
        internal: [],
        wipe: () => {},
      };
    },
    primaryAddress: () => ctx.ADDRESS,
    allAddresses: () => [ctx.ADDRESS],
    localPort: () => ({ kind: "local" }),
    changeAddressHexFor: () => new Promise<string>(() => {}),
  };
});
vi.mock("@/lib/cardano", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    fetchAddressBalance: async () => ({ lovelace: BigInt(1_000_000), assets: [] }),
  };
});

// The restore flow is closed in the shipped wallet (LocalWalletPanel.restoreLock.test.tsx
// covers that). Opened here, so the flow stays tested until it opens again.
vi.mock("../phraseRestore", () => ({ PHRASE_RESTORE_OPEN: true }));

import { LocalWalletPanel } from "../LocalWalletPanel";

// Two wallets with different seeds and different passwords, so a check that
// read the wrong one cannot pass by coincidence. The seeds are counting bytes:
// every word of their phrases differs from its neighbours, unlike an all-zero
// seed whose phrase is "abandon" eleven times.
const DAILY_PW = "daily-password-1";
/** 3 passes over 64 MiB, as in RFC 9106's second choice, on one lane. */
const EXPORT_COST = { t: 3, m: 65536, p: 1 };
const SAVINGS_PW = "savings-password-2";
const DAILY_SEED = "000102030405060708090a0b0c0d0e0f";
const SAVINGS_SEED = "f0e1d2c3b4a5968778695a4b3c2d1e0f";

const wallet = (id: string, label: string, pw: string, entropyHex: string): FakeWallet => ({
  id,
  label,
  vault: { pw, entropyHex },
  firstAddress: ctx.ADDRESS,
  network: 0,
  createdAt: "2026-12-06T00:00:00.000Z",
  accountIndex: 0,
});

afterEach(() => {
  cleanup();
  ctx.wallets = [];
  ctx.removed = [];
  ctx.puts = [];
  ctx.handedOut = [];
  ctx.derivations = [];
  ctx.gate = null;
});

async function renderWithI18n(node: ReactElement) {
  const i = i18next.createInstance();
  await i.use(initReactI18next).init({
    lng: "en",
    defaultNS: "wallet",
    ns: ["wallet"],
    resources: { en: { wallet: en } },
    interpolation: { escapeValue: false },
  });
  return render(<I18nextProvider i18n={i}>{node}</I18nextProvider>);
}

async function unlockWith(password: string) {
  const pw = (await screen.findByLabelText(en.local_password)) as HTMLInputElement;
  fireEvent.change(pw, { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: en.local_unlock_cta }));
}

/** Popup with Daily (open) and Savings (closed), on Settings. */
async function openSettings(more: FakeWallet[] = []) {
  ctx.wallets = [
    wallet("w1", "Daily", DAILY_PW, DAILY_SEED),
    { ...wallet("w2", "Savings", SAVINGS_PW, SAVINGS_SEED), firstAddress: "addr_test1qsavings" },
    ...more,
  ];
  await renderWithI18n(<LocalWalletPanel layout="popup" />);
  await unlockWith(DAILY_PW);
  await screen.findByRole("button", { name: en.local_lock_cta });
  fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
  await screen.findByText(en.popup_settings_wallets);
  // Unlocking Daily opened a vault too; count only what removal opens.
  opensBeforeRemoval = ctx.handedOut.length;
}

let opensBeforeRemoval = 0;
/** Seed buffers handed out since Settings was reached. */
const removalOpens = () => ctx.handedOut.slice(opensBeforeRemoval);

const removeName = (name: string) => en.popup_wallet_remove_named.replace("{{name}}", name);
const removePwLabel = (name: string) => en.popup_wallet_remove_password.replace("{{name}}", name);
const wordLabel = /^Word (\d+)$/;

/** Removal of Savings, through the password step. */
async function passRemovalPassword(password = SAVINGS_PW) {
  fireEvent.click(screen.getByRole("button", { name: removeName("Savings") }));
  fireEvent.change(screen.getByLabelText(removePwLabel("Savings")), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: en.popup_wallet_remove_next }));
}

/** The word fields on screen, with the 1-based position each one asks for. */
function wordFields() {
  return screen.getAllByLabelText(wordLabel).map((input) => {
    const label = input.closest("label")?.textContent ?? "";
    return { input: input as HTMLInputElement, n: Number(wordLabel.exec(label.trim())?.[1]) };
  });
}

function typeWords(seedHex: string, wrong = false) {
  const words = ctx.phraseOf!(Uint8Array.from(Buffer.from(seedHex, "hex"))).split(" ");
  for (const [i, { input, n }] of wordFields().entries()) {
    // Wrong: the word one position over — a real BIP-39 word, from the right
    // phrase, in the wrong place. Only the first field is wrong.
    const word = wrong && i === 0 ? words[n % words.length]! : words[n - 1]!;
    fireEvent.change(input, { target: { value: word } });
  }
}

const confirmButton = () =>
  screen.queryByRole("button", { name: en.popup_wallet_remove_confirm }) as HTMLButtonElement | null;
const allWiped = () => ctx.handedOut.every((b) => b.every((x) => x === 0));

describe("popup: removing a saved wallet asks for its password, then three of its words", () => {
  it("offers Remove for a closed wallet only, never for the one that is open", async () => {
    await openSettings();
    expect(screen.getByRole("button", { name: removeName("Savings") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: removeName("Daily") })).toBeNull();
  });

  it("has no tick box, and no way on without a password", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: removeName("Savings") }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(confirmButton()).toBeNull();
    const next = screen.getByRole("button", { name: en.popup_wallet_remove_next }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    fireEvent.click(next);
    expect(screen.queryAllByLabelText(wordLabel)).toEqual([]);
    expect(removalOpens()).toEqual([]);
  });

  it("a wrong password is refused: no word fields, nothing removed", async () => {
    await openSettings();
    await passRemovalPassword("not-the-password");
    expect(await screen.findByText(en.vault_bad_password)).toBeTruthy();
    expect(screen.queryAllByLabelText(wordLabel)).toEqual([]);
    expect(confirmButton()).toBeNull();
    expect(ctx.removed).toEqual([]);
  });

  it("checks the password of the wallet being removed, not of the one that is open", async () => {
    await openSettings();
    await passRemovalPassword(DAILY_PW);
    expect(await screen.findByText(en.vault_bad_password)).toBeTruthy();
    expect(screen.queryAllByLabelText(wordLabel)).toEqual([]);
  });

  it("the right password asks for three words of the phrase; the seed it opened is already wiped", async () => {
    await openSettings();
    await passRemovalPassword();
    await waitFor(() => expect(wordFields().length).toBe(3));
    const positions = wordFields().map((f) => f.n);
    expect(new Set(positions).size).toBe(3);
    for (const n of positions) expect(n >= 1 && n <= 12).toBe(true);
    expect(removalOpens().length).toBe(1);
    expect(allWiped()).toBe(true);
    expect(confirmButton()!.disabled).toBe(true);
  });

  it("a wrong word removes nothing, says so, clears the fields — and the seed compared against is wiped", async () => {
    await openSettings();
    await passRemovalPassword();
    await waitFor(() => expect(wordFields().length).toBe(3));
    typeWords(SAVINGS_SEED, true);
    expect(confirmButton()!.disabled).toBe(false);
    fireEvent.click(confirmButton()!);
    expect(await screen.findByText(en.popup_wallet_remove_words_wrong)).toBeTruthy();
    expect(ctx.removed).toEqual([]);
    expect(ctx.wallets.map((w) => w.id)).toEqual(["w1", "w2"]);
    for (const { input } of wordFields()) expect(input.value).toBe("");
    // Opened twice: once to check the password, once to compare the words.
    expect(removalOpens().length).toBe(2);
    expect(allWiped()).toBe(true);
  });

  it("the open wallet's words do not remove the closed one", async () => {
    await openSettings();
    await passRemovalPassword();
    await waitFor(() => expect(wordFields().length).toBe(3));
    typeWords(DAILY_SEED);
    fireEvent.click(confirmButton()!);
    expect(await screen.findByText(en.popup_wallet_remove_words_wrong)).toBeTruthy();
    expect(ctx.removed).toEqual([]);
  });

  it("password and words right: that wallet is deleted and leaves the list; the open one stays", async () => {
    await openSettings();
    await passRemovalPassword();
    await waitFor(() => expect(wordFields().length).toBe(3));
    typeWords(SAVINGS_SEED);
    fireEvent.click(confirmButton()!);
    await waitFor(() => expect(ctx.removed).toEqual(["w2"]));
    await waitFor(() => expect(screen.queryByText("Savings")).toBeNull());
    expect(screen.getByRole("button", { name: en.local_lock_cta })).toBeTruthy();
    expect(allWiped()).toBe(true);
  });

  it("Cancel backs out and forgets the password typed", async () => {
    await openSettings();
    await passRemovalPassword();
    await waitFor(() => expect(wordFields().length).toBe(3));
    fireEvent.click(screen.getByRole("button", { name: en.cancel }));
    expect(screen.queryAllByLabelText(wordLabel)).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: removeName("Savings") }));
    expect((screen.getByLabelText(removePwLabel("Savings")) as HTMLInputElement).value).toBe("");
    expect(screen.queryAllByLabelText(wordLabel)).toEqual([]);
    expect(ctx.removed).toEqual([]);
  });

  it("a lock ends a half-made removal: after unlocking, the row asks nothing", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: removeName("Savings") }));
    fireEvent.change(screen.getByLabelText(removePwLabel("Savings")), { target: { value: SAVINGS_PW } });
    fireEvent.click(screen.getByRole("button", { name: en.local_lock_cta }));
    await unlockWith(DAILY_PW);
    await screen.findByRole("button", { name: en.local_lock_cta });
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    await screen.findByText(en.popup_settings_wallets);
    expect(screen.queryByLabelText(removePwLabel("Savings"))).toBeNull();
    expect(screen.getByRole("button", { name: removeName("Savings") })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: removeName("Savings") }));
    expect((screen.getByLabelText(removePwLabel("Savings")) as HTMLInputElement).value).toBe("");
    expect(ctx.removed).toEqual([]);
  });
});

describe("popup: changing the password in Settings › Security", () => {
  const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
  const changeButton = () =>
    screen.getByRole("button", { name: en.local_change_password_cta }) as HTMLButtonElement;
  const NEW_PW = "brand-new-password-3";

  function fill(current: string, next: string, again: string) {
    fireEvent.change(field(en.local_change_password_current), { target: { value: current } });
    fireEvent.change(field(en.local_change_password_new), { target: { value: next } });
    fireEvent.change(field(en.local_change_password_again), { target: { value: again } });
  }

  it("uses the same length and mismatch hints as the password step, and stays disabled on either", async () => {
    await openSettings();
    expect(changeButton().disabled).toBe(true);
    fill(DAILY_PW, "short", "short");
    expect(screen.getByText(en.vault_password_too_short)).toBeTruthy();
    expect(changeButton().disabled).toBe(true);
    fill(DAILY_PW, NEW_PW, `${NEW_PW}x`);
    expect(screen.getByText(en.local_password_mismatch)).toBeTruthy();
    expect(changeButton().disabled).toBe(true);
    fill(DAILY_PW, NEW_PW, NEW_PW);
    expect(screen.queryByText(en.local_password_mismatch)).toBeNull();
    expect(changeButton().disabled).toBe(false);
  });

  it("a wrong current password is refused and the vault is not touched", async () => {
    await openSettings();
    const before = ctx.wallets.find((w) => w.id === "w1")!.vault;
    fill("not-the-password", NEW_PW, NEW_PW);
    fireEvent.click(changeButton());
    expect(await screen.findByText(en.vault_bad_password)).toBeTruthy();
    expect(screen.queryByText(en.local_change_password_done)).toBeNull();
    expect(ctx.puts).toEqual([]);
    expect(ctx.wallets.find((w) => w.id === "w1")!.vault).toBe(before);
  });

  it("after a change the new password opens the wallet and the old one does not", async () => {
    await openSettings();
    fill(DAILY_PW, NEW_PW, NEW_PW);
    fireEvent.click(changeButton());
    expect(await screen.findByText(en.local_change_password_done)).toBeTruthy();
    expect(ctx.puts.map((w) => w.id)).toEqual(["w1"]);
    // The fields are emptied: no password stays on screen after it was used.
    expect(field(en.local_change_password_current).value).toBe("");
    expect(field(en.local_change_password_new).value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: en.local_lock_cta }));
    await unlockWith(DAILY_PW);
    await waitFor(() => expect(screen.getByRole("button", { name: en.local_unlock_cta })).toBeTruthy());
    // Let the refused unlock settle: still locked.
    await waitFor(() =>
      expect((screen.getByRole("button", { name: en.local_unlock_cta }) as HTMLButtonElement).textContent).toBe(
        en.local_unlock_cta,
      ),
    );
    expect(screen.queryByRole("button", { name: en.local_lock_cta })).toBeNull();

    await unlockWith(NEW_PW);
    expect(await screen.findByRole("button", { name: en.local_lock_cta })).toBeTruthy();
  });

  const said = (text: string, n: number) => text.replace("{{n}}", String(n));

  it("moves every other entry of the same seed that the old password opens, each with its own name", async () => {
    const twin = { ...wallet("w1b", "Daily copy", DAILY_PW, DAILY_SEED), network: 2, accountIndex: 3, didSlot: {} };
    twin.vault.label = "Daily copy";
    // Another seed under the same password is another wallet: not this form's business.
    const other = { ...wallet("w3", "Work", DAILY_PW, SAVINGS_SEED), firstAddress: "addr_test1qwork" };
    await openSettings([twin, other]);
    fill(DAILY_PW, NEW_PW, NEW_PW);
    fireEvent.click(changeButton());
    await screen.findByText(said(en.local_change_password_others, 1));
    expect(screen.queryByText(said(en.local_change_password_left, 1))).toBeNull();
    expect(ctx.puts.map((w) => w.id)).toEqual(["w1", "w1b"]);
    expect(ctx.puts[1]).toMatchObject({ accountIndex: 3, network: 2, vault: { pw: NEW_PW, label: "Daily copy" } });
    expect(ctx.puts[1]).not.toHaveProperty("didSlot");
    expect(allWiped()).toBe(true);
  });

  it("says so when the same wallet stays behind under another password", async () => {
    await openSettings([wallet("w1b", "Daily copy", "older-password-9", DAILY_SEED)]);
    fill(DAILY_PW, NEW_PW, NEW_PW);
    fireEvent.click(changeButton());
    await screen.findByText(said(en.local_change_password_left, 1));
    expect(screen.queryByText(said(en.local_change_password_others, 1))).toBeNull();
    expect(ctx.puts.map((w) => w.id)).toEqual(["w1"]);
  });

  it.each([
    ["changed in another window", en.local_change_password_elsewhere, (w: FakeWallet) => [{ ...w, vault: { ...w.vault, ct: "new" } }]],
    ["removed in another window", en.local_wallet_missing, () => []],
  ])("changes nothing when the wallet was %s meanwhile", async (_name, sentence, elsewhere) => {
    await openSettings([wallet("w1b", "Daily copy", DAILY_PW, DAILY_SEED)]);
    let release!: () => void;
    ctx.gate = new Promise<void>((r) => (release = r));
    fill(DAILY_PW, NEW_PW, NEW_PW);
    fireEvent.click(changeButton());
    await new Promise((r) => setTimeout(r, 0));
    ctx.wallets = ctx.wallets.flatMap((w) => (w.id === "w1" ? elsewhere(w) : [w]));
    release();
    await screen.findByText(sentence);
    expect(ctx.puts).toEqual([]);
    expect(allWiped()).toBe(true);
  });

  it("a lock empties the form", async () => {
    await openSettings();
    fill(DAILY_PW, NEW_PW, NEW_PW);
    fireEvent.click(screen.getByRole("button", { name: en.local_lock_cta }));
    await unlockWith(DAILY_PW);
    await screen.findByRole("button", { name: en.local_lock_cta });
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    await screen.findByText(en.popup_settings_wallets);
    expect(field(en.local_change_password_current).value).toBe("");
    expect(field(en.local_change_password_new).value).toBe("");
    expect(field(en.local_change_password_again).value).toBe("");
  });
});

describe("popup: exporting the vault file", () => {
  const field = () => screen.getByLabelText(en.local_export_password) as HTMLInputElement;
  const exportButton = () => screen.getByRole("button", { name: en.local_export_vault }) as HTMLButtonElement;
  const type = (value: string) => fireEvent.change(field(), { target: { value } });

  /** The files the page handed to the browser. */
  function files() {
    const out: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => (out.push(b as Blob), "blob:x"));
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    return out;
  }
  afterEach(() => void vi.restoreAllMocks());

  it("asks for the password, and hands out nothing on a wrong one", async () => {
    const out = files();
    await openSettings();
    expect(exportButton().disabled).toBe(true);
    type("not-the-password");
    fireEvent.click(exportButton());
    await screen.findByText(en.vault_bad_password);
    expect(out).toEqual([]);
  });

  it("writes a file sealed again at the export cost, and keeps the saved vault as it was", async () => {
    const out = files();
    await openSettings();
    type(DAILY_PW);
    fireEvent.click(exportButton());
    expect(screen.getByRole("button", { name: en.local_exporting })).toBeTruthy();
    await waitFor(() => expect(out).toHaveLength(1));
    expect(JSON.parse(await out[0]!.text())).toMatchObject({ pw: DAILY_PW, entropyHex: DAILY_SEED, kdf: EXPORT_COST });
    expect(ctx.puts).toEqual([]);
    expect(allWiped()).toBe(true);
    await waitFor(() => expect(field().value).toBe(""));
    await waitFor(() => expect(exportButton()).toBeTruthy());
  });

  it("hands out nothing once the wallet was locked, and forgets what was typed", async () => {
    const out = files();
    await openSettings();
    let release!: () => void;
    ctx.gate = new Promise<void>((r) => (release = r));
    type(DAILY_PW);
    fireEvent.click(exportButton());
    fireEvent.click(screen.getByRole("button", { name: en.local_lock_cta }));
    release();
    ctx.gate = null;
    await waitFor(() => expect(ctx.handedOut.length).toBeGreaterThan(opensBeforeRemoval));
    await new Promise((r) => setTimeout(r, 20));
    expect(out).toEqual([]);
    await unlockWith(DAILY_PW);
    await screen.findByRole("button", { name: en.local_lock_cta });
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    await screen.findByText(en.popup_settings_wallets);
    expect(field().value).toBe("");
  });
});

describe("unlock screen: forgot password", () => {
  it("popup: the link leads into restore, says what will happen, and drops the typed password", async () => {
    ctx.wallets = [wallet("w1", "Daily", DAILY_PW, DAILY_SEED)];
    await renderWithI18n(<LocalWalletPanel layout="popup" />);
    fireEvent.change(await screen.findByLabelText(en.local_password), { target: { value: "half-remembered" } });
    fireEvent.click(screen.getByRole("button", { name: en.local_forgot_password }));
    expect(await screen.findByText(en.local_restore_title)).toBeTruthy();
    expect(screen.getByText(en.local_forgot_password_note)).toBeTruthy();
    expect(screen.getByPlaceholderText(en.local_restore_placeholder)).toBeTruthy();
    // Cancel goes back to the unlock screen with nothing typed.
    fireEvent.click(screen.getByRole("button", { name: en.local_cancel }));
    expect(((await screen.findByLabelText(en.local_password)) as HTMLInputElement).value).toBe("");
    // A restore started the ordinary way does not carry the forgot note.
    fireEvent.click(screen.getByRole("button", { name: en.local_restore_cta }));
    expect(await screen.findByText(en.local_restore_title)).toBeTruthy();
    expect(screen.queryByText(en.local_forgot_password_note)).toBeNull();
  });

  it("page: the unlock card has the same link into restore", async () => {
    ctx.wallets = [wallet("w1", "Daily", DAILY_PW, DAILY_SEED)];
    await renderWithI18n(<LocalWalletPanel />);
    fireEvent.click(await screen.findByRole("button", { name: en.local_unlock_cta }));
    fireEvent.click(await screen.findByRole("button", { name: en.local_forgot_password }));
    expect(await screen.findByText(en.local_restore_title)).toBeTruthy();
    expect(screen.getByText(en.local_forgot_password_note)).toBeTruthy();
  });
});

describe("popup: the removal form holds still while the password is being checked", () => {
  it("Cancel, and Switch and Remove on the other rows, are disabled until step one returns", async () => {
    ctx.wallets = [
      wallet("w1", "Daily", DAILY_PW, DAILY_SEED),
      wallet("w2", "Savings", SAVINGS_PW, SAVINGS_SEED),
      wallet("w3", "Spare", DAILY_PW, SAVINGS_SEED),
    ];
    await renderWithI18n(<LocalWalletPanel layout="popup" />);
    await unlockWith(DAILY_PW);
    await screen.findByRole("button", { name: en.local_lock_cta });
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    await screen.findByText(en.popup_settings_wallets);

    let release!: () => void;
    ctx.gate = new Promise<void>((r) => {
      release = r;
    });
    await passRemovalPassword();
    const cancel = screen.getByRole("button", { name: en.cancel }) as HTMLButtonElement;
    await waitFor(() => expect(cancel.disabled).toBe(true));
    const spareRow = screen.getByText("Spare").closest("li") as HTMLElement;
    const spareRemove = within(spareRow).getByRole("button", { name: removeName("Spare") }) as HTMLButtonElement;
    const spareSwitch = within(spareRow).getByRole("button", { name: en.popup_wallet_switch }) as HTMLButtonElement;
    expect(spareRemove.disabled).toBe(true);
    expect(spareSwitch.disabled).toBe(true);

    // Clicked anyway, while Savings' vault is still opening.
    fireEvent.click(spareRemove);
    fireEvent.click(cancel);
    release();

    // The words are asked on the row whose password was checked, and only there.
    await waitFor(() => expect(wordFields().length).toBe(3));
    expect(screen.getByText(en.popup_wallet_remove_warning.replace("{{name}}", "Savings"))).toBeTruthy();
    expect(screen.queryByText(en.popup_wallet_remove_warning.replace("{{name}}", "Spare"))).toBeNull();
  });
});

describe("forgot password: restoring the phrase of a saved wallet", () => {
  const RESTORED_PW = "restored-password-3";

  it("moves that entry to the new password — no second entry, same id, name and date", async () => {
    ctx.wallets = [wallet("w1", "Daily", DAILY_PW, DAILY_SEED)];
    await renderWithI18n(<LocalWalletPanel layout="popup" />);
    fireEvent.click(await screen.findByRole("button", { name: en.local_forgot_password }));
    const phrase = ctx.phraseOf!(Uint8Array.from(Buffer.from(DAILY_SEED, "hex")));
    fireEvent.change(await screen.findByPlaceholderText(en.local_restore_placeholder), { target: { value: phrase } });
    fireEvent.click(screen.getByRole("button", { name: en.local_words_next }));
    fireEvent.change(await screen.findByLabelText(en.local_password), { target: { value: RESTORED_PW } });
    fireEvent.change(screen.getByLabelText(en.local_password_again), { target: { value: RESTORED_PW } });
    fireEvent.click(screen.getByRole("button", { name: en.local_save_cta }));
    await screen.findByRole("button", { name: en.local_lock_cta });

    expect(ctx.puts.map((w) => w.id)).toEqual(["w1"]);
    expect(ctx.wallets).toHaveLength(1);
    expect(ctx.wallets[0]).toMatchObject({
      id: "w1",
      label: "Daily",
      createdAt: "2026-12-06T00:00:00.000Z",
      vault: { pw: RESTORED_PW, entropyHex: DAILY_SEED },
    });
    // Saved before the derivation was corrected: it stays marked that way, and
    // opens that way, or its other accounts would reopen at other addresses.
    expect(ctx.wallets[0]!.derivation).toBeUndefined();
    expect(ctx.derivations.at(-1)).toBe("library");
    expect(ctx.handedOut.every((b) => b.every((x) => x === 0))).toBe(true);

    // The forgotten password no longer opens it; the new one does.
    fireEvent.click(screen.getByRole("button", { name: en.local_lock_cta }));
    await unlockWith(DAILY_PW);
    await waitFor(() =>
      expect((screen.getByRole("button", { name: en.local_unlock_cta }) as HTMLButtonElement).textContent).toBe(
        en.local_unlock_cta,
      ),
    );
    expect(screen.queryByRole("button", { name: en.local_lock_cta })).toBeNull();
    await unlockWith(RESTORED_PW);
    expect(await screen.findByRole("button", { name: en.local_lock_cta })).toBeTruthy();
  });

  it("ends DID opening, which the person may not remember turning on", async () => {
    ctx.wallets = [{ ...wallet("w1", "Daily", DAILY_PW, DAILY_SEED), didSlot: { did: "did:prism:owner" } } as FakeWallet];
    await renderWithI18n(<LocalWalletPanel layout="popup" />);
    fireEvent.click(await screen.findByRole("button", { name: en.local_forgot_password }));
    const phrase = ctx.phraseOf!(Uint8Array.from(Buffer.from(DAILY_SEED, "hex")));
    fireEvent.change(await screen.findByPlaceholderText(en.local_restore_placeholder), { target: { value: phrase } });
    fireEvent.click(screen.getByRole("button", { name: en.local_words_next }));
    fireEvent.change(await screen.findByLabelText(en.local_password), { target: { value: RESTORED_PW } });
    fireEvent.change(screen.getByLabelText(en.local_password_again), { target: { value: RESTORED_PW } });
    fireEvent.click(screen.getByRole("button", { name: en.local_save_cta }));
    await screen.findByRole("button", { name: en.local_lock_cta });
    expect(ctx.wallets[0]!.vault.pw).toBe(RESTORED_PW);
    expect(ctx.wallets[0]).not.toHaveProperty("didSlot");
  });

  it("a name typed during the restore renames the entry it replaces", async () => {
    ctx.wallets = [wallet("w1", "Daily", DAILY_PW, DAILY_SEED)];
    await renderWithI18n(<LocalWalletPanel layout="popup" />);
    fireEvent.click(await screen.findByRole("button", { name: en.local_forgot_password }));
    const phrase = ctx.phraseOf!(Uint8Array.from(Buffer.from(DAILY_SEED, "hex")));
    fireEvent.change(await screen.findByPlaceholderText(en.local_restore_placeholder), { target: { value: phrase } });
    fireEvent.click(screen.getByRole("button", { name: en.local_words_next }));
    fireEvent.change(await screen.findByLabelText(en.local_wallet_label), { target: { value: "Daily (recovered)" } });
    fireEvent.change(screen.getByLabelText(en.local_password), { target: { value: RESTORED_PW } });
    fireEvent.change(screen.getByLabelText(en.local_password_again), { target: { value: RESTORED_PW } });
    fireEvent.click(screen.getByRole("button", { name: en.local_save_cta }));
    await screen.findByRole("button", { name: en.local_lock_cta });
    expect(ctx.wallets).toHaveLength(1);
    expect(ctx.wallets[0]).toMatchObject({ id: "w1", label: "Daily (recovered)" });
  });
});

describe("restore over saved entries: every copy, each with its own name, and said out loud", () => {
  const RESTORED_PW = "restored-password-4";
  let toasts: Array<[string, string]> = [];
  const g = globalThis as { __phoenixToast?: (kind: string, message: string) => void };

  afterEach(() => {
    delete g.__phoenixToast;
    toasts = [];
  });

  async function restoreDaily(name?: string) {
    g.__phoenixToast = (kind, message) => {
      toasts.push([kind, message]);
    };
    await renderWithI18n(<LocalWalletPanel layout="popup" />);
    fireEvent.click(await screen.findByRole("button", { name: en.local_forgot_password }));
    const phrase = ctx.phraseOf!(Uint8Array.from(Buffer.from(DAILY_SEED, "hex")));
    fireEvent.change(await screen.findByPlaceholderText(en.local_restore_placeholder), { target: { value: phrase } });
    fireEvent.click(screen.getByRole("button", { name: en.local_words_next }));
    if (name) fireEvent.change(await screen.findByLabelText(en.local_wallet_label), { target: { value: name } });
    fireEvent.change(await screen.findByLabelText(en.local_password), { target: { value: RESTORED_PW } });
    fireEvent.change(screen.getByLabelText(en.local_password_again), { target: { value: RESTORED_PW } });
    fireEvent.click(screen.getByRole("button", { name: en.local_save_cta }));
    await screen.findByRole("button", { name: en.local_lock_cta });
  }

  it("a phrase saved twice: both entries move to the new password, none is left on the forgotten one", async () => {
    // Two entries for one phrase — what an earlier version left behind when
    // the same phrase was restored twice.
    const copy = { ...wallet("w1b", "Daily copy", "older-password-9", DAILY_SEED), accountIndex: 2 };
    ctx.wallets = [wallet("w1", "Daily", DAILY_PW, DAILY_SEED), copy];
    await restoreDaily();

    expect(ctx.puts.map((w) => w.id).sort()).toEqual(["w1", "w1b"]);
    expect(ctx.wallets).toHaveLength(2);
    for (const w of ctx.wallets) expect(w.vault.pw).toBe(RESTORED_PW);
    // The entry being opened starts at account 0; the other keeps its own.
    expect(ctx.wallets.find((w) => w.id === "w1")!.accountIndex).toBe(0);
    expect(ctx.wallets.find((w) => w.id === "w1b")!.accountIndex).toBe(2);
  });

  it("with no name typed, each replaced vault carries its own entry's name", async () => {
    ctx.wallets = [
      wallet("w1", "Daily", DAILY_PW, DAILY_SEED),
      wallet("w1b", "Daily copy", "older-password-9", DAILY_SEED),
    ];
    await restoreDaily();
    const byId = (id: string) => ctx.wallets.find((w) => w.id === id)! as FakeWallet & { vault: { label?: string } };
    expect(byId("w1")).toMatchObject({ label: "Daily", vault: { label: "Daily" } });
    expect(byId("w1b")).toMatchObject({ label: "Daily copy", vault: { label: "Daily copy" } });
  });

  it("an entry saved since the correction keeps saying so", async () => {
    ctx.wallets = [{ ...wallet("w1", "Daily", DAILY_PW, DAILY_SEED), derivation: "cip1852" }];
    await restoreDaily();
    expect(ctx.wallets[0]).toMatchObject({ derivation: "cip1852", vault: { pw: RESTORED_PW } });
    expect(ctx.derivations).not.toContain("library");
  });

  it("a typed name goes into the vault as well as the list", async () => {
    ctx.wallets = [wallet("w1", "Daily", DAILY_PW, DAILY_SEED)];
    await restoreDaily("Daily (recovered)");
    expect(ctx.wallets[0]).toMatchObject({ label: "Daily (recovered)", vault: { label: "Daily (recovered)" } });
  });

  it("an entry whose address is only claimed by a copy keeps its vault", async () => {
    ctx.wallets = [{ ...wallet("w9", "Fetched", SAVINGS_PW, DAILY_SEED), addressUnproven: true } as FakeWallet];
    await restoreDaily();
    expect(ctx.wallets.find((w) => w.id === "w9")!.vault.pw).toBe(SAVINGS_PW);
    expect(ctx.puts.map((w) => w.id)).not.toContain("w9");
  });

  it("replacing an entry is announced; restoring a new phrase is not", async () => {
    ctx.wallets = [wallet("w1", "Daily", DAILY_PW, DAILY_SEED)];
    await restoreDaily();
    expect(toasts).toContainEqual(["info", "local_restore_replaced"]);
    expect(en.local_restore_replaced).toBeTruthy();

    cleanup();
    toasts = [];
    ctx.puts = [];
    // The only saved wallet has another first address: not the same entry,
    // so the restore writes a new one and leaves this one alone.
    ctx.wallets = [{ ...wallet("w9", "Other", DAILY_PW, SAVINGS_SEED), firstAddress: "addr_test1other" }];
    await restoreDaily();
    expect(ctx.puts).toHaveLength(1);
    expect(ctx.puts[0]!.id).not.toBe("w9");
    expect(ctx.puts[0]).toMatchObject({ derivation: "cip1852" });
    expect(ctx.wallets[0]!.vault.pw).toBe(DAILY_PW);
    expect(toasts.filter(([, m]) => m === "local_restore_replaced")).toEqual([]);
  });
});

describe("popup: a lock while the new password is being sealed", () => {
  const NEW_PW = "brand-new-password-5";

  it("the late result does not bring back the form's outcome after the next unlock", async () => {
    await openSettings();
    const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
    fireEvent.change(field(en.local_change_password_current), { target: { value: DAILY_PW } });
    fireEvent.change(field(en.local_change_password_new), { target: { value: NEW_PW } });
    fireEvent.change(field(en.local_change_password_again), { target: { value: NEW_PW } });

    let release!: () => void;
    ctx.gate = new Promise<void>((r) => (release = r));
    fireEvent.click(screen.getByRole("button", { name: en.local_change_password_cta }));
    fireEvent.click(screen.getByRole("button", { name: en.local_lock_cta }));
    ctx.gate = null;
    release();
    // The write itself still lands: the password did change.
    await waitFor(() => expect(ctx.puts.map((w) => w.id)).toEqual(["w1"]));

    await unlockWith(NEW_PW);
    await screen.findByRole("button", { name: en.local_lock_cta });
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    await screen.findByText(en.popup_settings_wallets);
    expect(screen.queryByText(en.local_change_password_done)).toBeNull();
  });

  it("a late refusal does not bring back the form's error after the next unlock", async () => {
    await openSettings();
    const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
    fireEvent.change(field(en.local_change_password_current), { target: { value: "not-the-password" } });
    fireEvent.change(field(en.local_change_password_new), { target: { value: NEW_PW } });
    fireEvent.change(field(en.local_change_password_again), { target: { value: NEW_PW } });

    let release!: () => void;
    ctx.gate = new Promise<void>((r) => (release = r));
    fireEvent.click(screen.getByRole("button", { name: en.local_change_password_cta }));
    fireEvent.click(screen.getByRole("button", { name: en.local_lock_cta }));
    ctx.gate = null;
    release();
    // The unlock button reads "Unlock" again only once the refusal has landed.
    await screen.findByRole("button", { name: en.local_unlock_cta });

    await unlockWith(DAILY_PW);
    await screen.findByRole("button", { name: en.local_lock_cta });
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    await screen.findByText(en.popup_settings_wallets);
    // The form's own line is a <p>; toasts from earlier tests sit on <body> as <div>s.
    expect(screen.queryAllByText(en.vault_bad_password).filter((el) => el.tagName === "P")).toEqual([]);
    expect(ctx.puts).toEqual([]);
  });
});

/**
 * Opening a vault takes seconds on purpose. A record read before it and written
 * back after it would undo whatever another window saved in between: a new
 * password there would be replaced by the vault under the old one.
 */
describe("a save made by another window while this one is opening a vault", () => {
  const OTHER_WINDOW = "Renamed elsewhere";

  async function meanwhile(act: () => void, elsewhere: (w: FakeWallet) => FakeWallet) {
    await openSettings();
    let release!: () => void;
    ctx.gate = new Promise<void>((r) => {
      release = r;
    });
    act();
    // The record has been read and the vault is being opened.
    await new Promise((r) => setTimeout(r, 0));
    ctx.wallets = ctx.wallets.map((w) => (w.id === "w1" ? elsewhere(w) : w));
    release();
    await waitFor(() => expect(ctx.puts).toHaveLength(1));
  }

  it("switching network keeps the vault saved there", async () => {
    await meanwhile(
      () => {
        fireEvent.change(screen.getByLabelText(en.popup_network_switch_label), { target: { value: "1" } });
        fireEvent.change(screen.getByLabelText(en.popup_network_switch_password), { target: { value: DAILY_PW } });
        fireEvent.click(screen.getByRole("button", { name: en.popup_network_switch_cta }));
      },
      (w) => ({ ...w, vault: { ...w.vault, pw: "changed-elsewhere-1" } }),
    );
    expect(ctx.puts[0]).toMatchObject({ id: "w1", network: 1, vault: { pw: "changed-elsewhere-1" } });
  });

  it("changing the password keeps the name saved there", async () => {
    await meanwhile(
      () => {
        const type = (label: string, value: string) =>
          fireEvent.change(screen.getByLabelText(label), { target: { value } });
        type(en.local_change_password_current, DAILY_PW);
        type(en.local_change_password_new, "brand-new-password-7");
        type(en.local_change_password_again, "brand-new-password-7");
        fireEvent.click(screen.getByRole("button", { name: en.local_change_password_cta }));
      },
      (w) => ({ ...w, label: OTHER_WINDOW }),
    );
    expect(ctx.puts[0]).toMatchObject({ id: "w1", label: OTHER_WINDOW, vault: { pw: "brand-new-password-7" } });
  });
});
