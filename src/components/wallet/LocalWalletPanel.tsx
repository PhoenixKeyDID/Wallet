"use client";

/**
 * The locally-held wallet: create or restore a recovery phrase here, keep it
 * encrypted, unlock it with a password.
 *
 * This is the one screen in the module that contradicts the sentence printed
 * everywhere else — "this page will never ask for your recovery phrase". So it
 * has to earn that contradiction, and the design follows from three things:
 *
 * 1. **Say what is different, before anything is created.** The risk here is
 *    not the same as connecting Lace, and burying that would be the dishonest
 *    move. The warning is above the buttons, not in a footer.
 * 2. **Make the backup real before the wallet is usable.** The phrase is shown
 *    once, and the user has to type three of the words back before the wallet
 *    is saved. A "I have written it down" checkbox measures nothing.
 * 3. **A wrong word must be a correctable mistake, not a dead end.** Restore
 *    tells the user *which* word is not a BIP-39 word, and suggests the real
 *    ones, because someone recovering a wallet is usually already frightened.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { chainReadError } from "./chainReadError";
import { offersPreview } from "./networkOptions";
import { toastApiError, toastInfo } from "@/lib/toast";
import { CopyBtn } from "@/components/CopyBtn";
import { PHRASE_RESTORE_OPEN } from "./phraseRestore";
import { SeedPhraseStep } from "./SeedPhraseStep";
import { TestnetBadge } from "./TestnetBadge";
import {
  createMnemonic,
  mnemonicToEntropyBytes,
  entropyToMnemonicPhrase,
  normalizeMnemonic,
  suggestWords,
  isWordInList,
  accountFromEntropy,
  primaryAddress,
  allAddresses,
  sealVault,
  openVault,
  EXPORT_KDF,
  vaultToJson,
  MIN_PASSWORD_LENGTH,
  localPort,
  changeAddressHexFor,
  type Account,
} from "@/lib/keystore";
import {
  vaultStore,
  newWalletId,
  isExtensionContext,
  derivationOf,
  type StoredWallet,
} from "@/lib/keystore/storage";
import { newKeyRef, openDidSlot, sealDidSlot } from "@/lib/keystore/didSlot";
import { backupMark, backupRecord, backupState, newCopyRev, walletFromBackup } from "@/lib/keystore/accountBackup";
import { PhoenixAccountCard, PhoneApproval } from "./PhoenixAccountCard";
import { askPhone, copiesIn, fromHost, pageOnScreen, untilAborted, type PhoenixAccount, type PhoneRequest } from "./phoenixAccount";
import {
  WalletSession,
  DEFAULT_LOCK_TIMEOUT_MS,
  LOCK_TIMEOUT_OPTIONS_MS,
  NEVER_LOCK_MS,
} from "@/lib/keystore/session";
import { fetchAddressBalance, type PhoenixNetwork } from "@/lib/cardano";
import { mainnetSpendingBlocked } from "@/lib/cardano/mainnetGate";
import { BalanceView, type DisplayAsset } from "./BalanceView";
import { AssetList } from "./BalanceView";
import { announceNoticesStale, type BalanceState } from "./moneyNotice";
import { WalletTabs, type WalletTab } from "./WalletTabs";
import {
  ActionButton,
  BalanceHero,
  NetworkBadge,
  PhoenixMark,
  PopupHeader,
  PopupTabBar,
  ScreenHeader,
  StepProgress,
  type PopupView,
} from "./PopupChrome";
import { nextAccountIndex } from "./delegationFeedback";
import { AppearanceCard, type Appearance } from "./AppearanceCard";
import { ConnectedSitesCard, type ConnectedSites } from "./ConnectedSitesCard";

type Step = "list" | "words" | "confirm" | "password" | "restore" | "unlock" | "open";

/** Which words we ask back. Three is enough to catch "I didn't write it down". */
const CONFIRM_COUNT = 3;

/**
 * The positions of the words to ask back, in order. Random, so writing down
 * only the first few does not pass. Shared by the backup check after creating
 * a wallet and by the check before deleting one.
 */
function pickConfirmPositions(wordCount: number): number[] {
  const picks = new Set<number>();
  while (picks.size < CONFIRM_COUNT) {
    picks.add(crypto.getRandomValues(new Uint32Array(1))[0]! % wordCount);
  }
  return [...picks].sort((a, b) => a - b);
}

/** Every asked-back word typed as it stands in the phrase (case and outer spaces forgiven). */
function typedWordsMatch(words: string[], positions: number[], typed: string[]): boolean {
  return (
    positions.length > 0 &&
    positions.every((wordIdx, i) => words[wordIdx] === typed[i]?.trim().toLowerCase())
  );
}

const inputCls =
  "w-full rounded-brand-sm border border-border-soft bg-bg0 px-3 py-2 text-sm focus:border-border-amber outline-none";
const btnCls =
  "rounded-brand-sm border border-border-soft px-3 py-2 text-sm hover:border-border-amber disabled:opacity-50";
const primaryCls =
  "rounded-brand-sm bg-amber-brand px-4 py-2 text-sm font-medium text-bg0 disabled:opacity-50";

/**
 * `layout`: `"page"` (default) is the web page's single column; `"popup"` is the
 * extension toolbar popup — top bar, one screen at a time, tab bar at the
 * bottom. Both run the same state and handlers below; only the frame differs.
 *
 * `connectedSites`: the host's record of which sites may talk to the wallet
 * (the extension popup passes the worker's grants). Given, the popup's Settings
 * lists them under Saved wallets with a Disconnect button each; not given, that
 * section is not drawn. This module never reads the browser's storage itself.
 *
 * `appearance`: the host's light/dark choice. Given, the popup's Settings offers
 * it; not given (the web page, which has its own theme), it is not drawn.
 */
