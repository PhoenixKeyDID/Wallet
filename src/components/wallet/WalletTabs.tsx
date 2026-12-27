"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PhoenixNetwork, WalletPort } from "@/lib/cardano";
import { SendPanel } from "./SendPanel";
import { ReceivePanel } from "./ReceivePanel";
import { StakingPanel } from "./StakingPanel";
import {
  voteDelegationExpiresAt,
  type SentDelegation,
  type SentVoteDelegation,
  type SentWithdrawal,
} from "./delegationFeedback";
import {
  clearSentVote,
  readLeftVote,
  readSentVote,
  rememberLeftVote,
  voteDelegationKey,
  writeSentVote,
  type StoredVoteDelegation,
} from "./voteDelegationStore";
import { sameVoteTarget } from "@/lib/cardano/governance";
import { GovernancePanel } from "./GovernancePanel";
import { ConnectPanel } from "./ConnectPanel";
import { HistoryPanel } from "./HistoryPanel";
import { UncertainSubmitNotice } from "./UncertainSubmitNotice";
import {
  accountKeyFrom,
  browserStore,
  clearLock,
  lockKey,
  readLock,
  writeLock,
} from "./uncertainStore";

type Tab = "send" | "receive" | "history" | "staking" | "governance" | "connect";

/** The feature screens, named for a host that drives the choice itself (the extension popup). */
export type WalletTab = Tab;

/** The vote delegation in flight, and one that just ran past its watch limit. */
type VoteSlot = { live: SentVoteDelegation | null; expired: SentVoteDelegation | null };

const voteSlotFrom = (stored: StoredVoteDelegation): VoteSlot =>
  stored.kind === "live"
    ? { live: stored.sent, expired: null }
    : stored.kind === "expired"
      ? { live: null, expired: stored.sent }
      : { live: null, expired: null };

const TABS: { id: Tab; labelKey: string; icon: string }[] = [
  { id: "send", labelKey: "tab_send", icon: "📤" },
  { id: "receive", labelKey: "tab_receive", icon: "📥" },
  { id: "history", labelKey: "tab_history", icon: "🧾" },
  { id: "staking", labelKey: "tab_staking", icon: "🥩" },
  { id: "governance", labelKey: "tab_governance", icon: "🗳️" },
  { id: "connect", labelKey: "tab_connect", icon: "🔗" },
];

/**
 * Where the network came from, and therefore whether it is knowable.
 *
 * `networkId` is CIP-30's answer, and CIP-30 answers `0` for EVERY testnet — it
 * genuinely cannot tell preprod from preview, so the picker below exists to ask
 * the person. `network` is the local-keystore answer: an account is bound to
 * one network when it is derived, so there is nothing to ask and showing the
 * picker would invite someone to select a network their keys are not on.
 *
 * Modelling this as a union rather than an optional flag is the point: it is
 * impossible to mount the tabs without saying which situation you are in.
 */
type NetworkSource =
  | { networkId: number; network?: never }
  | { network: PhoenixNetwork; networkId?: never };

/**
 * Feature tabs shown once a wallet is usable (Send / Receive / Staking /
 * Governance / Connect).
 *
 * Every panel below reads and signs through one `WalletPort`, so the same five
 * tabs serve a connected extension and a wallet whose keys this app is holding
 * itself. Nothing here knows which — that is the whole reason the port exists.
 * `WalletTabs` owns only the single source of truth for the resolved
 * `PhoenixNetwork`, so no panel re-implements the disambiguation above.
 */
export function WalletTabs({
  port,
  changeAddress,
  layout = "page",
  openTab = null,
  ...source
}: {
  port: WalletPort;
  changeAddress: string;
  /**
   * `"popup"`: the host draws its own navigation (the extension popup's bottom
   * bar and action buttons) and says which screen is open through `openTab`.
   * This component then draws no tab row of its own — but it is still mounted
   * the whole time, on the home screen too (`openTab` = `null`), because the
   * state it holds must outlive a change of screen: the unconfirmed-submit lock
   * and its notice, and the delegation and vote records the Staking and
   * Governance panels watch. Unmounting it to show a home screen would forget a
   * transaction whose fate is unknown, which is the one thing the lock exists
   * to remember.
   */
  layout?: "page" | "popup";
  /** Which screen is open in the popup layout; `null` shows none. Ignored on a page. */
  openTab?: Tab | null;
} & NetworkSource) {
  const { t } = useTranslation("wallet");
  // Default to Receive: after connecting, most people want to view or get an
  // address — not land on the money-sending form first.
  const [tab, setTab] = useState<Tab>("receive");
  // Persist the testnet pick so a remount doesn't silently snap back to Preprod
  // while the extension is on Preview (wrong-network confusion). The hook runs
  // unconditionally even when the network is already known — React requires it,
  // and an unread value is cheaper than a second component.
  const [testnetVariant, setTestnetVariant] = useState<PhoenixNetwork>(() => {
    if (typeof window === "undefined") return 0;
    const saved = window.localStorage.getItem("phoenix.testnetVariant");
    return saved === "2" ? 2 : 0;
  });
  /**
   * Connect is an extension-only screen, so a local wallet does not get the tab.
   *
   * It exists to bridge to the CIP-30 extension you already connected — its
   * text says exactly that — and it shows `changeAddress` under the heading
   * "the account a dApp would see". For a local wallet that address is on the
   * **internal** chain, which BIP-44 keeps unpublished precisely so it is not
   * handed to anyone; labelling it as the user's account and inviting them to
   * copy it links the whole change chain from outside. Two wrong things at
   * once, and neither is fixed by rewording, because the screen's job does not
   * exist in this mode.
   */
  const tabs = port.kind === "local" ? TABS.filter((tb) => tb.id !== "connect") : TABS;
  // A tab that has just disappeared must not stay selected.
  const pageTab: Tab = tabs.some((tb) => tb.id === tab) ? tab : "receive";
  // In the popup the host's choice wins, but only among the tabs this port
  // gets: a local wallet still never reaches Connect, whatever it is asked for.
  const activeTab: Tab | null =
    layout === "popup" ? (openTab !== null && tabs.some((tb) => tb.id === openTab) ? openTab : null) : pageTab;

  // `!== undefined` rather than `"network" in source`: both branches of the
  // union now *declare* `network` (one as `never`) so that passing both keys is
  // a type error, and `in` cannot discriminate on a key both branches declare.
  const known = source.network !== undefined;
  const network: PhoenixNetwork = known
    ? source.network
    : source.networkId === 1
      ? 1
      : testnetVariant;

  /**
   * A submit whose reply never came — held here, and also on disk.
   *
   * Here rather than in a panel because tabs render with `&&`: a panel holding
   * this in its own `useState` lost the hash the moment the reader left, and
   * the notice sends them to the History tab. Cross-panel for the same reason —
   * an unresolved submit means this wallet's UTxO set is unknown, so every
   * money screen is unsafe, not only the one that sent.
   *
   * On disk because moving it up one level moved the boundary rather than
   * removing it. React state still dies when the session idle-locks, which is
   * five minutes, which is the same order as the wait the notice asks for. See
   * `uncertainStore` for the whole argument.
   */
  const store = browserStore();
  // Not `changeAddress` — that rotates the moment the uncertain transaction's
  // own change output lands on it, which is the branch the warning is for.
  const accountKey = accountKeyFrom(changeAddress);
  const [uncertainHash, setUncertainHash] = useState<string | null>(() =>
    readLock(store, network, accountKey),
  );
  /**
   * Whether the hash on screen will still be there after a reload.
   *
   * `writeLock` reports this and the notice says it out loud. Dropping the
   * boolean would leave the wallet promising a durability it does not have in
   * the exact browsers where it does not have it — private mode, storage
   * disabled, quota full — and the reader would close the tab believing they
   * could come back to the number.
   */
  const [durable, setDurable] = useState(true);

  /**
   * Re-read when the wallet or chain changes under us — and ONLY then.
   *
   * The identity can change without unmounting; the testnet picker above is one
   * way. Without this, account A's warning stays on screen for account B.
   *
   * The `seen` ref is what makes this a second path rather than a duplicate of
   * the initialiser. Measured: while both read on mount, deleting either one
   * left every test green, because the other still did the job — two paths
   * covering each other is the same as neither being watched. Now the
   * initialiser owns mount and this owns changes.
   *
   * Splitting them is what makes each one *possible* to pin; it is not itself
   * evidence that either is pinned. That is a separate claim, it belongs to
   * whatever deletes this and runs the suite, and it does not belong in a
   * comment that would go on reading true after the check was removed.
   */
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const id = `${network}:${accountKey}`;
    if (seen.current === null) {
      seen.current = id; // mount: the initialiser already read it
      return;
    }
    if (seen.current === id) return;
    seen.current = id;
    setUncertainHash(readLock(store, network, accountKey));
    // `store` is a handle, not a value; re-running on it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [network, accountKey]);

  /**
   * The same wallet open in a second tab must not keep an armed Send button.
   *
   * `localStorage` is shared across tabs but React state is not, so without
   * this the tab that did not send never learns there is an unresolved submit —
   * and that is the tab most likely to be used for the retry, because the one
   * that sent is showing a warning. The event also fires when the key is
   * cleared elsewhere, so acknowledging in one tab releases both.
   */
  //
  // The same listener follows the sent vote delegation (`voteDelegationStore`,
  // further down): one sent in the other tab must hold the Abstain offer back
  // here too, and a record dropped there (landed, or ran out) must not linger
  // here. Only this account's record on this chain is followed, and a
  // wholesale clear (`e.key === null`) is not word that it landed — the copy
  // held here stays until it lands or runs out.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === voteDelegationKey(network, accountKey)) {
        setVoteSlot(voteSlotFrom(readSentVote(store, network, accountKey, Date.now())));
        return;
      }
      if (e.key !== null && e.key !== lockKey(network, accountKey)) return;
      const next = readLock(store, network, accountKey);
      // `e.key === null` is a wholesale `localStorage.clear()`, which is site
      // housekeeping — not a person saying they looked the transaction up. The
      // only thing allowed to take this warning down is the button that says
      // so, and "the data went away" must not be able to impersonate it.
      if (next === null && e.key === null) {
        // The warning stays, but it is no longer backed by anything: the copy
        // this tab is showing is now the only one. Saying so is the point of
        // the flag — leaving it `true` here is the same lie it exists to stop,
        // arriving by a different door.
        setDurable(false);
        return;
      }
      setUncertainHash(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [network, accountKey]);

  const rememberUncertain = (txHash: string) => {
    setDurable(writeLock(store, network, accountKey, txHash));
    setUncertainHash(txHash);
  };

  const acknowledgeUncertain = () => {
    clearLock(store, network, accountKey);
    setUncertainHash(null);
    setDurable(true);
  };

  /**
   * A stake delegation sent and not yet on chain. Here rather than in the
   * Staking panel because only the active tab is mounted: kept there, a trip to
   * History and back would drop the waiting line and bring back the stale "Not
   * delegated" — the screen that makes people pay for a second delegation.
   * It carries its own account and network, so it never shows under another.
   */
  const [sentDelegation, setSentDelegation] = useState<SentDelegation | null>(null);
  const clearSentDelegation = useCallback(() => setSentDelegation(null), []);

  /**
   * A reward withdrawal just sent. Here for the same reason as the delegation
   * above: the indexer keeps reporting the old reward balance after it lands,
   * and a trip to another tab and back must not bring the withdraw button back
   * with that balance on it. Released by the Staking tab when the
   * transaction's validity window has closed (`withdrawalWatch`, counted on
   * the monotonic clock, and ticked while the Staking tab stays open) — it
   * reads the clock on mount, so a record that outlives its window on another
   * tab goes the moment Staking opens. A read showing another balance opens the
   * door without dropping the record, so a lagging read of the old balance
   * afterwards still holds it. Only the record for that hash goes.
   *
   * Deliberately in memory only, unlike the vote delegation below: a reload,
   * the page locking, or a second browser tab starts without it, and while
   * the provider still reports the old balance that screen offers Withdraw
   * again. That is a confusing refusal, not a loss: the node rejects the
   * duplicate (a reward withdrawal must equal the whole balance when it lands,
   * and the first one already took it), so no funds move.
   */
  const [sentWithdrawal, setSentWithdrawal] = useState<SentWithdrawal | null>(null);
  const clearSentWithdrawal = useCallback(
    (txHash: string) => setSentWithdrawal((cur) => (cur !== null && cur.txHash === txHash ? null : cur)),
    [],
  );

  /**
   * A vote (DRep) delegation just sent and not yet on chain. Here, not in a
   * panel, because the Staking and Governance tabs are each mounted only while
   * active: an Abstain sent on Staking, or a DRep chosen on Governance, must
   * still be known to the Staking tab after a tab switch — otherwise it brings
   * back "this account has no DRep", offers Abstain again, and signs a second
   * vote delegation that costs a fee and overwrites the choice already made.
   * Read by BOTH tabs: the Governance tab shows its waiting line from this
   * same record, so an Abstain sent on Staking is not met there by a bare
   * "None", and its own choice is still marked after a trip away and back.
   */
  //
  // Also on disk (`voteDelegationStore`): the local wallet locks when the page
  // is hidden, which unmounts this component, and a reload does the same —
  // both inside the minute or two the waiting line asks the reader to wait.
  // `expired` is a record dropped because it ran past its watch limit, held
  // for the render so the tabs can say so instead of silently forgetting it.
  const [voteSlot, setVoteSlot] = useState<VoteSlot>(() =>
    voteSlotFrom(readSentVote(store, network, accountKey, Date.now())),
  );
  const sentVoteDelegation = voteSlot.live;
  const liveVoteRef = useRef(voteSlot.live);
  liveVoteRef.current = voteSlot.live;

  const rememberVoteDelegation = useCallback(
    (sent: SentVoteDelegation) => {
      // A failed write keeps the in-memory copy, which is what there was
      // before this was persisted; nothing on screen promises durability.
      // The hash is held lower-case, as the store and the indexer hold it.
      const record: SentVoteDelegation = { ...sent, txHash: sent.txHash.toLowerCase() };
      // Sending back the choice this account last moved away from (X → Y
      // landed, then X): marked, so no account read inside the first ten
      // minutes ends it — a lagging instance still shows X
      // (`voteDelegationLanded`). Inside that window only the hash does.
      const left = readLeftVote(store, sent.network, accountKey, sent.sentAt);
      if (left !== null && sent.target !== undefined && sameVoteTarget(left, sent.target)) record.resend = true;
      writeSentVote(store, accountKey, record);
      setVoteSlot({ live: record, expired: null });
    },
    // `store` is a handle, not a value (see the uncertain-submit effects).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accountKey],
  );
  /**
   * Either tab found the sent transaction in a block, and a fresh account read
   * already shows a vote delegation (`lookUpVoteTx`): nothing left to wait for,
   * on either tab. Only the record for that hash is dropped — a newer one sent
   * meanwhile stays.
   */
  const clearLandedVoteDelegation = useCallback(
    (txHash: string) => {
      const live = liveVoteRef.current;
      if (live === null || live.txHash !== txHash) return;
      // The account held `drepBefore` until this landed: a later send of it is
      // a send-back (`rememberVoteDelegation`). Kept for X → X too — X was
      // held, which is all a lagging read needs to show it.
      if (typeof live.drepBefore === "string") {
        rememberLeftVote(store, live.network, accountKey, live.drepBefore, Date.now());
      }
      clearSentVote(store, live.network, accountKey, txHash);
      setVoteSlot((cur) => (cur.live !== null && cur.live.txHash === txHash ? { live: null, expired: null } : cur));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accountKey],
  );

  // Re-read the stored record when the account or chain changes under us —
  // the same split as the uncertain-submit lock: the initialiser owns mount.
  const seenVote = useRef<string | null>(null);
  useEffect(() => {
    const id = `${network}:${accountKey}`;
    if (seenVote.current === null || seenVote.current === id) {
      seenVote.current = id;
      return;
    }
    seenVote.current = id;
    setVoteSlot(voteSlotFrom(readSentVote(store, network, accountKey, Date.now())));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [network, accountKey]);

  // The record ends when its transaction can no longer land, whether or not a
  // tab is mounted to notice: drop it from disk and say it ran out.
  //
  // No send-back memory is written here (`rememberLeftVote`): an expiry cannot
  // tell "never landed" from "landed but no read ever showed it". In the
  // second case — every read lagging for the whole watch — a later send of
  // `drepBefore` is not marked `resend`, and a lagging read of it can end that
  // record early, as before send-backs were marked.
  useEffect(() => {
    const live = voteSlot.live;
    if (live === null) return;
    const timer = setTimeout(
      () => {
        clearSentVote(store, live.network, accountKey, live.txHash);
        setVoteSlot((cur) => (cur.live === live ? { live: null, expired: live } : cur));
      },
      Math.max(0, voteDelegationExpiresAt(live) - Date.now()),
    );
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voteSlot.live, accountKey]);

  const panelProps = { port, network, changeAddress };
  const moneyProps = { ...panelProps, uncertainHash, onUncertain: rememberUncertain };

  return (
    <div className="space-y-4">
      {/* Network picker — only when the network is genuinely ambiguous */}
      {!known && network !== 1 && (
        <div className="flex items-center gap-2 text-xs">
          <span className="text-text-hint">{t("network_label")}</span>
          <select
            value={testnetVariant}
            onChange={(e) => {
              const v = Number(e.target.value) as PhoenixNetwork;
              setTestnetVariant(v);
              if (typeof window !== "undefined") window.localStorage.setItem("phoenix.testnetVariant", String(v));
            }}
            className="rounded-brand border border-border-soft bg-bg1 px-2 py-1"
          >
            <option value={0}>{t("network_preprod")}</option>
            <option value={2}>{t("network_preview")}</option>
          </select>
          <span className="text-text-hint">— {t("network_match_hint")}</span>
        </div>
      )}

      {/* Tab bar — the popup draws its own navigation instead */}
      {layout === "page" && (
      <div className="flex gap-1 overflow-x-auto rounded-brand border border-border-soft bg-bg1 p-1">
        {tabs.map((tb) => {
          const active = tb.id === activeTab;
          return (
            <button
              key={tb.id}
              type="button"
              onClick={() => setTab(tb.id)}
              className={
                "flex-1 min-w-[4.5rem] rounded-brand px-2 py-2 text-xs font-medium transition " +
                (active ? "bg-bg2 text-text" : "text-text-hint hover:bg-bg2")
              }
            >
              <span className="block text-base leading-none mb-1" aria-hidden>
                {tb.icon}
              </span>
              {t(tb.labelKey)}
            </button>
          );
        })}
      </div>
      )}

      {/*
        Above the tab content, and outside every `&&` below, so switching tabs
        cannot unmount it. This is the notice's whole point: it survives the
        trip to the History tab that its own body asks the reader to make.
      */}
      {uncertainHash !== null && (
        <UncertainSubmitNotice
          txHash={uncertainHash}
          durable={durable}
          onAcknowledge={acknowledgeUncertain}
        />
      )}

      {activeTab === "send" && <SendPanel {...moneyProps} />}
      {activeTab === "receive" && <ReceivePanel {...panelProps} showOnOpen={layout === "popup"} />}
      {activeTab === "history" && <HistoryPanel {...panelProps} />}
      {activeTab === "staking" && (
        <StakingPanel
          {...moneyProps}
          sentDelegation={sentDelegation}
          onDelegationSent={setSentDelegation}
          onDelegationSettled={clearSentDelegation}
          sentWithdrawal={sentWithdrawal}
          onWithdrawalSent={setSentWithdrawal}
          onWithdrawalSettled={clearSentWithdrawal}
          sentVoteDelegation={sentVoteDelegation}
          expiredVoteDelegation={voteSlot.expired}
          onVoteDelegationSent={rememberVoteDelegation}
          onVoteDelegationLanded={clearLandedVoteDelegation}
        />
      )}
      {activeTab === "governance" && (
        <GovernancePanel
          {...moneyProps}
          sentVoteDelegation={sentVoteDelegation}
          expiredVoteDelegation={voteSlot.expired}
          onVoteDelegationSent={rememberVoteDelegation}
          onVoteDelegationLanded={clearLandedVoteDelegation}
        />
      )}
      {activeTab === "connect" && <ConnectPanel network={network} changeAddress={changeAddress} />}
    </div>
  );
}