export function LocalWalletPanel({
  layout = "page",
  connectedSites,
  appearance,
  phoenixAccount,
}: {
  layout?: "page" | "popup";
  connectedSites?: ConnectedSites;
  appearance?: Appearance;
  /** Page layout only: the extension has no Phoenix session to offer. */
  phoenixAccount?: PhoenixAccount;
} = {}) {
  const { t } = useTranslation("wallet");
  // Default to preprod, not mainnet. This mode is unaudited and holds the key
  // in the page; the safe default is the network where a mistake costs nothing,
  // and switching to mainnet should be a thing the user did on purpose.
  const [network, setNetwork] = useState<PhoenixNetwork>(0);
  const store = useMemo(() => vaultStore(), []);
  const session = useMemo(() => new WalletSession(DEFAULT_LOCK_TIMEOUT_MS), []);

  const [step, setStep] = useState<Step>("list");
  const [wallets, setWallets] = useState<StoredWallet[]>([]);
  /**
   * False until the saved-wallet list has been read once. Before that `wallets`
   * is the empty list it started as, which is also what "no wallet yet" looks
   * like — and the popup would flash its welcome screen at someone who has a
   * wallet, every time it opens.
   */
  const [listed, setListed] = useState(false);
  const [busy, setBusy] = useState(false);

  // create / restore
  const [phrase, setPhrase] = useState("");
  const [restoreText, setRestoreText] = useState("");
  const [confirmIdx, setConfirmIdx] = useState<number[]>([]);
  const [confirmVals, setConfirmVals] = useState<string[]>([]);
  const [label, setLabel] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");

  // unlock / open
  const [activeId, setActiveId] = useState<string | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [lovelace, setLovelace] = useState<bigint>(BigInt("0"));
  const [assets, setAssets] = useState<DisplayAsset[]>([]);
  /** Guards the balance read against being overtaken — see `loadBalance`. */
  const balanceRun = useRef(0);
  /**
   * Three states, because a boolean here answers the wrong question.
   *
   * `balanceOk: false` meant both "the read has not come back yet" and "the read
   * failed", and the screen printed the failure sentence for both — so every
   * unlock, every account switch and every refresh showed *"Balance not read —
   * the reply never reached this page"* for the seconds the read was in flight,
   * under a figure reading 0 ADA. On a wallet that is the worst sentence to say
   * when it is not true; the reader is told their money is unaccounted for, and
   * then it appears, which teaches them the warning means nothing. The next time
   * it is real, it has already been trained away.
   *
   * `"loading"` rather than a nullable: a boolean plus a second boolean is the
   * same defect with more places to disagree.
   */
  const [balanceState, setBalanceState] = useState<BalanceState>("loading");
  const balanceOk = balanceState === "ok";
  // True when the last address inside the gap-limit window still holds funds,
  // which proves the window is too small to be the whole wallet. See
  // `loadBalance` — this exists so a balance that is smaller than the truth
  // cannot be shown as if it were the truth.
  const [balanceMayBePartial, setBalanceMayBePartial] = useState(false);
  /**
   * Which BIP-44 account is open (`m/1852'/1815'/n'`).
   *
   * Shown on screen rather than kept implicit: two accounts of one seed have
   * different addresses and different balances, so a person who cannot see
   * which one they are on can hand out an address from the wrong account or
   * read one account's empty balance as the whole wallet being empty.
   */
  const [accountIndex, setAccountIndex] = useState(0);
  /** Account the user asked to move to; `null` when the switch form is closed. */
  const [switchTo, setSwitchTo] = useState<number | null>(null);
  const [switchPw, setSwitchPw] = useState("");
  /**
   * The network the user asked to move this open wallet to, and the password
   * that re-derives it there. A seed holds the same wallet on every network;
   * the addresses and the reads differ, so switching is a re-derivation, and
   * the password is the only thing that can reach the seed again.
   */
  const [switchNetTo, setSwitchNetTo] = useState<PhoenixNetwork | null>(null);
  const [switchNetPw, setSwitchNetPw] = useState("");
  const [switchNetErr, setSwitchNetErr] = useState<string | null>(null);
  /**
   * The saved wallet whose removal is being confirmed.
   *
   * Removing deletes the only copy this browser has; without the recovery
   * phrase the funds are gone. A "I have written it down" box measured nothing,
   * so the removal asks for proof of a different kind, in two steps: the
   * wallet's own password (it must open that vault), then three words of its
   * phrase at random positions. `removeAt` is empty while the password has not
   * been accepted yet. The phrase itself is never kept: it is decrypted again
   * at the moment of comparing, and dropped in the same function.
   */
  const [removing, setRemoving] = useState<string | null>(null);
  const [removePw, setRemovePw] = useState("");
  const [removeAt, setRemoveAt] = useState<number[]>([]);
  const [removeVals, setRemoveVals] = useState<string[]>([]);
  /** An i18n key: why the last step of the removal was refused. */
  const [removeError, setRemoveError] = useState<string | null>(null);
  /** `removing` as of now, for an async step to check it was not cancelled meanwhile. */
  const removingNow = useRef<string | null>(null);
  /** Settings › Security: change the open wallet's password. */
  const [oldPw, setOldPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [newPw2, setNewPw2] = useState("");
  /** An i18n key: why the change was refused. */
  const [pwChangeError, setPwChangeError] = useState<string | null>(null);
  const [pwChanged, setPwChanged] = useState(false);
  /** Other saved entries of the same seed: moved to the new password, and not. */
  const [pwOthers, setPwOthers] = useState({ moved: 0, left: 0 });
  const [exportPw, setExportPw] = useState("");
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  /** The restore was entered from "Forgot password?" on the unlock screen. */
  const [forgot, setForgot] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  // Set when the wallet locks while a recovery phrase is on screen. It hides
  // the words without destroying them: see the `locked` subscriber below.
  const [concealed, setConcealed] = useState(false);
  const [lockMs, setLockMs] = useState<number>(DEFAULT_LOCK_TIMEOUT_MS);
  /** Which screen the popup layout shows while a wallet is open. Unused on the page. */
  const [popupView, setPopupView] = useState<PopupView>("home");
  /**
   * Change address for the feature tabs, hex, resolved once per unlock.
   *
   * `null` while it is being resolved. The tabs stay hidden until it lands
   * rather than mounting with an empty string: two of the panels decode this
   * during render, and an empty string decodes to a throw inside a `useMemo`,
   * which React surfaces as a blank screen rather than as an error anyone can
   * act on.
   */
  const [changeAddrHex, setChangeAddrHex] = useState<string | null>(null);

  /**
   * The unlocked account, wrapped in the shape the feature tabs speak.
   *
   * This is the only place in the app allowed to build it: `check:keystore-
   * boundary` permits exactly this file to import `@/lib/keystore`, which is
   * what keeps "Connect, Watch-only and custody never touch a signing key" a
   * property of the import graph rather than a promise in a document. The tabs
   * receive a finished `WalletPort` and cannot reach back through it.
   *
   * `null` while locked, so the tabs unmount with the keys — a stale port would
   * hold a reference to an account whose private keys were just zeroed.
   */
  const port = useMemo(
    () => (account ? localPort(account) : null),
    [account],
  );

  // Resolve the change address whenever a different account is unlocked, and
  // drop it the moment there is no account — a change address outliving its
  // keys would let the next unlocked wallet build a transaction paying its
  // change to the previous wallet.
  useEffect(() => {
    if (!account) {
      setChangeAddrHex(null);
      return;
    }
    let alive = true;
    setChangeAddrHex(null);
    void changeAddressHexFor(account)
      .then((hex) => {
        if (alive) setChangeAddrHex(hex);
      })
      .catch(() => {
        // `changeAddressHexFor` already swallows indexer failure and falls back
        // to internal index 0; reaching here means the account has no internal
        // addresses at all, which is a broken account, not a broken network.
        if (alive) setChangeAddrHex(null);
      });
    return () => {
      alive = false;
    };
  }, [account]);

  const refresh = useCallback(async () => {
    setWallets(await store.list());
    setListed(true);
  }, [store]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Lock on the way out. A tab you have navigated away from — or closed — is
  // exactly the walk-away case the inactivity timeout exists for, and it is the
  // case where nobody is watching the screen.
  //
  // This used to call `session.touch()` here, which *resets* the countdown
  // rather than ending it. The effect was the opposite of the intent: a wallet
  // left open in a background tab never locked at all, because every switch away
  // pushed the deadline out again. Measured with fake timers: 100 minutes with
  // no user action and a tab switch every five, still unlocked.
  //
  // `onLock`, not `subscribe`: this block reacts to the wallet **becoming**
  // locked, and `subscribe` also delivers the state it is already in. Every
  // mount of a session nobody has opened yet reads `locked`, so on `subscribe`
  // this ran on first paint — and the last line of it told a person creating
  // their very first wallet that the wallet had locked while their recovery
  // phrase was on screen, over the words they were supposed to be copying down.
  // A warning that fires when nothing is wrong is how people learn to click
  // past the one that means something.
  useEffect(() => {
    const off = session.onLock(() => {
      // A banner about the wallet just locked (a failed read of its balance)
      // must not sit over the unlock screen of the next one.
      announceNoticesStale();
      setAccount(null);
      // A balance read started before the lock must not paint the previous
      // wallet's money onto the screen after it.
      balanceRun.current += 1;
      setLovelace(BigInt("0"));
      setAssets([]);
      setBalanceState("loading");
      setBalanceMayBePartial(false);
      setRevealed(null);
      setStep((cur) => (cur === "open" ? "list" : cur));
      // The password is what opens the vault. Keeping it in state through a
      // lock means "locked" and "unlocked" differ by a boolean while the
      // secret that bridges them is still sitting there. It costs one retype.
      setPw("");
      // Same secret, second field. The account-switch form has its own copy
      // of the password, so clearing only `pw` would leave a lock that locks
      // one input and not the other.
      setSwitchPw("");
      setSwitchTo(null);
      setPw2("");
      // A half-made decision to delete a wallet belongs to the session that
      // made it: after a lock and an unlock, Settings must not open on a
      // remove row already asking to confirm, with that wallet's password
      // still sitting in its field.
      removingNow.current = null;
      setRemoving(null);
      setRemovePw("");
      setRemoveAt([]);
      setRemoveVals([]);
      setRemoveError(null);
      // The change-password form holds two passwords of the open wallet.
      setOldPw("");
      setNewPw("");
      setNewPw2("");
      setPwChangeError(null);
      setPwChanged(false);
      setExportPw("");
      setExportError(null);
      // The next wallet opened starts on its own home screen, not on the
      // previous one's settings.
      setPopupView("home");
      // A recovery phrase mid-creation is a different case: destroying it
      // would throw away a wallet the user is in the middle of writing down,
      // and a wallet that punishes you for opening your password manager
      // teaches you to screenshot the words instead. So hide, do not destroy
      // — the walk-away threat is someone reading the screen, and hiding
      // answers exactly that. What survives is stated in `session.ts`.
      setConcealed(true);
    });
    const onHide = () => {
      if (document.visibilityState === "hidden") session.lock();
    };
    const onPageHide = () => session.lock();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      off();
      session.lock();
    };
  }, [session]);

  const err = (e: unknown) => {
    const key = (e as { key?: string })?.key;
    // Errors from the keystore are i18n keys, not sentences — translate them,
    // and fall back to the raw key rather than an empty toast if one is new.
    toastApiError(key ? new Error(t(key, { defaultValue: key })) : e);
  };

  // ── create ────────────────────────────────────────────────────────────────

  const startCreate = () => {
    try {
      const m = createMnemonic(24);
      setPhrase(m);
      // A phrase that has just been generated cannot be one that was hidden by
      // an earlier lock. Without this, a lock that happened before this click
      // still hides the new words — and the screen explains the concealment
      // with an event that did not happen to them.
      setConcealed(false);
      setStep("words");
    } catch (e) {
      err(e);
    }
  };

  const startConfirm = () => {
    const idx = pickConfirmPositions(phrase.split(" ").length);
    setConfirmIdx(idx);
    setConfirmVals(idx.map(() => ""));
    setStep("confirm");
  };

  const confirmOk = typedWordsMatch(phrase.split(" "), confirmIdx, confirmVals);

  // ── save (create or restore) ──────────────────────────────────────────────

  const save = async () => {
    if (pw !== pw2) {
      err({ key: "local_password_mismatch" });
      return;
    }
    setBusy(true);
    try {
      // Taken before the slow part, checked after it — see the unlock below.
      const epoch = session.epoch();
      const source = step === "password" && restoreText ? restoreText : phrase;
      const entropy = mnemonicToEntropyBytes(source);
      let acct;
      let vault;
      try {
        acct = await accountFromEntropy(entropy, 0, network);
        vault = await sealVault(entropy, pw, { label: label.trim() || undefined });
      } finally {
        // Either await can throw — a derivation error, or WebCrypto missing on
        // a page served over plain http. Without `finally` the seed survives
        // the failure, which is the one moment nobody is watching it.
        entropy.fill(0);
      }

      const firstAddress = primaryAddress(acct);
      // Restoring a phrase that is already in the list replaces that entry's
      // vault instead of adding a second one. This is how a forgotten password
      // is recovered: the entry keeps its id (and with it its connected sites),
      // its name unless a new one was typed, and its date — only the password
      // changes, and the forgotten one stops opening it. A duplicate would
      // leave the old vault behind with no way to remove it, since removal asks
      // for the very password that was forgotten.
      //
      // EVERY matching entry, not the first: an earlier version always added a
      // new entry, so a phrase restored twice is in the list twice, and moving
      // only one left the other locked under the forgotten password — and not
      // removable, for the same reason.
      //
      // Never an entry whose address is only a copy's claim: its vault may hold
      // another phrase, and replacing it would lose that one.
      const restoring = step === "password" && !!restoreText;
      const matches = restoring
        ? (await store.list()).filter(
            (s) => !s.addressUnproven && s.firstAddress === firstAddress && s.network === network,
          )
        : [];
      const typed = label.trim();
      let w: StoredWallet;
      if (matches.length > 0) {
        // The vault's label sits outside the sealed bytes (it is not in the
        // AAD), so each entry gets its own name in its own copy without a
        // second Argon2 run. Without this the exported JSON of a replaced
        // entry came out nameless while the list still showed the name.
        const replaced = matches.map((e, i): StoredWallet => {
          const name = typed || e.label;
          const { label: _sealedLabel, ...bare } = vault;
          // For the reason `changePassword` drops it: a new password ends it.
          const { didSlot: _ended, ...kept } = e;
          return {
            ...kept,
            label: name,
            vault: name ? { ...bare, label: name } : bare,
            // The entry being opened starts at account 0; the others keep theirs.
            accountIndex: i === 0 ? 0 : e.accountIndex,
            // `derivation` stays the entry's own: its first address matching says
            // nothing about its other accounts, which may hold funds at the
            // addresses the older derivation gave them.
          };
        });
        for (const r of replaced) await store.put(r);
        w = replaced[0]!;
        if (derivationOf(w) !== "cip1852") {
          // `acct` was built the corrected way; this entry opens its own way.
          const again = await openVault(w.vault, pw);
          try {
            const own = await accountFromEntropy(again, 0, network, undefined, derivationOf(w));
            acct.wipe();
            acct = own;
          } finally {
            again.fill(0);
          }
        }
        // Said every time an entry is replaced, not only on the "Forgot
        // password?" path: a plain Restore of a phrase already in the list
        // moves that entry to the new password too — something the person
        // must hear about. The toast names only the password just set: if the
        // person typed their old one again, it still opens, so "the old one no
        // longer opens it" would be false.
        toastInfo("local_restore_replaced");
      } else {
        w = {
          id: newWalletId(),
          label: typed || t("local_default_label"),
          vault,
          firstAddress,
          network,
          createdAt: new Date().toISOString(),
          accountIndex: 0,
          derivation: "cip1852",
        };
        await store.put(w);
      }
      await refresh();

      // Straight into the open wallet — the user just proved they hold it.
      //
      // With the epoch, for the same reason `openAccount` has one. Creating a
      // wallet also runs Argon2id plus a derivation, and the lock that lands in
      // the middle of it needs no button: the effect above locks on
      // `visibilitychange` and on `pagehide`. Without the check, switching tabs
      // during those seconds and coming back finds the new wallet *open*, keys
      // in memory, after the very event this panel treats as walking away.
      if (!session.unlock(w.id, acct, epoch)) {
        resetDraft();
        return;
      }
      announceNoticesStale();
      setActiveId(w.id);
      setAccount(acct);
      // A newly created wallet starts at account 0, whatever account the
      // previous wallet was left on.
      setAccountIndex(0);
      setStep("open");
      void loadBalance(acct);
      resetDraft();
    } catch (e) {
      err(e);
    } finally {
      setBusy(false);
    }
  };

  const resetDraft = () => {
    setConcealed(false);
    setPhrase("");
    setRestoreText("");
    setConfirmIdx([]);
    setConfirmVals([]);
    setPw("");
    setPw2("");
    setLabel("");
    setForgot(false);
  };

  // ── unlock ────────────────────────────────────────────────────────────────

  /**
   * Open one BIP-44 account of a stored wallet.
   *
   * One seed holds an unlimited number of accounts (`m/1852'/1815'/n'`), and
   * they are separate wallets in every way that matters: separate addresses,
   * separate balances, separate staking. Other wallets charge for this; the
   * derivation was already here, only the way in was missing.
   *
   * Switching accounts asks for the password again, and that is not an
   * oversight to be smoothed away later. The seed is wiped the moment the
   * account is derived — that is the property the whole keystore is built on —
   * so there is nothing left in memory to derive a second account from. Keeping
   * the seed around to make switching seamless would trade the module's central
   * guarantee for the removal of one prompt.
   */
  const openAccount = async (
    walletId: string,
    /** The password, or another way to the entropy of the record as stored. */
    password: string | ((w: StoredWallet) => Promise<Uint8Array>),
    index: number,
    /**
     * The network to derive this account on. Absent: the one the wallet was
     * saved on. Present and different: the wallet moves to that network, which
     * is what Settings' switch does — one seed, one saved wallet, two networks
     * without importing the phrase twice.
     */
    onNetwork?: PhoenixNetwork,
    /** Aborted: the person called this opening off while it was running. */
    signal?: AbortSignal,
  ) => {
    const w = await store.get(walletId);
    if (!w) throw { key: "local_wallet_missing" };
    // Taken before the slow part, checked after it. Argon2id plus a full
    // account derivation is hundreds of milliseconds at best, and during that
    // window the user can press Lock, hide the tab, or let the idle timer fire.
    // Installing the result afterwards would put the keys back in memory
    // *after* they deliberately put them away.
    const epoch = session.epoch();
    const target = onNetwork ?? (w.network as PhoenixNetwork);
    const entropy = typeof password === "string" ? await openVault(w.vault, password) : await password(w);
    let acct: Account | undefined;
    let provenAddress: string | null = null;
    try {
      acct = await accountFromEntropy(entropy, index, target, undefined, derivationOf(w));
      // Also when it is an address of the other network: the wallet was moved, and
      // the list would go on showing where it used to receive.
      if (w.addressUnproven || w.firstAddress.startsWith("addr1") !== (target === 1)) {
        const first = index === 0 ? acct : await accountFromEntropy(entropy, 0, target, undefined, derivationOf(w));
        try {
          provenAddress = primaryAddress(first);
        } finally {
          if (first !== acct) first.wipe();
        }
      }
    } catch (e) {
      acct?.wipe();
      throw e;
    } finally {
      // `finally`, not a plain next statement: a derivation that throws would
      // otherwise leave the seed — the one secret that regenerates every key
      // for every account — alive in the heap until the collector happens to
      // run. Everything in the keystore that opens a vault does the same.
      entropy.fill(0);
    }
    // `session.unlock` wipes whatever account was open before it stores the new
    // one, so switching cannot leave the previous account's keys in the heap —
    // and with the epoch it wipes *this* one instead if the wallet was locked
    // while we were deriving.
    if (signal?.aborted) {
      acct.wipe();
      return false;
    }
    if (!session.unlock(w.id, acct, epoch)) return false;
    // The wallet whose keys are now open is the active one, whatever the picker
    // was moved to during the derivation. Otherwise the header, Settings,
    // reveal and export name the wallet picked meanwhile over this one's
    // address and balance.
    setActiveId(w.id);
    openedHere.current.add(w.id);
    // "That password did not open this wallet" from a try before this one is
    // now false; clear it rather than leave it over the open wallet.
    announceNoticesStale();
    setAccount(acct);
    // Invalidate any read still in flight, in the same breath as clearing the
    // figures. Clearing alone leaves `balanceOk` true from the previous account,
    // so during the IndexedDB write below the screen shows "0 ADA" with no
    // "balance unavailable" line — a zero presented as measured, for an account
    // nothing has measured yet.
    balanceRun.current += 1;
    setBalanceState("loading");
    setBalanceMayBePartial(false);
    // Wipe the previous account's figures before showing the next one. A
    // balance read takes seconds, and leaving the old numbers up under the new
    // account's name and address is the same lie as letting a stale read win —
    // it just tells it during the wait instead of after.
    setLovelace(BigInt("0"));
    setAssets([]);
    setAccountIndex(index);
    setNetwork(target);
    // Remember where they were, so the next unlock does not land on an empty
    // account 0 and read as "my money is gone" — and remember the network, so
    // a later unlock derives the same wallet on the one it was left on.
    if ((w.accountIndex ?? 0) !== index || (w.network as PhoenixNetwork) !== target || provenAddress !== null) {
      // Onto the record as it is now, not the one read before the derivation:
      // another window may have changed its password in those seconds, and
      // writing the old copy back would bring the old password back with it.
      const proven = provenAddress === null ? {} : { firstAddress: provenAddress, addressUnproven: undefined };
      // The wallet is open by now. A write that fails is said, and the screen
      // still follows: otherwise the keys are live behind an unlock form.
      try {
        const kept = await store.edit(w.id, (now) => now && { ...now, accountIndex: index, network: target, ...proven });
        if (!kept) throw { key: "local_wallet_open_unsaved" };
        await refresh();
      } catch (e) {
        err(e);
      }
    }
    setStep("open");
    void loadBalance(acct);
    return true;
  };

  /**
   * The buttons carry `disabled={busy}`, but Enter in the password field does
   * not go through a button. Held down, the key repeats about thirty times a
   * second, and each repeat starts an Argon2id at the shipping cost (19 MiB,
   * ~1.4 s) plus a full account derivation. A user who is simply impatient can
   * hang their own tab, or an extension popup, at the moment they open a wallet.
   */
  const unlock = async (id: string | null = activeId) => {
    // An empty password cannot open anything, and Enter reaches here even
    // while the button is disabled for it: refuse before the Argon2id run.
    // A request on the phone does not hold the password up: it ends here.
    const asking = phoneRequest.current;
    if (!id || (busy && !asking) || !pw) return;
    if (asking) {
      phoneRequest.current = null;
      asking.abort();
      setPhoneShown(null);
      setPhoneWaiting(false);
    }
    // The popup picks the wallet on the unlock screen itself instead of on a
    // list before it, so the id arrives here; the page passes nothing and gets
    // the one it already chose. It becomes the active wallet in `openAccount`,
    // once its keys are actually open — not here: a wrong password must leave
    // the active wallet as it was.
    setBusy(true);
    try {
      const w = await store.get(id);
      if (!w) throw { key: "local_wallet_missing" };
      await openAccount(id, pw, w.accountIndex ?? 0);
      setPw("");
    } catch (e) {
      err(e);
    } finally {
      setBusy(false);
    }
  };

  // ── Phoenix account ───────────────────────────────────────────────────────

  /** The DID signed in now, for work that began under another one. */
  const didNow = useRef(phoenixAccount?.did);
  didNow.current = phoenixAccount?.did;
  /**
   * The request the unlock screen has open on the phone, and what it shows.
   * Set only while one runs: `unlock` reads it as leave to end that request.
   */
  const phoneRequest = useRef<AbortController | null>(null);
  const [phoneShown, setPhoneShown] = useState<PhoneRequest | null>(null);
  const [phoneWaiting, setPhoneWaiting] = useState(false);
  /** The fetch of the account's copies, while one runs, and what it came to. */
  const fetchRequest = useRef<AbortController | null>(null);
  const [fetching, setFetching] = useState(false);
  const [accountRestore, setAccountRestore] = useState<string | null>(null);
  // Leaving, or another DID signing in, ends both.
  useEffect(() => {
    setAccountRestore(null);
    return () => {
      phoneRequest.current?.abort();
      fetchRequest.current?.abort();
      // What it had come to belongs to the DID that has just left.
      fetchRequest.current = null;
    };
  }, [phoenixAccount?.did]);

  /** Why it failed: the wallet's words, or the ones the host wrote for the owner. */
  const sentence = (e: unknown): string => {
    const { key, ownerMessage } = (e ?? {}) as { key?: unknown; ownerMessage?: unknown };
    if (typeof ownerMessage === "string" && ownerMessage) return ownerMessage;
    const known = typeof key === "string" ? t(key, { defaultValue: "" }) : "";
    if (known) return known;
    // A plain `Error` carries a developer's words, not the owner's.
    console.error("[wallet] Phoenix account:", e);
    return t("phoenix_account_failed");
  };

  /**
   * Open a wallet with a key the owner's phone releases.
   *
   * On the same phone, going to the app hides this page and so locks the
   * session. That lock is not a refusal: nothing was open. `openAccount` takes
   * its epoch only after the key is here and the page is back on screen, and a
   * lock after that point still wins.
   */
  const unlockWithDid = async () => {
    if (!activeId || !phoenixAccount || busy) return;
    const ctl = new AbortController();
    phoneRequest.current = ctl;
    setBusy(true);
    setPhoneWaiting(true);
    try {
      const w = await store.get(activeId);
      const slot = w?.didSlot;
      if (!w || !slot || slot.did !== phoenixAccount.did) throw { key: "did_key_mismatch" };
      const asked = Date.now();
      const key = await askPhone(phoenixAccount, {
        keyRef: slot.keyRef,
        signal: ctl.signal,
        onRequest: (shown) => setPhoneShown(shown),
      });
      try {
        if (!(await pageOnScreen(ctl.signal, asked))) throw { key: "did_unlock_late" };
        // The slot as it is now: a password change meanwhile has ended it.
        await openAccount(
          w.id,
          (now) => {
            if (now.didSlot?.keyRef !== slot.keyRef) throw { key: "did_key_mismatch" };
            return openDidSlot(now.didSlot, key, now.id);
          },
          w.accountIndex ?? 0,
          undefined,
          ctl.signal,
        );
        setPw("");
      } finally {
        key.fill(0);
      }
    } catch (e) {
      if (!ctl.signal.aborted) toastApiError(new Error(sentence(e)));
    } finally {
      // Not when the password took over: `busy` is its own by then.
      if (phoneRequest.current === ctl) {
        phoneRequest.current = null;
        setPhoneShown(null);
        setPhoneWaiting(false);
        setBusy(false);
      }
    }
  };

  /** Turn DID opening on. The password is proved first, before the phone is asked. */
  const enableDid = async (
    password: string,
    signal: AbortSignal,
    onRequest: (shown: PhoneRequest) => void,
  ): Promise<string | null> => {
    const id = activeId;
    if (!id || !phoenixAccount) return t("phoenix_account_failed");
    const { did } = phoenixAccount;
    try {
      const w = await store.get(id);
      if (!w) throw { key: "local_wallet_missing" };
      (await openVault(w.vault, password)).fill(0);
      if (signal.aborted) return null;
      const keyRef = newKeyRef();
      const key = await askPhone(phoenixAccount, { keyRef, signal, onRequest });
      try {
        if (signal.aborted) return null;
        // Opened again rather than kept: the seed does not wait for a phone.
        const entropy = await openVault(w.vault, password);
        let didSlot;
        try {
          didSlot = await sealDidSlot(entropy, key, { walletId: id, did, keyRef });
        } finally {
          entropy.fill(0);
        }
        if (signal.aborted) return null;
        // Changed in another window meanwhile: that change ended DID opening.
        const kept = await store.edit(id, (now) =>
          now?.vault.ct === w.vault.ct ? { ...now, didSlot } : undefined,
        );
        if (!kept) return t("phoenix_account_failed");
      } finally {
        key.fill(0);
      }
      await refresh();
      return null;
    } catch (e) {
      return signal.aborted ? null : sentence(e);
    }
  };

  const disableDid = async (): Promise<string | null> => {
    try {
      const ended =
        activeId &&
        (await store.edit(activeId, (saved) => {
          if (!saved) return undefined;
          const { didSlot: _ended, ...now } = saved;
          return now;
        }));
      if (!ended) throw { key: "phoenix_account_failed" };
      await refresh();
      return null;
    } catch (e) {
      return sentence(e);
    }
  };

  /**
   * Copy the locked wallet to the account, and believe it only once read back.
   * `signal` ends the wait, not the host's work: a copy may still arrive there,
   * and the account then names a `rev` this device did not note.
   */
  const saveBackup = async (signal: AbortSignal): Promise<string | null> => {
    try {
      const host = phoenixAccount?.backup;
      const w = activeId ? await store.get(activeId) : undefined;
      if (!phoenixAccount || !host || !w) throw { key: "phoenix_account_failed" };
      const record = backupRecord(w);
      const rev = newCopyRev();
      await untilAborted(signal, fromHost(() => host.save({ id: w.id, rev, record })));
      const readBack = await untilAborted(signal, fromHost(() => host.load(w.id)));
      if (readBack !== record) throw { key: "account_backup_unconfirmed" };
      const { did } = phoenixAccount;
      const mark = backupMark(w, did, rev);
      // Another DID signed in meanwhile: a mark of the old one would take the
      // place of the one this wallet may have for them.
      await store.edit(w.id, (now) => (now && didNow.current === did ? { ...now, backup: mark } : undefined));
      await refresh();
      return null;
    } catch (e) {
      return signal.aborted ? null : sentence(e);
    }
  };

  /** Whether the account still holds the copy this device saved, by its `rev`. */
  const copyHeld = async (w: StoredWallet): Promise<"held" | "replaced" | "gone"> => {
    if (!phoenixAccount?.backup) throw new Error("no account storage");
    const copy = (await copiesIn(phoenixAccount.backup)).find((c) => c.id === w.id);
    if (!copy) return "gone";
    return copy.rev === w.backup?.rev ? "held" : "replaced";
  };

  /**
   * One copy, with the `rev` it was saved under. Another device may save over it
   * between the list and the load, and a `rev` from before would then say "this
   * device replaced it" about the very copy that arrived. So the list is asked
   * again, and the load repeated while the two disagree.
   */
  const loadCopy = async (
    host: NonNullable<PhoenixAccount["backup"]>,
    { id, rev }: { id: string; rev: string },
    signal: AbortSignal,
  ) => {
    let listed = rev;
    for (let tries = 0; tries < 3; tries += 1) {
      const w = walletFromBackup(await untilAborted(signal, fromHost(() => host.load(id))));
      if (w.id !== id) throw { key: "backup_malformed" };
      const now = (await untilAborted(signal, copiesIn(host))).find((c) => c.id === id)?.rev;
      if (now === listed) return { w, rev: listed };
      if (now === undefined) break;
      listed = now;
    }
    throw new Error("the copy changed or went away while it was read");
  };

  /**
   * Bring back every wallet the account holds and this device does not. They
   * arrive locked. A wallet already here is never replaced by its copy, and one
   * copy that cannot be read does not hide the others.
   *
   * The host may be waiting for the owner, for as long as they need. So nothing
   * else on this screen waits with it, and the person can call it off.
   */
  const restoreFromAccount = async () => {
    const host = phoenixAccount?.backup;
    if (!phoenixAccount || !host || fetching) return;
    const { did } = phoenixAccount;
    const ctl = new AbortController();
    fetchRequest.current = ctl;
    setFetching(true);
    setAccountRestore(null);
    let added = 0;
    let unread = 0;
    const said: string[] = [];
    try {
      for (const copy of await untilAborted(ctl.signal, copiesIn(host))) {
        const { id } = copy;
        if (await store.get(id)) continue;
        let w: StoredWallet;
        let rev: string;
        try {
          ({ w, rev } = await loadCopy(host, copy, ctl.signal));
        } catch (e) {
          if (ctl.signal.aborted) throw e;
          unread += 1;
          console.error("[wallet] account copy not read:", e);
          continue;
        }
        // Looked at again as it is written: loading may have taken minutes, and
        // another DID may have signed in since.
        const isNew = await store.edit(id, (now) =>
          now || ctl.signal.aborted ? undefined : { ...w, backup: backupMark(w, did, rev) },
        );
        if (isNew) {
          added += 1;
          await refresh();
        }
        ctl.signal.throwIfAborted();
      }
      if (added === 0 && unread === 0) said.push(t("account_restore_none"));
    } catch (e) {
      if (!ctl.signal.aborted) said.push(sentence(e));
    } finally {
      if (unread > 0) said.unshift(t("account_restore_unread", { n: unread }));
      if (added > 0) said.unshift(t("account_restore_done", { n: added }));
      if (fetchRequest.current === ctl) setAccountRestore(said.join(" ") || null);
      setFetching(false);
    }
  };

  /**
   * Take a fetched copy off this device. No password: it has never opened here,
   * and one that never will could not be removed any other way. A wallet that
   * did open keeps the form that asks for its password and words.
   */
  const [droppingCopy, setDroppingCopy] = useState<string | null>(null);
  /**
   * Wallets whose keys were open on this page. The record says so too, unless
   * writing it failed, and then it still reads as a copy nobody opened.
   */
  const openedHere = useRef(new Set<string>());
  const droppable = (w: StoredWallet) => w.addressUnproven === true && !openedHere.current.has(w.id);
  const dropCopy = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const gone = await store.removeIf(id, droppable);
      setDroppingCopy(null);
      await refresh();
      if (!gone) toastInfo("account_copy_not_removed");
    } catch (e) {
      err(e);
    } finally {
      setBusy(false);
    }
  };

  /** Close the removal form and forget everything typed into it. */
  const resetRemoval = (id: string | null = null) => {
    removingNow.current = id;
    setRemoving(id);
    setRemovePw("");
    setRemoveAt([]);
    setRemoveVals([]);
    setRemoveError(null);
  };

  /**
   * A keystore refusal is shown on the form that caused it, as its own
   * sentence; anything else (no key to translate) goes to the toast, as
   * everywhere else in this panel.
   */
  const refusalKey = (e: unknown): string | null => {
    const key = (e as { key?: string })?.key;
    if (key) return key;
    err(e);
    return null;
  };

  /**
   * Removal, step one: the password must open the vault of the wallet being
   * removed. Only the word count is read from the seed — the phrase is not
   * rebuilt here — and the seed is wiped before anything else happens.
   */
  const checkRemovalPassword = async () => {
    const id = removing;
    if (!id || busy || id === activeId || !removePw) return;
    setBusy(true);
    setRemoveError(null);
    try {
      const w = await store.get(id);
      if (!w) throw { key: "local_wallet_missing" };
      const entropy = await openVault(w.vault, removePw);
      // 4 bytes of entropy per 3 words: 16 → 12, 32 → 24.
      const wordCount = (entropy.length * 3) / 4;
      entropy.fill(0);
      // The form may have moved on while the vault was opening — cancelled, or
      // switched to another row. That row's password was never checked, so
      // this result must not unlock its second step.
      if (removingNow.current !== id) return;
      const at = pickConfirmPositions(wordCount);
      setRemoveAt(at);
      setRemoveVals(at.map(() => ""));
    } catch (e) {
      setRemoveError(refusalKey(e));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Removal, step two: delete a saved wallet from this browser, only when the
   * words typed are the words of its phrase. Never the open one: its keys are
   * in memory and its name is in the header, so it is switched away from (and
   * locked) first.
   *
   * The phrase is decrypted again here rather than kept from step one, so it
   * exists only inside this function — for the one comparison — and the seed
   * is wiped in `finally` whatever the comparison says.
   */
  const removeWallet = async (id: string) => {
    if (busy || id !== removing || id === activeId || !removePw || removeAt.length === 0) return;
    setBusy(true);
    setRemoveError(null);
    try {
      const w = await store.get(id);
      if (!w) throw { key: "local_wallet_missing" };
      const entropy = await openVault(w.vault, removePw);
      let match = false;
      try {
        match = typedWordsMatch(entropyToMnemonicPhrase(entropy).split(" "), removeAt, removeVals);
      } finally {
        entropy.fill(0);
      }
      if (!match) {
        setRemoveVals(removeAt.map(() => ""));
        setRemoveError("popup_wallet_remove_words_wrong");
        return;
      }
      await store.remove(id);
      resetRemoval();
      await refresh();
    } catch (e) {
      setRemoveError(refusalKey(e));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Settings › Security: re-encrypt the open wallet's vault under a new
   * password. The current password must open it, so a wrong one changes
   * nothing — the store is written only with the new vault.
   *
   * The same phrase may be saved more than once. An entry left behind would
   * still open with the password the person is getting rid of, so every entry
   * that the old password opens onto this same seed moves too, and the screen
   * says how many did and how many could not.
   */
  const changePassword = async () => {
    if (!activeId || busy || !oldPw || newPw.length < MIN_PASSWORD_LENGTH || newPw !== newPw2) return;
    setBusy(true);
    setPwChangeError(null);
    setPwChanged(false);
    // Locking clears this form. A lock that lands while the vault is being
    // re-sealed must not be undone by the result arriving afterwards: the
    // password did change (the write below still happens, and saying so would
    // be true), but "lock clears the form" is the promise, and the next unlock
    // found the old "password changed" line still there.
    const epoch = session.epoch();
    try {
      const w = await store.get(activeId);
      if (!w) throw { key: "local_wallet_missing" };
      const others = (await store.list()).filter((o) => o.id !== w.id);
      const entropy = await openVault(w.vault, oldPw);
      let moved = 0;
      let left = 0;
      try {
        const vault = await sealVault(entropy, newPw, { label: w.vault.label });
        // A person changes the password to shut somebody out. A slot turned on by
        // whoever knew the old one would leave them a way in, so it goes too.
        // Not over a vault sealed again in another window while this one was being
        // opened: that window told the person its password is the one in force.
        const kept = await store.edit(w.id, (saved) => {
          if (!saved || saved.vault.ct !== w.vault.ct) return undefined;
          const { didSlot: _ended, ...now } = saved;
          return { ...now, vault };
        });
        if (!kept) {
          throw { key: (await store.get(w.id)) ? "local_change_password_elsewhere" : "local_wallet_missing" };
        }
        const { label: _own, ...bare } = vault;
        for (const o of others) {
          // Same address and network: this wallet, whatever its password is.
          let same = !o.addressUnproven && o.firstAddress === w.firstAddress && o.network === w.network;
          let sealed = false;
          try {
            const theirs = await openVault(o.vault, oldPw);
            same = theirs.length === entropy.length && theirs.every((b, i) => b === entropy[i]);
            theirs.fill(0);
            sealed =
              same &&
              (await store.edit(o.id, (saved) => {
                if (!saved || saved.vault.ct !== o.vault.ct) return undefined;
                const { didSlot: _ended, ...now } = saved;
                const name = o.vault.label;
                return { ...now, vault: name ? { ...bare, label: name } : bare };
              }));
          } catch (e) {
            // Another password opens it, or the write failed. Counted below when
            // it is this wallet; no business of this form when it is not.
            if ((e as { key?: string })?.key !== "vault_bad_password") console.error("[wallet] entry not re-sealed:", e);
          }
          if (sealed) moved += 1;
          else if (same) left += 1;
        }
      } finally {
        entropy.fill(0);
      }
      await refresh();
      if (session.epoch() !== epoch) return;
      setOldPw("");
      setNewPw("");
      setNewPw2("");
      setPwOthers({ moved, left });
      setPwChanged(true);
    } catch (e) {
      if (session.epoch() !== epoch) return;
      setPwChangeError(refusalKey(e));
    } finally {
      setBusy(false);
    }
  };

  /** Re-derive at a different account index. Needs the password; see above. */
  const switchAccount = async () => {
    // Same key-repeat guard as `unlock`.
    if (!activeId || switchTo === null || busy) return;
    setBusy(true);
    try {
      await openAccount(activeId, switchPw, switchTo);
      setSwitchPw("");
      setSwitchTo(null);
    } catch (e) {
      err(e);
    } finally {
      setBusy(false);
    }
  };

  /**
   * Re-derive the open wallet on another network. One seed, one saved wallet:
   * Preprod and Mainnet are the same keys with different addresses, so this
   * asks for the password instead of asking the person to import the phrase
   * again. Every read follows `account.network`, so the panels reload on the
   * network they now name and nothing from the previous one stays on screen.
   *
   * A connected site's grant was given on one network. It is ended here rather
   * than carried across: the site has not been asked again, and its stored
   * origin alone cannot say which network it meant. It connects again on the
   * network it wants.
   */
  const switchNetwork = async () => {
    if (!activeId || switchNetTo === null || busy || !switchNetPw) return;
    if (switchNetTo === account?.network) {
      setSwitchNetTo(null);
      return;
    }
    setBusy(true);
    setSwitchNetErr(null);
    try {
      const switched = await openAccount(activeId, switchNetPw, accountIndex, switchNetTo);
      if (!switched) return;
      setSwitchNetPw("");
      setSwitchNetTo(null);
      if (connectedSites) {
        let origins: string[] = [];
        try {
          origins = await connectedSites.list();
        } catch {
          /* The list may be unreadable; the switch itself still happened. */
        }
        for (const origin of origins) {
          try {
            await connectedSites.revoke(origin);
          } catch {
            /* A failed revoke is reported by the Settings card on its own row. */
          }
        }
      }
    } catch (e) {
      const key = (e as { key?: string })?.key;
      setSwitchNetErr(key ? t(key, { defaultValue: key }) : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Which balance read is the current one.
   *
   * Every read here is slow — dozens of addresses through a public indexer —
   * and there are three ways to start a second one before the first returns:
   * switch account, unlock a different wallet, or press refresh. Whichever
   * *finishes* last wins the screen, and that is not the same as whichever the
   * user asked for last. An empty account 5 answers in a moment while a busy
   * account 0 is still going, so the screen ends up labelled "Account 5",
   * showing account 5's address, over account 0's money — and Send, which reads
   * the real UTxOs, then refuses to spend a balance the screen just promised.
   *
   * Worse is the failure direction: a read that sets `balanceOk = false` and
   * then fails can be overwritten by an older read setting it back to `true`,
   * which removes the "balance unavailable" warning from a screen whose account
   * was never measured. The repo has paid for that shape once already.
   *
   * A counter rather than comparing accounts: the same account can be read
   * twice, and the later read is still the one that should win.
   */
  const loadBalance = async (acct: Account) => {
    const run = (balanceRun.current += 1);
    const current = () => balanceRun.current === run;
    setBalanceState("loading");
    setBalanceMayBePartial(false);
    try {
      const bal = await fetchAddressBalance(acct.network, allAddresses(acct));
      if (!current()) return;
      setLovelace(bal.lovelace);
      setAssets(bal.assets);
      setBalanceState("ok");

      // `GAP_LIMIT` addresses are derived per chain and then the scan stops.
      // BIP-44 asks for something else: keep going until twenty *consecutive*
      // unused addresses. A wallet restored from a long-lived Lace or Eternl
      // account can therefore hold funds past the window, and the number shown
      // here would be smaller than the truth with nothing on screen saying so —
      // which a user reads as "my money is gone".
      //
      // Extending the scan is the real fix and is the top item in the spec's
      // roadmap. What this does is remove the *silence*: if the very last
      // address in the window still holds a balance, the window provably ended
      // too early. One extra request, no false alarms — it can only miss the
      // case of an address that was used and later emptied, never invent one.
      const tails = [acct.external.at(-1)?.address, acct.internal.at(-1)?.address].filter(
        (a): a is string => Boolean(a),
      );
      if (tails.length > 0) {
        const tail = await fetchAddressBalance(acct.network, tails);
        if (current() && (tail.lovelace > BigInt("0") || tail.assets.length > 0)) {
          setBalanceMayBePartial(true);
        }
      }
    } catch (e) {
      if (!current()) return;
      // A dead indexer must not look like an empty wallet.
      setBalanceState("failed");
      toastApiError(chainReadError(e, t));
    }
  };

  // ── reveal / export ───────────────────────────────────────────────────────

  const revealPhrase = async () => {
    if (!activeId) return;
    try {
      const w = await store.get(activeId);
      if (!w) return;
      const entropy = await openVault(w.vault, pw);
      try {
        setRevealed(entropyToMnemonicPhrase(entropy));
      } finally {
        entropy.fill(0);
      }
      setPw("");
    } catch (e) {
      err(e);
    }
  };

  /**
   * The password is asked for two reasons: whoever finds the wallet open must not
   * walk off with a file to guess at, and the file is sealed again at a higher
   * cost (`EXPORT_KDF`), because once it has left nothing here can change it.
   */
  const exportVault = async () => {
    if (!activeId || busy || !exportPw) return;
    setBusy(true);
    setExporting(true);
    setExportError(null);
    const epoch = session.epoch();
    try {
      const w = await store.get(activeId);
      if (!w) throw { key: "local_wallet_missing" };
      // Sealing holds the page still for seconds; let the button say so first.
      await new Promise((r) => setTimeout(r, 50));
      const entropy = await openVault(w.vault, exportPw);
      let vault;
      try {
        vault = await sealVault(entropy, exportPw, { label: w.vault.label, kdf: EXPORT_KDF });
      } finally {
        entropy.fill(0);
      }
      if (session.epoch() !== epoch) return;
      setExportPw("");
      const blob = new Blob([vaultToJson(vault)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${w.label.replace(/\s+/g, "-")}.vault.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      if (session.epoch() !== epoch) return;
      setExportError(refusalKey(e));
    } finally {
      setExporting(false);
      setBusy(false);
    }
  };

  // ── shared pieces ─────────────────────────────────────────────────────────
  //
  // Rendered by both layouts — the web page below and the extension popup — so
  // that a form, a warning or a gate exists once. Each keeps the indentation it
  // had inside the page tree it was lifted out of: `scripts/mutants.mjs` plants
  // its mutants by exact text, and a reflow here would quietly stop them from
  // landing.

  const confirmCard = (
        <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-4">
          <h3 className="text-sm font-medium">{t("local_confirm_title")}</h3>
          <p className="text-xs text-text-dim">{t("local_confirm_intro")}</p>
          <div className="space-y-2">
            {confirmIdx.map((wordIdx, i) => (
              <label key={wordIdx} className="block">
                <span className="text-xs text-text-hint">
                  {t("local_confirm_word", { n: wordIdx + 1 })}
                </span>
                <input
                  className={`${inputCls} mono`}
                  value={confirmVals[i] ?? ""}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => {
                    const next = [...confirmVals];
                    next[i] = e.target.value;
                    setConfirmVals(next);
                  }}
                />
              </label>
            ))}
          </div>
          <div className="flex gap-2">
            <button className={primaryCls} disabled={!confirmOk} onClick={() => setStep("password")}>
              {t("local_words_next")}
            </button>
            <button className={btnCls} onClick={() => setStep("words")}>
              {t("local_confirm_back")}
            </button>
          </div>
        </div>
  );

  const passwordCard = (
        <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-4">
          <h3 className="text-sm font-medium">{t("local_password_title")}</h3>
          <p className="text-xs text-text-dim">
            {t("local_password_intro", { n: MIN_PASSWORD_LENGTH })}
          </p>
          <label className="block">
            <span className="text-xs text-text-hint">{t("local_wallet_label")}</span>
            <input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label className="block">
            <span className="text-xs text-text-hint">{t("local_password")}</span>
            <input
              className={inputCls}
              type="password"
              value={pw}
              autoComplete="new-password"
              onChange={(e) => setPw(e.target.value)}
            />
          </label>
          <label className="block">
            <span className="text-xs text-text-hint">{t("local_password_again")}</span>
            <input
              className={inputCls}
              type="password"
              value={pw2}
              autoComplete="new-password"
              onChange={(e) => setPw2(e.target.value)}
            />
          </label>
          <PasswordHints first={pw} second={pw2} />
          <div className="flex gap-2">
            <button
              className={primaryCls}
              disabled={busy || pw.length < MIN_PASSWORD_LENGTH || pw !== pw2}
              onClick={() => void save()}
            >
              {busy ? t("local_saving") : t("local_save_cta")}
            </button>
            <button className={btnCls} onClick={() => setStep(restoreText ? "restore" : "confirm")}>
              {t("local_confirm_back")}
            </button>
          </div>
          <p className="text-xs text-text-hint">{t("local_kdf_note")}</p>
        </div>
  );

  const forgotFor = wallets.find((w) => w.id === activeId) ?? wallets[0];
  const forgotOlderRecord = !!forgotFor && derivationOf(forgotFor) === "library";

  /**
   * "Forgot password?" on the unlock screen. A password cannot be recovered —
   * it is the only key to the vault — so the way back is the recovery phrase:
   * the restore flow that already exists, which saves the wallet again under a
   * new password. The note on the restore screen says exactly that.
   */
  const forgotLink = (
          <button
            type="button"
            className="text-xs text-text-hint underline hover:text-text-dim"
            disabled={busy}
            onClick={() => {
              resetDraft();
              setForgot(true);
              setStep("restore");
            }}
          >
            {t(PHRASE_RESTORE_OPEN ? "local_forgot_password" : "local_forgot_password_locked")}
          </button>
  );

  const forgotNote = (
          <>
            {forgot && (
              <p className="text-xs text-text-dim" role="note">
                {t("local_forgot_password_note")}
              </p>
            )}
          </>
  );

  const emptyAccountNote = (
          <>
            {balanceOk && lovelace === BigInt("0") && assets.length === 0 && accountIndex > 0 && (
              <div className="rounded-brand border border-border-soft bg-bg0 p-3 space-y-2 text-xs">
                <p className="text-text-dim">
                  {t("local_account_empty_note", { n: accountIndex })}
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setSwitchTo(0);
                    // The popup draws the switch form on Settings only; a
                    // button on Home that set the field and stayed put did
                    // nothing anyone could see.
                    if (layout === "popup") setPopupView("settings");
                  }}
                  className="rounded-brand-sm border border-border-soft px-3 py-1.5 text-text-hint hover:text-text-dim disabled:opacity-50"
                >
                  {t("local_account_back_zero")}
                </button>
              </div>
            )}
          </>
  );

  const switchForm = (
          <>
            {switchTo !== null && (
              <div className="rounded-brand border border-border-soft bg-bg0 p-3 space-y-2">
                <p className="text-xs text-text-hint">{t("local_account_switch_help")}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-xs">
                    <span className="text-text-hint">{t("local_account_label")}</span>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      value={switchTo}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        // A hardened index must be a whole number below 2^31.
                        // Clamping here rather than failing at derivation keeps
                        // the error where the person can see what they typed.
                        setSwitchTo(Number.isInteger(n) && n >= 0 && n < 2 ** 31 ? n : 0);
                      }}
                      className="w-20 rounded-brand-sm border border-border-soft bg-bg1 px-2 py-1 mono"
                    />
                  </label>
                  <input
                    className={`${inputCls} max-w-xs`}
                    type="password"
                    placeholder={t("local_password")}
                    autoComplete="current-password"
                    value={switchPw}
                    onChange={(e) => setSwitchPw(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void switchAccount();
                    }}
                  />
                  <button
                    className={primaryCls}
                    disabled={busy || !switchPw}
                    onClick={() => void switchAccount()}
                  >
                    {busy ? t("local_unlocking") : t("local_account_switch_cta")}
                  </button>
                  <button
                    className={btnCls}
                    onClick={() => {
                      setSwitchTo(null);
                      setSwitchPw("");
                    }}
                  >
                    {t("local_cancel")}
                  </button>
                </div>
              </div>
            )}
          </>
  );

  const balanceStatus = (
          <>
            {/* "Still reading" and "the read failed" are different facts about
                the reader's money, and the second one is alarming. Saying the
                alarming one during every ordinary wait is how it stops being
                heard. */}
            {balanceState === "loading" && (
              <p className="text-xs text-text-hint">{t("local_balance_loading")}</p>
            )}
            {balanceState === "failed" && (
              <p className="text-xs text-text-hint">{t("local_balance_unavailable")}</p>
            )}
            {balanceOk && balanceMayBePartial && (
              <p className="text-xs text-amber-brand">{t("local_balance_partial")}</p>
            )}
          </>
  );

  const accountRow = (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-brand-sm border border-border-soft px-2 py-0.5 text-text-hint">
                {t("local_account_n", { n: accountIndex })}
              </span>
              <span className="mono text-text-hint">m/1852&apos;/1815&apos;/{accountIndex}&apos;</span>
              {switchTo === null && (
                <button
                  className="text-text-hint underline hover:text-text-dim"
                  onClick={() => setSwitchTo(nextAccountIndex(accountIndex))}
                >
                  {t("local_account_switch")}
                </button>
              )}
            </div>
  );

  const securityCard = (
          <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-3">
            <label className="flex items-center gap-2 text-xs">
              <span className="text-text-hint">{t("local_autolock_label")}</span>
              <select
                className="rounded-brand border border-border-soft bg-bg1 px-2 py-1"
                value={lockMs}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setLockMs(v);
                  session.setTimeout(v);
                }}
              >
                {LOCK_TIMEOUT_OPTIONS_MS.map((ms) => (
                  <option key={ms} value={ms}>
                    {t("local_autolock_minutes", { n: ms / 60_000 })}
                  </option>
                ))}
                <option value={NEVER_LOCK_MS}>{t("local_autolock_never")}</option>
              </select>
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <input
                className={`${inputCls} max-w-xs`}
                type="password"
                aria-label={t("local_export_password")}
                placeholder={t("local_export_password")}
                value={exportPw}
                autoComplete="current-password"
                onChange={(e) => {
                  setExportPw(e.target.value);
                  setExportError(null);
                }}
              />
              <button className={btnCls} disabled={busy || !exportPw} onClick={() => void exportVault()}>
                {t(exporting ? "local_exporting" : "local_export_vault")}
              </button>
            </div>
            {exportError && (
              <p className="text-xs text-amber-brand" role="alert">
                {t(exportError, { defaultValue: exportError })}
              </p>
            )}
            <p className="text-xs text-text-hint">{t("local_export_note")}</p>

            <div className="space-y-2 border-t border-border-soft pt-3">
              <h4 className="text-xs font-medium">{t("local_change_password_title")}</h4>
              <p className="text-xs text-text-hint">
                {t("local_change_password_intro", { n: MIN_PASSWORD_LENGTH })}
              </p>
              <label className="block">
                <span className="text-xs text-text-hint">{t("local_change_password_current")}</span>
                <input
                  className={inputCls}
                  type="password"
                  value={oldPw}
                  autoComplete="current-password"
                  onChange={(e) => {
                    setOldPw(e.target.value);
                    setPwChangeError(null);
                    setPwChanged(false);
                  }}
                />
              </label>
              <label className="block">
                <span className="text-xs text-text-hint">{t("local_change_password_new")}</span>
                <input
                  className={inputCls}
                  type="password"
                  value={newPw}
                  autoComplete="new-password"
                  onChange={(e) => {
                    setNewPw(e.target.value);
                    setPwChanged(false);
                  }}
                />
              </label>
              <label className="block">
                <span className="text-xs text-text-hint">{t("local_change_password_again")}</span>
                <input
                  className={inputCls}
                  type="password"
                  value={newPw2}
                  autoComplete="new-password"
                  onChange={(e) => {
                    setNewPw2(e.target.value);
                    setPwChanged(false);
                  }}
                />
              </label>
              <PasswordHints first={newPw} second={newPw2} />
              {pwChangeError && (
                <p className="text-xs text-amber-brand" role="alert">
                  {t(pwChangeError, { defaultValue: pwChangeError })}
                </p>
              )}
              {pwChanged && (
                <p className="text-xs text-text-dim" role="status">
                  {t("local_change_password_done")}
                </p>
              )}
              {pwChanged && pwOthers.moved > 0 && (
                <p className="text-xs text-text-dim" role="status">
                  {t("local_change_password_others", { n: pwOthers.moved })}
                </p>
              )}
              {pwChanged && pwOthers.left > 0 && (
                <p className="text-xs text-amber-brand" role="alert">
                  {t("local_change_password_left", { n: pwOthers.left })}
                </p>
              )}
              <button
                className={btnCls}
                disabled={busy || !oldPw || newPw.length < MIN_PASSWORD_LENGTH || newPw !== newPw2}
                onClick={() => void changePassword()}
              >
                {busy ? t("local_saving") : t("local_change_password_cta")}
              </button>
            </div>

            <div className="space-y-2 border-t border-border-soft pt-3">
              <p className="text-xs text-amber-brand">{t("local_reveal_warning")}</p>
              {revealed ? (
                <div className="space-y-2">
                  <code className="mono block break-words text-xs">{revealed}</code>
                  <button className={btnCls} onClick={() => setRevealed(null)}>
                    {t("local_hide_phrase")}
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    className={`${inputCls} max-w-xs`}
                    type="password"
                    placeholder={t("local_password")}
                    value={pw}
                    onChange={(e) => setPw(e.target.value)}
                  />
                  <button className={btnCls} disabled={!pw} onClick={() => void revealPhrase()}>
                    {t("local_show_phrase")}
                  </button>
                </div>
              )}
            </div>
          </div>
  );

  // ── render: extension popup ───────────────────────────────────────────────
  //
  // Same state, same handlers, same gates as the page below — only the frame
  // differs: a fixed top bar, one screen at a time in the middle, a fixed tab
  // bar at the bottom. Every form a key passes through (create, confirm,
  // password, restore, account switch, reveal) is the shared piece above or the
  // same child component the page renders.

  if (layout === "popup") {
    const netName = (n: number) =>
      n === 1 ? t("network_mainnet") : n === 2 ? t("popup_net_preview") : t("popup_net_preprod");
    const openWallet = wallets.find((w) => w.id === activeId);
    const chosenId =
      activeId !== null && wallets.some((w) => w.id === activeId) ? activeId : (wallets[0]?.id ?? null);
    const chosen = wallets.find((w) => w.id === chosenId);
    // The badge names the wallet the screen is about: the open one, else the
    // one picked to unlock. The picker for a new wallet's network speaks only
    // while a new wallet is being made, or when there is none to name.
    const making = step === "words" || step === "confirm" || step === "restore" || step === "password";
    const headerNetwork: PhoenixNetwork = account
      ? account.network
      : !making && chosen
        ? (chosen.network as PhoenixNetwork)
        : network;
    const ready = Boolean(port && changeAddrHex);
    const openTab: WalletTab | null =
      popupView === "home" || popupView === "settings" ? null : popupView;

    // Collapsed to one line, never removed: the line above the buttons is the
    // warning, the body under "Learn more" is the whole of it.
    const riskNotice = (
      <details className="pw-notice">
        <summary className="pw-notice-summary">
          <span>{t("popup_risk_summary")}</span>
          <span className="pw-link">{t("popup_learn_more")}</span>
        </summary>
        <div className="pw-notice-body">
          {/* What this wallet is, for the first screen only: moved here from
              above the buttons, where four lines of it buried the two choices. */}
          {wallets.length === 0 && <p>{isExtensionContext() ? t("local_intro_ext") : t("local_intro")}</p>}
          {isExtensionContext() ? (
            <p>{t("local_risk_ext")}</p>
          ) : (
            <>
              <p>{t("local_risk_title")}</p>
              <p>{t("local_risk_body")}</p>
              <p>{t("local_risk_web")}</p>
            </>
          )}
          <p>{t("popup_footer")}</p>
        </div>
      </details>
    );

    // One compact row with short names that fit at 360px; what the choice
    // means sits on the line under it, in full, instead of inside an option
    // the select cuts off. Test networks say "no real value"; mainnet says
    // "real funds" — the two facts a newcomer must not get backwards.
    const networkPicker = (
      <div className="pw-setting">
        <label className="pw-setting-row">
          <span className="pw-setting-label">{t("popup_new_wallet_network")}</span>
          <select
            className="pw-select"
            value={network}
            onChange={(e) => setNetwork(Number(e.target.value) as PhoenixNetwork)}
          >
            <option value={0}>{t("popup_net_preprod")}</option>
            {offersPreview(network) && <option value={2}>{t("popup_net_preview")}</option>}
            <option value={1}>{t("network_mainnet")}</option>
          </select>
        </label>
        {network === 1 ? (
          <p className="pw-warn">{t("local_mainnet_warning")}</p>
        ) : (
          <p className="pw-setting-hint">{t("network_testnet_badge", { name: netName(network) })}</p>
        )}
      </div>
    );

    const createButtons = (
      <div className="pw-stack">
        <button className="pw-btn pw-btn-primary pw-btn-block" onClick={startCreate}>
          {t("local_create_cta")}
        </button>
        {PHRASE_RESTORE_OPEN ? (
          <button
            className="pw-btn pw-btn-block"
            onClick={() => {
              resetDraft();
              setStep("restore");
            }}
          >
            {t("local_restore_cta")}
          </button>
        ) : (
          <RestoreLockedNotice />
        )}
      </div>
    );

    const restoreFlow = step === "restore" || (step === "password" && restoreText !== "");
    const flowLabels = restoreFlow
      ? [t("popup_step_phrase"), t("popup_step_password")]
      : [t("popup_step_phrase"), t("popup_step_confirm"), t("popup_step_password")];
    const flowAt =
      step === "password" ? flowLabels.length - 1 : step === "confirm" ? 1 : 0;

    let body: ReactNode;
    if (step === "open" && account) {
      body = (
        <>
          {(popupView === "send" || popupView === "receive") && (
            <ScreenHeader
              title={popupView === "send" ? t("tab_send") : t("tab_receive")}
              onBack={() => setPopupView("home")}
            />
          )}
          {account.nonStandardAddresses && <NonStandardNotice network={account.network} />}
          {popupView === "receive" && <SnowDropNote />}
          {/* Mounted on every screen, Home included, so the unconfirmed-submit
              notice and the delegation records it keeps outlive a change of
              screen; see `layout` in WalletTabs. */}
          {port && changeAddrHex ? (
            <WalletTabs
              port={port}
              network={account.network}
              changeAddress={changeAddrHex}
              layout="popup"
              openTab={openTab}
            />
          ) : (
            openTab !== null && <p className="pw-muted">{t("local_tabs_preparing")}</p>
          )}

          {popupView === "home" && (
            <div className="pw-stack">
              <section className="pw-hero">
                <BalanceHero lovelace={lovelace} network={account.network} settled={balanceOk}>
                  {balanceStatus}
                </BalanceHero>
                <div className="pw-address">
                  <code className="mono pw-address-text" title={primaryAddress(account)}>
                    {primaryAddress(account)}
                  </code>
                  <CopyBtn value={primaryAddress(account)} />
                </div>
                <div className="pw-actions">
                  <ActionButton
                    icon="send"
                    label={t("tab_send")}
                    main
                    disabled={!ready}
                    onClick={() => setPopupView("send")}
                  />
                  <ActionButton
                    icon="receive"
                    label={t("tab_receive")}
                    disabled={!ready}
                    onClick={() => setPopupView("receive")}
                  />
                </div>
                {!ready && <p className="pw-muted">{t("local_tabs_preparing")}</p>}
              </section>
              {/* The header badge already names the network on every popup screen. */}
              {emptyAccountNote}
              {assets.length > 0 && (
                <section className="pw-card">
                  <h2 className="pw-section-title">{t("tokens_label")}</h2>
                  <AssetList assets={assets} badges />
                </section>
              )}
            </div>
          )}

          {popupView === "settings" && (
            <div className="pw-stack">
              <section className="pw-card">
                <h2 className="pw-section-title">{t("popup_settings_account")}</h2>
                {accountRow}
                {switchForm}
              </section>

              <section className="pw-card">
                <h2 className="pw-section-title">{t("popup_settings_wallets")}</h2>
                <ul className="pw-list">
                  {wallets.map((w) =>
                    removing === w.id && w.id !== activeId ? (
                      <li key={w.id} className="pw-list-row pw-remove-confirm">
                        <p className="pw-remove-warn">{t("popup_wallet_remove_warning", { name: w.label })}</p>
                        {removeAt.length === 0 ? (
                          // Step one: this wallet's own password. Without it there is
                          // no removal by this path. A forgotten password is what
                          // "Forgot password?" on the unlock screen is for: restoring
                          // the phrase replaces this entry's vault (see `save`), and
                          // the new password then removes it here.
                          <label className="pw-field">
                            <span className="pw-field-label">
                              {t("popup_wallet_remove_password", { name: w.label })}
                            </span>
                            <input
                              className="pw-input"
                              type="password"
                              value={removePw}
                              autoComplete="current-password"
                              onChange={(e) => {
                                setRemovePw(e.target.value);
                                setRemoveError(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") void checkRemovalPassword();
                              }}
                            />
                          </label>
                        ) : (
                          // Step two: three words of its phrase, the same check as after
                          // creating a wallet — proof the phrase is still at hand.
                          <div className="pw-stack">
                            <p className="pw-remove-warn">{t("popup_wallet_remove_words_intro")}</p>
                            {removeAt.map((wordIdx, i) => (
                              <label key={wordIdx} className="pw-field">
                                <span className="pw-field-label">{t("local_confirm_word", { n: wordIdx + 1 })}</span>
                                <input
                                  className="pw-input mono"
                                  value={removeVals[i] ?? ""}
                                  autoComplete="off"
                                  spellCheck={false}
                                  onChange={(e) => {
                                    const next = [...removeVals];
                                    next[i] = e.target.value;
                                    setRemoveVals(next);
                                    setRemoveError(null);
                                  }}
                                />
                              </label>
                            ))}
                          </div>
                        )}
                        {removeError && (
                          <p className="pw-warn" role="alert">
                            {t(removeError, { defaultValue: removeError })}
                          </p>
                        )}
                        <div className="pw-remove-actions">
                          <button className="pw-btn pw-btn-small" disabled={busy} onClick={() => resetRemoval()}>
                            {t("cancel")}
                          </button>
                          {removeAt.length === 0 ? (
                            <button
                              className="pw-btn pw-btn-small"
                              disabled={!removePw || busy}
                              onClick={() => void checkRemovalPassword()}
                            >
                              {t("popup_wallet_remove_next")}
                            </button>
                          ) : (
                            <button
                              className="pw-btn pw-btn-small pw-btn-danger"
                              disabled={busy || removeVals.some((v) => !v.trim())}
                              onClick={() => void removeWallet(w.id)}
                            >
                              {t("popup_wallet_remove_confirm")}
                            </button>
                          )}
                        </div>
                      </li>
                    ) : (
                      <li key={w.id} className="pw-list-row">
                        <div className="pw-list-main">
                          <span className="pw-list-title">{w.label}</span>
                          <span className="mono pw-list-sub">
                            {w.addressUnproven ? t("account_address_unproven") : w.firstAddress}
                          </span>
                        </div>
                        {w.id === activeId ? (
                          // A status, not a control: "Currently open", never a verb
                          // that reads as a button for the wallet already open.
                          <span className="pw-pill" aria-current="true">
                            {t("popup_wallet_current")}
                          </span>
                        ) : (
                          <>
                            <button
                              className="pw-btn pw-btn-small"
                              disabled={busy}
                              onClick={() => {
                                // Lock first: one wallet's keys leave memory before
                                // the next one's password is even asked for.
                                session.lock();
                                setActiveId(w.id);
                                setStep("unlock");
                              }}
                            >
                              {t("popup_wallet_switch")}
                            </button>
                            <button
                              className="pw-btn pw-btn-small"
                              aria-label={t("popup_wallet_remove_named", { name: w.label })}
                              disabled={busy}
                              onClick={() => resetRemoval(w.id)}
                            >
                              {t("popup_wallet_remove")}
                            </button>
                          </>
                        )}
                      </li>
                    ),
                  )}
                </ul>
              </section>

              {connectedSites && <ConnectedSitesCard sites={connectedSites} />}

              {appearance && <AppearanceCard appearance={appearance} />}

              <details className="pw-card pw-fold">
                <summary>
                  <h2 className="pw-section-title">{t("network_label")}</h2>
                  <NetworkBadge network={account.network} />
                </summary>
                <div className="pw-fold-body">
                  <p className="pw-muted">{t("popup_network_switch_hint")}</p>
                  <label className="flex items-center gap-2 text-xs">
                    <span className="text-text-hint">{t("popup_network_switch_label")}</span>
                    <select
                      className="rounded-brand border border-border-soft bg-bg1 px-2 py-1"
                      aria-label={t("popup_network_switch_label")}
                      value={switchNetTo ?? account.network}
                      onChange={(e) => {
                        setSwitchNetTo(Number(e.target.value) as PhoenixNetwork);
                        setSwitchNetErr(null);
                      }}
                    >
                      <option value={0}>{t("network_preprod")}</option>
                      {offersPreview(account.network) && <option value={2}>{t("network_preview")}</option>}
                      <option value={1}>{t("network_mainnet")}</option>
                    </select>
                  </label>
                  {(switchNetTo ?? account.network) === 1 && (
                    <p className="text-xs text-amber-brand">{t("local_mainnet_warning")}</p>
                  )}
                  <label className="flex items-center gap-2 text-xs">
                    <span className="text-text-hint">{t("popup_network_switch_password")}</span>
                    <input
                      type="password"
                      className="rounded-brand border border-border-soft bg-bg1 px-2 py-1"
                      aria-label={t("popup_network_switch_password")}
                      value={switchNetPw}
                      onChange={(e) => {
                        setSwitchNetPw(e.target.value);
                        setSwitchNetErr(null);
                      }}
                    />
                  </label>
                  <button
                    className="pw-btn pw-btn-small"
                    disabled={
                      busy || !switchNetPw || (switchNetTo ?? account.network) === account.network
                    }
                    onClick={() => void switchNetwork()}
                  >
                    {t("popup_network_switch_cta")}
                  </button>
                  {switchNetErr && (
                    <p className="pw-error-text" role="alert">
                      {switchNetErr}
                    </p>
                  )}
                </div>
              </details>

              {/* The security controls inside drop their own frame
                  (`.pw-fold-body > .rounded-brand` in popup.css). */}
              <details className="pw-card pw-fold">
                <summary>
                  <h2 className="pw-section-title">{t("popup_settings_security")}</h2>
                </summary>
                <div className="pw-fold-body">{securityCard}</div>
              </details>

              {/* Outside the folded cards: the risk text is always on screen here. */}
              <div className="pw-notice pw-notice-open">
                <div className="pw-notice-body">
                  {isExtensionContext() ? (
                    <p>{t("local_risk_ext")}</p>
                  ) : (
                    <>
                      <p>{t("local_risk_body")}</p>
                      <p>{t("local_risk_web")}</p>
                    </>
                  )}
                  <p>{t("popup_footer")}</p>
                </div>
              </div>
            </div>
          )}
        </>
      );
    } else if (step === "words" || step === "confirm" || step === "restore" || step === "password") {
      // `pw-flow`: the shared step cards lose their frame and their button
      // rows stack full width (popup.css) — the page's markup is unchanged.
      body = (
        <div className="pw-stack pw-flow">
          {(step !== "restore" || PHRASE_RESTORE_OPEN) && (
            <StepProgress labels={flowLabels} current={flowAt} />
          )}
          {step === "words" && (
            <SeedPhraseStep
              phrase={phrase}
              concealed={concealed}
              onReveal={() => setConcealed(false)}
              onNext={startConfirm}
              onCancel={() => {
                resetDraft();
                setStep("list");
              }}
            />
          )}
          {step === "confirm" && confirmCard}
          {step === "restore" && !PHRASE_RESTORE_OPEN && (
            <RestoreLockedCard olderRecord={forgotOlderRecord} onBack={() => setStep("list")} />
          )}
          {step === "restore" && PHRASE_RESTORE_OPEN && forgotNote}
          {step === "restore" && PHRASE_RESTORE_OPEN && (
            <RestoreForm
              value={restoreText}
              concealed={concealed}
              onReveal={() => setConcealed(false)}
              onChange={setRestoreText}
              onCancel={() => {
                resetDraft();
                setStep("list");
              }}
              onNext={() => setStep("password")}
            />
          )}
          {step === "password" && passwordCard}
        </div>
      );
    } else if (!listed) {
      // Nothing to decide yet: the saved wallets are still being read.
      body = <div className="pw-welcome" aria-busy="true" />;
    } else if (wallets.length === 0) {
      // A mark, a title, one line — then the decisions, grouped at the bottom
      // where the thumb is. The longer "what is this" text is the first
      // paragraph under "Learn more" (see `riskNotice`), not a wall above the
      // buttons.
      body = (
        <div className="pw-welcome">
          <div className="pw-welcome-hero">
            <PhoenixMark large />
            <h1 className="pw-welcome-title">{t("popup_welcome_title")}</h1>
            <p className="pw-welcome-tagline">{t("popup_welcome_tagline")}</p>
          </div>
          <div className="pw-welcome-actions">
            {riskNotice}
            {networkPicker}
            {createButtons}
            <p className="pw-fineprint">{t("popup_tagline")}</p>
          </div>
        </div>
      );
    } else {
      body = (
        <div className="pw-welcome">
          <div className="pw-welcome-hero">
            <PhoenixMark large />
            <h1 className="pw-welcome-title">{t("popup_welcome_back")}</h1>
            {/* One wallet: its name under the title. Several: the picker below. */}
            {wallets.length === 1 && chosen && (
              <p className="pw-welcome-tagline">
                {chosen.label} · {netName(chosen.network)}
              </p>
            )}
          </div>
          <div className="pw-welcome-actions">
          {wallets.length > 1 && (
            <label className="pw-field">
              <span className="pw-field-label">{t("popup_choose_wallet")}</span>
              <select
                className="pw-select"
                value={chosenId ?? ""}
                disabled={busy}
                onChange={(e) => {
                  setActiveId(e.target.value);
                  setPw("");
                }}
              >
                {wallets.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.label} · {netName(w.network)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <input
            className="pw-input pw-input-large"
            type="password"
            placeholder={t("local_password")}
            aria-label={t("local_password")}
            value={pw}
            autoComplete="current-password"
            onChange={(e) => setPw(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void unlock(chosenId);
            }}
          />
          <button
            className="pw-btn pw-btn-primary pw-btn-block"
            disabled={busy || !pw || !chosenId}
            onClick={() => void unlock(chosenId)}
          >
            {busy ? t("local_unlocking") : t("local_unlock_cta")}
          </button>
          {forgotLink}
          {riskNotice}
          {/* Not a warning, so not dressed as one: a quiet disclosure. */}
          <details className="pw-disclosure">
            <summary className="pw-disclosure-summary">
              <span>{t("popup_add_wallet")}</span>
            </summary>
            <div className="pw-disclosure-body pw-stack">
              {networkPicker}
              {createButtons}
            </div>
          </details>
          </div>
        </div>
      );
    }

    return (
      <div className="pw-app" onPointerDown={() => session.touch()} onKeyDownCapture={() => session.touch()}>
        <PopupHeader
          network={headerNetwork}
          title={account && openWallet ? openWallet.label : t("popup_title")}
          subtitle={account ? t("local_account_n", { n: accountIndex }) : undefined}
          onTitle={account ? () => setPopupView("settings") : undefined}
          onLock={account ? () => session.lock() : undefined}
        />
        <main className="pw-body">{body}</main>
        {step === "open" && account && <PopupTabBar view={popupView} onSelect={setPopupView} />}
      </div>
    );
  }

  // ── render ────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4" onPointerDown={() => session.touch()} onKeyDownCapture={() => session.touch()}>
      {/* The risk statement sits above every entry point, not below it. The web
          page and the extension get different sentences: the long one explains
          what the extension would have added, which is false (and half a
          popup tall) when the reader is already inside it. */}
      {isExtensionContext() ? (
        <p className="rounded-brand border border-amber-brand/40 bg-bg1 p-3 text-xs text-amber-brand">
          {t("local_risk_ext")}
        </p>
      ) : (
        <div className="rounded-brand border border-amber-brand/40 bg-bg1 p-5 space-y-2">
          <h3 className="text-sm font-medium text-amber-brand">{t("local_risk_title")}</h3>
          <p className="text-xs text-text-dim">{t("local_risk_body")}</p>
          <p className="text-xs text-text-dim">{t("local_risk_web")}</p>
        </div>
      )}

      {step === "list" && (
        <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-4">
          <p className="text-sm text-text-dim">
            {t(isExtensionContext() ? "local_intro_ext" : "local_intro")}
          </p>

          <label className="flex items-center gap-2 text-xs">
            <span className="text-text-hint">{t("network_label")}</span>
            <select
              className="rounded-brand border border-border-soft bg-bg1 px-2 py-1"
              value={network}
              onChange={(e) => setNetwork(Number(e.target.value) as PhoenixNetwork)}
            >
              <option value={0}>{t("network_preprod")}</option>
              {offersPreview(network) && <option value={2}>{t("network_preview")}</option>}
              <option value={1}>{t("network_mainnet")}</option>
            </select>
            {network === 1 && <span className="text-amber-brand">{t("local_mainnet_warning")}</span>}
          </label>

          {wallets.length === 0 ? (
            <p className="text-xs text-text-hint">{t("local_no_wallets")}</p>
          ) : (
            <ul className="space-y-2">
              {wallets.map((w) => (
                <li
                  key={w.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-brand-sm border border-border-soft px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm">{w.label}</div>
                    <div className="mono truncate text-xs text-text-hint">
                      {w.addressUnproven ? t("account_address_unproven") : w.firstAddress}
                    </div>
                  </div>
                  <button
                    className={btnCls}
                    onClick={() => {
                      setActiveId(w.id);
                      setPw("");
                      setStep("unlock");
                    }}
                  >
                    {t("local_unlock_cta")}
                  </button>
                  {droppable(w) && droppingCopy !== w.id && (
                    <button className={btnCls} disabled={busy} onClick={() => setDroppingCopy(w.id)}>
                      {t("account_copy_remove")}
                    </button>
                  )}
                  {droppable(w) && droppingCopy === w.id && (
                    <div className="w-full space-y-2">
                      <p className="text-xs text-text-dim">{t("account_copy_remove_note")}</p>
                      <div className="flex flex-wrap gap-2">
                        <button className={btnCls} disabled={busy} onClick={() => setDroppingCopy(null)}>
                          {t("account_copy_keep")}
                        </button>
                        <button className={btnCls} disabled={busy} onClick={() => void dropCopy(w.id)}>
                          {t("account_copy_remove_confirm")}
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-2">
            <button className={primaryCls} onClick={startCreate}>
              {t("local_create_cta")}
            </button>
            {PHRASE_RESTORE_OPEN && (
              <button
                className={btnCls}
                onClick={() => {
                  resetDraft();
                  setStep("restore");
                }}
              >
                {t("local_restore_cta")}
              </button>
            )}
          </div>
          {phoenixAccount?.backup && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <button className={btnCls} disabled={fetching} onClick={() => void restoreFromAccount()}>
                  {t("account_restore_cta")}
                </button>
                {fetching && (
                  <button className={btnCls} onClick={() => fetchRequest.current?.abort()}>
                    {t("local_cancel")}
                  </button>
                )}
              </div>
              <p className="text-xs text-text-hint" role="status">
                {fetching ? t("account_restore_waiting") : (accountRestore ?? t("account_restore_note"))}
              </p>
            </div>
          )}
          {!PHRASE_RESTORE_OPEN && <RestoreLockedNotice />}
          <SnowDropNote />
        </div>
      )}

      {step === "words" && (
        <SeedPhraseStep
          phrase={phrase}
          concealed={concealed}
          onReveal={() => setConcealed(false)}
          onNext={startConfirm}
          onCancel={() => {
            resetDraft();
            setStep("list");
          }}
        />
      )}

      {step === "confirm" && confirmCard}

      {step === "restore" && !PHRASE_RESTORE_OPEN && (
        <RestoreLockedCard olderRecord={forgotOlderRecord} onBack={() => setStep("list")} />
      )}
      {step === "restore" && PHRASE_RESTORE_OPEN && forgotNote}
      {step === "restore" && PHRASE_RESTORE_OPEN && (
        <RestoreForm
          value={restoreText}
          concealed={concealed}
          onReveal={() => setConcealed(false)}
          onChange={setRestoreText}
          onCancel={() => {
            resetDraft();
            setStep("list");
          }}
          onNext={() => setStep("password")}
        />
      )}

      {step === "password" && passwordCard}

      {step === "unlock" && (
        <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-4">
          <h3 className="text-sm font-medium">{t("local_unlock_title")}</h3>
          <input
            className={inputCls}
            type="password"
            aria-label={t("local_password")}
            value={pw}
            autoComplete="current-password"
            onChange={(e) => setPw(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void unlock();
            }}
          />
          <div className="flex gap-2">
            <button className={primaryCls} disabled={(busy && !phoneWaiting) || !pw} onClick={() => void unlock()}>
              {busy && !phoneWaiting ? t("local_unlocking") : t("local_unlock_cta")}
            </button>
            <button
              className={btnCls}
              onClick={() => {
                phoneRequest.current?.abort();
                setStep("list");
              }}
            >
              {t("local_cancel")}
            </button>
          </div>
          {phoenixAccount &&
            wallets.find((w) => w.id === activeId)?.didSlot?.did === phoenixAccount.did &&
            (phoneWaiting ? (
              <PhoneApproval shown={phoneShown} onCancel={() => phoneRequest.current?.abort()} />
            ) : (
              <div>
                <button className={btnCls} disabled={busy} onClick={() => void unlockWithDid()}>
                  {t("did_unlock_cta")}
                </button>
              </div>
            ))}
          {forgotLink}
        </div>
      )}

      {step === "open" && account && (
        <div className="space-y-4">
          {account.nonStandardAddresses && <NonStandardNotice network={account.network} />}
          <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium">{t("local_address")}</h3>
              <button className={btnCls} onClick={() => session.lock()}>
                {t("local_lock_cta")}
              </button>
            </div>
            {/* Which account this address belongs to, next to the address
                itself. Account 2's address looks exactly like account 0's, so
                the only thing separating "my receive address" from "someone
                else's account" here is this line. */}
            {accountRow}

            {/*
              An empty account looks exactly like a robbed one, and this is the
              screen where someone would conclude the second. The index is
              remembered, so a person who typed 7 out of curiosity lands there
              again on their next unlock and is met by 0 ADA — with nothing to
              distinguish it from loss but a grey chip sitting beside a
              derivation path. Say it plainly, and offer the one step back.
            */}
            {emptyAccountNote}
            {switchForm}
            <TestnetBadge network={account.network} />
            <div className="flex items-center gap-2">
              <code className="mono break-all text-xs">{primaryAddress(account)}</code>
              <CopyBtn value={primaryAddress(account)} />
            </div>
            <SnowDropNote />
            <BalanceView
              lovelace={lovelace}
              assets={assets}
              network={account.network}
              address={primaryAddress(account)}
              settled={balanceOk}
            />
            {balanceStatus}
          </div>

          {phoenixAccount &&
            wallets
              .filter((w) => w.id === activeId)
              .map((w) => (
                <PhoenixAccountCard
                  key={`${w.id} ${phoenixAccount.did}`}
                  backup={phoenixAccount.backup ? backupState(w, phoenixAccount.did) : null}
                  didUnlock={!w.didSlot ? "off" : w.didSlot.did === phoenixAccount.did ? "on" : "other"}
                  copyHeld={() => copyHeld(w)}
                  saveBackup={saveBackup}
                  enableDid={enableDid}
                  disableDid={disableDid}
                />
              ))}

          {/* Send / Receive / Staking / Governance / Connect, driven by the
              local keys instead of an extension. The network is passed, not
              offered: this account was derived for exactly one network, so the
              testnet picker the CIP-30 path needs would be a way to choose
              wrong here. Until the change address resolves, say the wallet is
              getting ready rather than showing a form that cannot build. */}
          {port && changeAddrHex ? (
            <WalletTabs port={port} network={account.network} changeAddress={changeAddrHex} />
          ) : (
            <p className="text-xs text-text-hint">{t("local_tabs_preparing")}</p>
          )}

          {securityCard}
        </div>
      )}
    </div>
  );
}

/**
 * What is wrong with a new password while it is being typed: too short, and
 * the two fields differ. One copy, used by the password step of create/restore
 * and by Change password in Settings.
 */
function PasswordHints({ first, second }: { first: string; second: string }) {
  const { t } = useTranslation("wallet");
  return (
    <>
      {first.length > 0 && first.length < MIN_PASSWORD_LENGTH && (
        <p className="text-xs text-amber-brand">
          {t("vault_password_too_short", { defaultValue: "vault_password_too_short" })}
        </p>
      )}
      {/* The save button is disabled while the two fields differ; say why, but only once
          the second field can no longer grow into the first (not while it is half typed),
          and not while the first is still empty — there is nothing yet to differ from. */}
      {first.length > 0 && second.length > 0 && !first.startsWith(second) && (
        <p className="text-xs text-amber-brand" data-testid="password-mismatch-hint">
          {t("local_password_mismatch")}
        </p>
      )}
    </>
  );
}

/** Why there is no Restore button, where the button would be. */
function RestoreLockedNotice() {
  const { t } = useTranslation("wallet");
  return (
    <div
      role="note"
      className="rounded-brand-sm border border-border-amber bg-amber-brand/10 p-3 space-y-1 text-left"
    >
      <p className="text-xs font-semibold text-amber-brand">{t("local_restore_locked_title")}</p>
      <p className="text-xs text-text-dim">{t("local_restore_locked_body")}</p>
    </div>
  );
}

/**
 * What "Forgot password?" answers while restoring is closed: the password
 * cannot be recovered, and the written phrase still reaches the funds elsewhere.
 *
 * `olderRecord`: saved before the derivation was corrected. About one of those in
 * 18,700 shows nothing in another wallet, and which one cannot be told without
 * the password, so all of them are told what an empty balance there means.
 */
function RestoreLockedCard({ olderRecord, onBack }: { olderRecord: boolean; onBack: () => void }) {
  const { t } = useTranslation("wallet");
  return (
    <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-3">
      <p className="text-sm">{t("local_forgot_password_locked_note")}</p>
      {olderRecord && (
        <p role="note" className="text-sm text-amber-brand">
          {t("local_forgot_password_older_note")}
        </p>
      )}
      <RestoreLockedNotice />
      <button className={btnCls} onClick={onBack}>
        {t("popup_back")}
      </button>
    </div>
  );
}

/**
 * This wallet's phrase opens other addresses elsewhere: move the funds out.
 * Where sending is blocked that advice cannot be followed, so say to wait.
 */
function NonStandardNotice({ network }: { network: PhoenixNetwork }) {
  const { t } = useTranslation("wallet");
  const blocked = mainnetSpendingBlocked(network);
  return (
    <div
      role="alert"
      className="rounded-brand-sm border border-border-amber bg-amber-brand/10 p-3 space-y-1"
    >
      <p className="text-xs font-semibold text-amber-brand">{blocked ? t("local_nonstandard_blocked_title") : t("local_nonstandard_title")}</p>
      <p className="text-xs text-text-dim">{blocked ? t("local_nonstandard_blocked_body") : t("local_nonstandard_body")}</p>
    </div>
  );
}

/** How much to send here: enough for Snow Drop, and no more. */
function SnowDropNote() {
  const { t } = useTranslation("wallet");
  return (
    <p role="note" className="text-xs text-amber-brand">
      {t("snow_drop_amount_note")}
    </p>
  );
}

/**
 * Restore form.
 *
 * The per-word feedback is the point. A phrase that fails as a whole tells
 * someone their money is gone; a phrase that says "word 7 is not a BIP-39
 * word, did you mean…" tells them they made a typo. Same data, opposite
 * experience, and the second one is the true description far more often.
 */
function RestoreForm({
  value,
  concealed,
  onReveal,
  onChange,
  onCancel,
  onNext,
}: {
  value: string;
  concealed: boolean;
  onReveal: () => void;
  onChange: (v: string) => void;
  onCancel: () => void;
  onNext: () => void;
}) {
  const { t } = useTranslation("wallet");
  const ref = useRef<HTMLTextAreaElement>(null);

  const words = normalizeMnemonic(value).split(" ").filter(Boolean);
  const bad = words.map((w, i) => ({ w, i })).filter(({ w }) => !isWordInList(w));
  const countOk = [12, 15, 18, 21, 24].includes(words.length);

  let checksumOk = false;
  if (countOk && bad.length === 0) {
    try {
      mnemonicToEntropyBytes(value);
      checksumOk = true;
    } catch {
      checksumOk = false;
    }
  }

  return (
    <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-3">
      <h3 className="text-sm font-medium">{t("local_restore_title")}</h3>
      <p className="text-xs text-text-dim">{t("local_restore_intro")}</p>
      {concealed && value.length > 0 ? (
        // Only when there is something to hide. Covering an empty box is friction
        // that teaches nothing.
        <div className="rounded-brand border border-border-soft bg-bg2 p-4 text-center space-y-2 h-28 flex flex-col justify-center">
          <p className="text-sm">{t("local_concealed_body")}</p>
          <button className={btnCls} onClick={onReveal}>
            {t("local_concealed_show")}
          </button>
        </div>
      ) : (
        <textarea
          ref={ref}
          className={`${inputCls} mono h-28`}
          value={value}
          autoComplete="off"
          spellCheck={false}
          placeholder={t("local_restore_placeholder")}
          onChange={(e) => onChange(e.target.value)}
        />
      )}

      <p className="text-xs text-text-hint">{t("local_restore_count", { n: words.length })}</p>

      {bad.length > 0 && (
        <ul className="space-y-1">
          {bad.slice(0, 4).map(({ w, i }) => (
            <li key={i} className="text-xs text-amber-brand">
              {t("local_restore_bad_word", { n: i + 1, word: w })}
              {suggestWords(w).length > 0 && (
                <span className="text-text-hint"> — {suggestWords(w).join(", ")}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {countOk && bad.length === 0 && !checksumOk && (
        <p className="text-xs text-amber-brand">{t("mnemonic_bad_checksum")}</p>
      )}

      <div className="flex gap-2">
        <button className={primaryCls} disabled={!checksumOk} onClick={onNext}>
          {t("local_words_next")}
        </button>
        <button className={btnCls} onClick={onCancel}>
          {t("local_cancel")}
        </button>
      </div>
    </div>
  );
}
