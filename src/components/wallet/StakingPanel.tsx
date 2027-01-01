"use client";

import "../../lib/node-globals";
import { useEffect, useRef, useState } from "react";
import { Buffer } from "buffer";
import { useTranslation } from "react-i18next";
import { utils as tyUtils, types as tyTypes } from "@stricahq/typhonjs";
import { toastApiError, toastError, toastSuccess } from "@/lib/toast";
import {
  ConfirmGate,
  ChallengedValue,
  tailChallenge,
  CHALLENGE_LEN,
} from "@/components/wallet/ConfirmGate";
import { reportSignError } from "@/components/wallet/signError";
import type { UncertainLock } from "@/components/wallet/UncertainSubmitNotice";
import { SignHint } from "@/components/wallet/SignHint";
import {
  type WalletPort,
  type PhoenixNetwork,
  type BuiltTx,
  fetchProtocolParams,
  fetchTxSeen,
  formatAda,
} from "@/lib/cardano";
import {
  searchPools,
  getStakeAccountState,
  buildDelegation,
  buildWithdrawal,
  rewardAddressFromHex,
  type PoolSummary,
  type StakeAccountState,
} from "@/lib/cardano/staking";
import { DREP_ALWAYS_ABSTAIN, buildVoteDelegation } from "@/lib/cardano/governance";
import { mainnetSpendingBlocked } from "@/lib/cardano/mainnetGate";
import { fetchExpiryTip } from "./expiryTip";
import { chainReadError } from "./chainReadError";
import { MainnetBlocked } from "./MainnetBlocked";
import {
  DELEGATION_WATCH_LIMIT_MS,
  VOTE_DELEGATION_TTL_SLOTS,
  clockTime,
  delegationWatch,
  lookUpVoteTx,
  voteDelegationConfirmed,
  voteDelegationExpiresAt,
  voteDelegationLanded,
  voteDelegationPending,
  voteDelegationWatch,
  withdrawalTxAnswered,
  withdrawalWatch,
  type SentDelegation,
  type SentVoteDelegation,
  type SentWithdrawal,
  type WithdrawalTxAnswer,
} from "@/components/wallet/delegationFeedback";

/**
 * Held by the parent, above the tab switch: this panel unmounts whenever
 * another tab is opened, and the waiting line must still be there on return.
 */
export type DelegationSentProps = {
  sentDelegation: SentDelegation | null;
  onDelegationSent: (sent: SentDelegation) => void;
  onDelegationSettled: () => void;
  /**
   * A reward withdrawal just sent, held by the parent so a tab switch does not
   * bring the withdraw button back while the indexer still reports the old
   * balance (`withdrawalWatch`). `onWithdrawalSettled(txHash)` lets it go once
   * its validity window closes; a read showing another balance only opens the
   * door, so a lagging read of the old balance after that is still known stale.
   */
  sentWithdrawal: SentWithdrawal | null;
  onWithdrawalSent: (sent: SentWithdrawal) => void;
  onWithdrawalSettled: (txHash: string) => void;
  /**
   * A vote (DRep) delegation just sent — from here, or from the Governance tab.
   * Held by the parent, above the tab switch, so this panel offering "Choose
   * Abstain" cannot forget that one is already in flight (which would charge a
   * second fee) or overwrite a DRep choice the Governance tab just made.
   */
  sentVoteDelegation: SentVoteDelegation | null;
  onVoteDelegationSent: (sent: SentVoteDelegation) => void;
  /**
   * The sent vote-delegation transaction was found in a block: the parent
   * drops the record (for that hash only), which clears the waiting line here
   * and on the Governance tab.
   */
  onVoteDelegationLanded: (txHash: string) => void;
  /**
   * A vote delegation that ran past its watch limit without the chain showing
   * it (the parent drops it then). Said once, so the reader knows the choice
   * did not happen and may be made again. Optional: absent means none.
   */
  expiredVoteDelegation?: SentVoteDelegation | null;
};

/** How often the account is re-read while a delegation waits to be recorded. */
const PENDING_POLL_MS = 20_000;

// The account-read counter behind `AccountRead.seq`: module scope, so the
// count keeps growing across the panel unmounting on a tab switch. A
// withdrawal record held by the parent compares its send's count against the
// next mount's reads; a per-mount counter would reset and read the fresh
// reads as predating the send.
let accountReadSeqCounter = 0;

/** One account read: `seq` orders it among this mount's reads, `at` is the wall clock when it started. */
type AccountRead = { seq: number; at: number };

type PoolReview = { pool: PoolSummary; needsRegistration: boolean; built: BuiltTx };
type WithdrawReview = { amount: bigint; built: BuiltTx };
type AbstainReview = { built: BuiltTx };

/**
 * Search pools, delegate, and withdraw rewards via the connected CIP-30
 * wallet. Two-step everywhere a certificate/withdrawal gets signed: Review
 * (unsigned tx assembled, plain-language summary) → Confirm (sign + submit).
 *
 * Single-pool only — see the MULTI-POOL note in the build report for why
 * Lace-style multi-pool delegation needs multiple stake keys, which a single
 * connected CIP-30 account cannot express for keys it doesn't hold.
 *
 * Beta: same unaudited caveat as `SendForm`. Uses the stake key the
 * connected wallet reports via `getRewardAddresses()[0]` — never an invented key.
 */
function StakingPanelInner({
  port,
  network,
  changeAddress,
  uncertainHash,
  onUncertain,
  sentDelegation,
  onDelegationSent,
  onDelegationSettled,
  sentWithdrawal,
  onWithdrawalSent,
  onWithdrawalSettled,
  sentVoteDelegation,
  onVoteDelegationSent,
  onVoteDelegationLanded,
  expiredVoteDelegation = null,
}: {
  port: WalletPort;
  network: PhoenixNetwork;
  changeAddress: string;
} & UncertainLock &
  DelegationSentProps) {
  const { t } = useTranslation("wallet");

  const [rewardAddressHex, setRewardAddressHex] = useState<string | null>(null);
  const [rewardAddressBech32, setRewardAddressBech32] = useState<string | null>(null);
  const [accountState, setAccountState] = useState<StakeAccountState | null>(null);
  // When the read behind `accountState` was STARTED (taken before the request).
  // A read only says something about a vote delegation sent before it began:
  // one started earlier can show the very DRep a later record targets without
  // that record having landed (see `voteLandedByRead`).
  const [accountReadAt, setAccountReadAt] = useState<number | null>(null);
  // The counter of the read behind `accountState` (see `startRead`): what the
  // sent-withdrawal watch counts "a read started after the send" by, so a wall
  // clock stepped back cannot make a later read read as earlier.
  const [accountReadSeq, setAccountReadSeq] = useState<number | null>(null);
  // The network the read above belongs to. The picker can switch without this
  // panel remounting, and the load effect below clears the old answer only
  // after the first render on the new network. Preprod and preview give one key
  // the same stake_test1 address, so in that render the watches below would
  // judge this network's records by the other network's balance. Cleared
  // during render. Since a withdrawal record outlives a read of another balance
  // (`withdrawalWatch`), that one render can no longer release it; the reset is
  // kept so no render ever pairs a network with another network's answer, and
  // no test pins it (the in-between render is not observable through `act`).
  const [accountNetwork, setAccountNetwork] = useState(network);
  if (accountNetwork !== network) {
    setAccountNetwork(network);
    setAccountState(null);
    setAccountReadAt(null);
    setAccountReadSeq(null);
  }
  const [loadingAccount, setLoadingAccount] = useState(true);
  // Distinguish "couldn't read stake status" from a genuine "not delegated / 0
  // rewards" — an indexer hiccup must not masquerade as lost stake.
  const [loadError, setLoadError] = useState(false);
  // The last timed re-read (while a delegation or vote delegation is in
  // flight, or a sent withdrawal is held) failed. Kept apart from `loadError`: the screen keeps the last
  // good read and its waiting line, and says that read may be stale, rather
  // than swallowing the failure or replacing the screen with an error box.
  const [rereadFailed, setRereadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const netLabel = network === 1 ? t("net_mainnet") : network === 2 ? t("net_preview") : t("net_preprod");

  const [query, setQuery] = useState("");
  const [pools, setPools] = useState<PoolSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);

  const [poolReview, setPoolReview] = useState<PoolReview | null>(null);
  const [withdrawReview, setWithdrawReview] = useState<WithdrawReview | null>(null);
  const [abstainReview, setAbstainReview] = useState<AbstainReview | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  // A sent delegation is kept until the chain shows it, so the screen says
  // "waiting" instead of the stale "Not delegated". `now` moves with the poll,
  // which is what lets "waiting" turn into "not seen" when it has gone on too long.
  const [now, setNow] = useState(() => Date.now());
  // The monotonic twin of `now`, for the sent-withdrawal window below: a wall
  // clock stepped back after the send must not hold the door for the length
  // of the step. `performance.now()` never steps back.
  const [nowMono, setNowMono] = useState(() => performance.now());
  const watch = delegationWatch(
    sentDelegation,
    rewardAddressBech32,
    network,
    accountState?.delegatedPoolId,
    now,
  );

  // When the read now on screen was started. Several reads overlap — the
  // timed re-read, the read after a signature, the vote look-ups — and the
  // network answers them in any order: a read made right after a withdrawal
  // can come back after a later one has shown the balance gone and released
  // the hold, and laying its old balance over that offers the same withdrawal
  // again. An answer to a read started before the one on screen is dropped.
  //
  // "Before" is counted, not timed: `seq` grows by one per read started, on a
  // counter at module scope, so it also survives this panel unmounting on a
  // tab switch — a withdrawal record held by the parent must still tell the
  // next mount's reads from ones that predate the send. Ordered by
  // `Date.now()`, a clock stepped back (NTP, a laptop waking, the user)
  // dropped every read made after the step until the clock caught up.
  const startRead = (): AccountRead => ({ seq: ++accountReadSeqCounter, at: Date.now() });
  const appliedReadSeqRef = useRef(0);
  const applyAccountRead = (state: StakeAccountState, read: AccountRead): boolean => {
    if (read.seq < appliedReadSeqRef.current) return false;
    appliedReadSeqRef.current = read.seq;
    setAccountState(state);
    setAccountReadAt(read.at);
    setAccountReadSeq(read.seq);
    return true;
  };

  // Read the wallet's own reward address + its on-chain state once on mount.
  // `getRewardAddresses()` is the only source of a stake key here — a wallet
  // this page did not derive can only sign for the key it reports.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingAccount(true);
      // The account read belongs to the network it was read on. Kept across a
      // switch of the network picker, the old network's answer would enable
      // Delegate and decide `needsRegistration` for the new one — a
      // registration the node rejects, or a 2 ADA deposit that is not real.
      // Until the new network answers there is no answer; and a late answer
      // from the old network is dropped by `cancelled` below.
      setAccountState(null);
      setLoadError(false);
      setRereadFailed(false);
      try {
        const hex = await port.getRewardAddressHex();
        const bech32Addr = rewardAddressFromHex(hex).getBech32();
        if (cancelled) return;
        setRewardAddressHex(hex);
        setRewardAddressBech32(bech32Addr);
        const read = startRead();
        const state = await getStakeAccountState(network, bech32Addr);
        if (!cancelled) applyAccountRead(state, read);
      } catch (err) {
        if (!cancelled) {
          setLoadError(true);
          toastApiError(chainReadError(err, t));
        }
      } finally {
        if (!cancelled) setLoadingAccount(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [port, network, reloadKey]);

  // The network on screen now. `refreshAccountState` runs after a signature,
  // from a closure made before it — the network picker can have moved while
  // the signer was open, and the old network's answer must not land on the
  // new network's screen (it would enable Withdraw with rewards that are not
  // there). Compared after the read, and the stale answer is dropped.
  const networkRef = useRef(network);
  networkRef.current = network;

  const refreshAccountState = async () => {
    if (!rewardAddressBech32) return;
    const readOn = network;
    try {
      const read = startRead();
      const state = await getStakeAccountState(readOn, rewardAddressBech32);
      if (networkRef.current !== readOn) return; // switched while reading: not this screen's answer
      if (!applyAccountRead(state, read)) return;
      setLoadError(false);
      setRereadFailed(false);
    } catch (err) {
      if (networkRef.current !== readOn) return;
      setLoadError(true);
      toastApiError(chainReadError(err, t));
    }
  };

  // A review built on one network must not stay signable on another, and a
  // pool list searched on one is not the other's. Cleared on a switch of the
  // network picker, with the confirm tick that went with the review.
  useEffect(() => {
    setAbstainReview(null);
    setWithdrawReview(null);
    setPoolReview(null);
    setChecked(false);
    setPools([]);
    setSearched(false);
  }, [network]);

  // The chain shows it: nothing left to wait for.
  useEffect(() => {
    if (watch.kind === "settled") onDelegationSettled();
    // The callback is the parent's setter wrapper; re-running on its identity
    // would add nothing the kind does not already say.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watch.kind]);

  // Re-read the account while the delegation can still land: through "pending"
  // and on through "unseen", so a late block clears the warning by itself, and
  // stop once its validity window has surely closed. A failed read leaves the
  // line up, which is true: it is still waiting. A read that works after a
  // failed one clears the error box.
  const waiting =
    (watch.kind === "pending" || watch.kind === "unseen") &&
    sentDelegation !== null &&
    now - sentDelegation.sentAt < DELEGATION_WATCH_LIMIT_MS;

  // A reward withdrawal just sent from this account. The indexer reports the
  // old balance until it catches up, so while the record is held the withdraw
  // door shows a waiting line instead of a second withdraw button; the same
  // re-read below brings the new balance. A read started after the send that
  // shows any other balance than what was withdrawn opens the door, but the
  // record stays until its validity window closes: an indexer instance that
  // has not caught up can still answer with the old amount, and that answer
  // must hold the door again, not offer the same withdrawal a second time.
  // The transaction is also looked up by hash: found in a block, every read of
  // the old amount is stale; not in a block past `DELEGATION_UNSEEN_MS`, it was
  // most likely dropped, and the door is offered again with a line saying so.
  const [withdrawalTx, setWithdrawalTx] = useState<WithdrawalTxAnswer | null>(null);
  const withdrawal = withdrawalWatch(
    sentWithdrawal,
    rewardAddressBech32,
    network,
    accountState?.rewardsAvailable,
    accountReadSeq,
    withdrawalTx,
    nowMono,
  );
  useEffect(() => {
    if (withdrawal === "released" && sentWithdrawal !== null) onWithdrawalSettled(sentWithdrawal.txHash);
    // The record and callback are the parent's; the watch's answer is what moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [withdrawal]);

  const withdrawalWatched = withdrawal === "held" || withdrawal === "unseen";
  const rereading = waiting || withdrawalWatched;

  // In `open` nothing else moves the clock: the re-read above runs only while
  // the record is held or unseen, so without this the record could never
  // reach `released` while the panel stays open, and the parent would carry it
  // until the next mount. Ticks the monotonic clock only; the balance is
  // already the real one on screen.
  useEffect(() => {
    if (withdrawal !== "open") return;
    const timer = setInterval(() => setNowMono(performance.now()), PENDING_POLL_MS);
    return () => clearInterval(timer);
  }, [withdrawal]);

  // The look-up by hash, on the same period as the re-read, and once as soon
  // as the watch starts. Only a definite answer is kept: a failed look-up is
  // "not known", and must not turn into "not in a block" (`withdrawalTxAnswered`).
  const withdrawalTxRef = useRef(sentWithdrawal);
  withdrawalTxRef.current = sentWithdrawal;
  useEffect(() => {
    if (!withdrawalWatched) return;
    let cancelled = false;
    const lookUp = () => {
      const sent = withdrawalTxRef.current;
      if (sent === null) return;
      const askedAt = performance.now();
      fetchTxSeen(sent.network, sent.txHash).then(
        (seen) => {
          if (!cancelled) setWithdrawalTx((cur) => withdrawalTxAnswered(cur, sent.txHash, seen, askedAt));
        },
        () => {},
      );
    };
    lookUp();
    const timer = setInterval(lookUp, PENDING_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [withdrawalWatched, sentWithdrawal?.txHash]);
  useEffect(() => {
    if (!rereading || !rewardAddressBech32) return;
    let cancelled = false;
    const timer = setInterval(() => {
      const read = startRead();
      setNow(read.at);
      setNowMono(performance.now());
      getStakeAccountState(network, rewardAddressBech32)
        .then((state) => {
          if (cancelled) return;
          if (!applyAccountRead(state, read)) return;
          setLoadError(false);
          setRereadFailed(false);
        })
        .catch(() => {
          if (!cancelled) setRereadFailed(true);
        });
    }, PENDING_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [rereading, network, rewardAddressBech32]);

  // A vote delegation (Abstain here, or any choice on the Governance tab) is
  // in flight and the chain has not shown it yet. Held by the parent, so it
  // survives this panel unmounting on a tab switch. While it holds, the Abstain
  // offer is suppressed and the account is re-read on a timer, until the chain
  // shows a vote delegation or the transaction's validity window has closed
  // (`VOTE_DELEGATION_WATCH_LIMIT_MS`, derived from the TTL the build uses).
  // Past `DELEGATION_UNSEEN_MS` the waiting line turns into "not seen": it most
  // likely did not get in, but can still land until the window closes, so the
  // offer stays suppressed and the re-read goes on. An account whose read failed
  // (`accountState` null) counts as "chain shows none" — the line must outlive
  // a failed read, or the next press sends a second one.
  const voteWatch = voteDelegationWatch(sentVoteDelegation, rewardAddressBech32, network, now);
  const voteInFlight = voteWatch.kind !== "none" && accountState?.delegatedDRep == null;
  // The look-up by hash below runs for as long as a record is watched, not
  // only while the account shows no DRep (`voteInFlight`). With a DRep on the
  // account, nothing else is left to end the record once a fresh read has
  // answered: a send-back (X → Y landed, then X: `SentVoteDelegation.resend`)
  // is ended by its hash for its first ten minutes and by a read showing the
  // sent choice after that (`voteDelegationLanded`, the fallback for a
  // `/tx_status` that is down), and a fresh read from a lagging instance that
  // still shows X for a record X → Y turns the one-off re-read below off with
  // no timer behind it. Nothing waiting is shown for either, since the account
  // has a DRep.
  const voteLookUp = voteWatch.kind !== "none";
  // A failed re-read is about a record this panel is waiting on (a delegation,
  // a withdrawal, a vote delegation). When the last one goes — landed, expired,
  // dropped in another tab — the flag goes with it: kept, the next wait opened
  // with the "re-read failed" line already up, before any read of the new
  // record had failed, and it stayed until that read answered.
  useEffect(() => {
    if (waiting || withdrawalWatched || voteWatch.kind !== "none") return;
    setRereadFailed(false);
    // Each term is the watch state the flag-setting reads above key on; the
    // flag itself is the only thing moved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, withdrawalWatched, voteWatch.kind]);
  // The account read itself shows the choice that was sent, in place of the
  // one held before (`voteDelegationLanded`): the record can go now. The
  // look-up by hash below needs two reads in a row, and this read turning
  // `voteInFlight` false cancels it first — without this, the record stayed
  // on disk until its watch ran out, and the waiting line flashed up each
  // time the tab opened.
  //
  // Only a read STARTED after the record was sent counts. The record is shared
  // with other browser tabs, and this tab stops re-reading once the account
  // shows a DRep: a read of X from when the tab opened, meeting a record for
  // X → Y landed and then X sent again in another tab, would otherwise drop
  // that record everywhere while X is not on chain yet.
  const staleReadShowsVote =
    voteWatch.kind !== "none" &&
    sentVoteDelegation !== null &&
    accountState !== null &&
    accountReadAt !== null &&
    accountReadAt <= sentVoteDelegation.sentAt &&
    voteDelegationLanded(sentVoteDelegation, accountState.delegatedDRep, accountReadAt);
  const voteLandedByRead =
    voteWatch.kind !== "none" &&
    sentVoteDelegation !== null &&
    accountState !== null &&
    accountReadAt !== null &&
    accountReadAt > sentVoteDelegation.sentAt &&
    voteDelegationLanded(sentVoteDelegation, accountState.delegatedDRep, accountReadAt);
  useEffect(() => {
    if (voteLandedByRead && sentVoteDelegation !== null) onVoteDelegationLanded(sentVoteDelegation.txHash);
    // The record and callback are the parent's; the read's answer is what moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voteLandedByRead]);
  // The held read is older than the record yet shows its choice: read once
  // more, so a record that has really landed still ends promptly. Only then:
  // an old read showing anything else is not what keeps the record, and the
  // tab that just sent would only re-read what it has. Once per record: a read
  // started in the same millisecond leaves this true and does not loop.
  //
  // A failed read is said on screen (`stake_reread_failed`) and read again on
  // the look-up timer's next tick, which runs for as long as the record is
  // watched (`voteLookUp`) — a single failure used to leave the record on
  // disk, with no sign why, until its watch ran out.
  useEffect(() => {
    if (!staleReadShowsVote || !rewardAddressBech32) return;
    let cancelled = false;
    const readOn = network;
    const read = startRead();
    getStakeAccountState(readOn, rewardAddressBech32)
      .then((state) => {
        if (cancelled || networkRef.current !== readOn) return;
        if (!applyAccountRead(state, read)) return;
        setLoadError(false);
        setRereadFailed(false);
      })
      .catch(() => {
        if (!cancelled) setRereadFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // The record is the parent's; its hash and the read's age are what move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staleReadShowsVote, sentVoteDelegation?.txHash]);
  // Read through a ref so a new parent callback does not restart the timer.
  const voteTxRef = useRef({ sent: sentVoteDelegation, onLanded: onVoteDelegationLanded });
  voteTxRef.current = { sent: sentVoteDelegation, onLanded: onVoteDelegationLanded };
  // The hash whose look-up has answered here; the "not seen" line waits for it
  // (see the Governance tab's twin).
  const [lookedUp, setLookedUp] = useState<string | null>(null);
  // The same tick also looks the sent transaction up by hash: found in a block
  // means landed, whatever the account's DRep reads, and the parent drops the
  // record — the only test that works for a re-delegation to the same DRep.
  //
  // Found by hash is not enough on its own: the account read can come from a
  // Koios instance that has not caught up, and clearing the record then brings
  // back "no DRep" with Abstain armed. So a hit re-reads the account, and only
  // a read that shows the choice that was sent lets the record go
  // (`voteDelegationConfirmed`) — a DRep read from a lagging instance can be
  // the one held before a Governance-tab change; otherwise the record stays
  // and the timer keeps going (`lookUpVoteTx`).
  useEffect(() => {
    if (!voteLookUp || !rewardAddressBech32) return;
    let cancelled = false;
    let releaseTx: () => void = () => {};
    const confirmOnChain = (sent: SentVoteDelegation) => {
      const read = startRead();
      return getStakeAccountState(sent.network, sent.account).then((state) => {
        if (cancelled || networkRef.current !== sent.network) return false;
        // A newer read is already on screen: this one is not confirmed from.
        // A newer read that still shows no DRep would, with the record
        // dropped on this older answer, put "no DRep" and Abstain back on
        // screen — the second paid vote delegation the confirm read exists
        // to prevent. The next tick asks again.
        if (!applyAccountRead(state, read)) return false;
        setLoadError(false);
        setRereadFailed(false);
        return voteDelegationConfirmed(sent, state.delegatedDRep);
      });
    };
    const lookUpNow = () => {
      releaseTx();
      releaseTx = lookUpVoteTx(
        voteTxRef.current.sent,
        fetchTxSeen,
        confirmOnChain,
        voteTxRef.current.onLanded,
        setLookedUp,
      );
    };
    // Once now, not one interval from now (see the Governance tab's twin).
    lookUpNow();
    const timer = setInterval(() => {
      const read = startRead();
      setNow(read.at);
      getStakeAccountState(network, rewardAddressBech32)
        .then((state) => {
          if (cancelled) return;
          if (!applyAccountRead(state, read)) return;
          setLoadError(false);
          setRereadFailed(false);
        })
        .catch(() => {
          if (!cancelled) setRereadFailed(true);
        });
      lookUpNow();
    }, PENDING_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
      releaseTx();
    };
  }, [voteLookUp, network, rewardAddressBech32]);

  const runSearch = async () => {
    setSearching(true);
    setSearched(true);
    try {
      setPools(await searchPools(network, query));
    } catch (err) {
      toastApiError(chainReadError(err, t));
      setPools([]);
    } finally {
      setSearching(false);
    }
  };

  const prepareInputs = async () => {
    const [inputs, params, tip] = await Promise.all([
      port.getInputs(),
      fetchProtocolParams(network),
      fetchExpiryTip(network, t),
    ]);
    if (inputs.length === 0) throw new Error(t("no_utxos"));
    const changeAddr = tyUtils.getAddressFromHex(
      Buffer.from(changeAddress, "hex"),
    ) as tyTypes.ShelleyAddress;
    return { inputs, changeAddr, params, tip };
  };

  const reviewDelegate = async (pool: PoolSummary) => {
    // Returning silently here made the button look broken: the user pressed
    // "delegate", nothing moved, and nothing said why. The reward address is
    // still being read from the wallet — say so.
    if (!rewardAddressHex) return toastError(t("reward_addr_not_ready"));
    // Whether the stake key is registered is read from the chain. Until that
    // read lands — still loading, or failed — there is no answer, and guessing
    // "not registered" attaches a registration certificate the node rejects for
    // a key that already is one, behind a review showing a 2 ADA deposit that
    // would never be taken. The button is disabled in that state; this is the
    // refusal behind it.
    if (accountState === null) {
      return toastError(t(loadError ? "stake_read_failed" : "reward_addr_not_ready"));
    }
    setBusy(true);
    try {
      const { inputs, changeAddr, params, tip } = await prepareInputs();
      const needsRegistration = !accountState.registered;
      const built = buildDelegation({
        rewardAddress: rewardAddressHex,
        poolId: pool.poolId,
        needsRegistration,
        inputs,
        changeAddress: changeAddr,
        protocolParams: params,
        tip,
      });
      setPoolReview({ pool, needsRegistration, built });
      setChecked(false);
    } catch (err) {
      toastApiError(chainReadError(err, t));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelegate = async () => {
    if (!poolReview) return;
    // See `SendPanel.signSubmit`: the disabled button is the hint, this is the
    // refusal. Both spend paths on this screen carry it, because a lock that
    // covers one of two ways out covers neither.
    if (uncertainHash !== null) return toastError(t("uncertain_blocked"));
    setBusy(true);
    try {
      const hash = await port.signAndSubmit(poolReview.built, network);
      toastSuccess("delegate_submitted", { hash: hash.slice(0, 12) });
      if (rewardAddressBech32) {
        const sentAt = Date.now();
        setNow(sentAt);
        onDelegationSent({ poolId: poolReview.pool.poolId, account: rewardAddressBech32, network, sentAt });
      }
      setPoolReview(null);
      setChecked(false);
      setPools([]);
      setQuery("");
      setSearched(false);
      await refreshAccountState();
    } catch (err) {
      // Same reasoning as SendForm: a failed submit may already carry the
      // extension's witness, so drop the built tx rather than retry-signing it.
      setPoolReview(null);
      setChecked(false);
      const outcome = reportSignError(err, t);
      if (outcome.kind === "uncertain") onUncertain(outcome.txHash);
    } finally {
      setBusy(false);
    }
  };

  const reviewWithdraw = async () => {
    if (!rewardAddressHex) return toastError(t("reward_addr_not_ready"));
    if (!accountState || accountState.rewardsAvailable <= BigInt("0")) return;
    // The door shows no button while a sent withdrawal is held; this is the
    // same refusal for any other way in.
    if (withdrawal === "held") return;
    // The node rejects a withdrawal from an account with no vote delegation.
    // Building it anyway would show a fee for a transaction that cannot land.
    if (accountState.delegatedDRep === null) return toastError(t("withdraw_needs_drep"));
    setBusy(true);
    try {
      const { inputs, changeAddr, params, tip } = await prepareInputs();
      const built = buildWithdrawal({
        rewardAddress: rewardAddressHex,
        amount: accountState.rewardsAvailable,
        inputs,
        changeAddress: changeAddr,
        protocolParams: params,
        tip,
      });
      setWithdrawReview({ amount: accountState.rewardsAvailable, built });
      setChecked(false);
    } catch (err) {
      toastApiError(chainReadError(err, t));
    } finally {
      setBusy(false);
    }
  };

  const confirmWithdraw = async () => {
    if (!withdrawReview) return;
    // `reviewWithdraw` refused while a sent withdrawal was held, but the door
    // can go BACK to held while this review sits open: the hash look-up that
    // had said "not seen" finds the transaction in a block, or a record from
    // the Governance tab (or another browser tab, through the `storage`
    // event) lands. A second withdrawal the node would refuse is not sent.
    if (withdrawal === "held") {
      setWithdrawReview(null);
      setChecked(false);
      return toastError(t("withdraw_sent_waiting"));
    }
    if (uncertainHash !== null) return toastError(t("uncertain_blocked"));
    setBusy(true);
    try {
      const hash = await port.signAndSubmit(withdrawReview.built, network);
      toastSuccess("withdraw_submitted", { hash: hash.slice(0, 12) });
      if (rewardAddressBech32) {
        const sentAt = Date.now();
        const sentMono = performance.now();
        setNow(sentAt);
        setNowMono(sentMono);
        onWithdrawalSent({
          account: rewardAddressBech32,
          network,
          amount: withdrawReview.amount,
          // Wall clock for the record; the watch's window counts `sentMono`,
          // and "a read after the send" counts `readSeq`, both immune to a
          // clock stepped back after the send.
          sentAt,
          sentMono,
          readSeq: accountReadSeqCounter,
          txHash: hash.toLowerCase(),
        });
      }
      setWithdrawReview(null);
      setChecked(false);
      await refreshAccountState();
    } catch (err) {
      setWithdrawReview(null);
      setChecked(false);
      const outcome = reportSignError(err, t);
      if (outcome.kind === "uncertain") onUncertain(outcome.txHash);
    } finally {
      setBusy(false);
    }
  };

  const reviewAbstain = async () => {
    if (!rewardAddressHex) return toastError(t("reward_addr_not_ready"));
    setBusy(true);
    try {
      const { inputs, changeAddr, params, tip } = await prepareInputs();
      const built = buildVoteDelegation({
        rewardAddress: rewardAddressFromHex(rewardAddressHex),
        target: { kind: "abstain" },
        inputs,
        changeAddress: changeAddr,
        protocolParams: params,
        // The waiting line after submit is timed off this same constant.
        ttl: tip + VOTE_DELEGATION_TTL_SLOTS,
      });
      setAbstainReview({ built });
      setChecked(false);
    } catch (err) {
      toastApiError(chainReadError(err, t));
    } finally {
      setBusy(false);
    }
  };

  const confirmAbstain = async () => {
    if (!abstainReview) return;
    // A third way to sign on this screen, so it carries the same refusal.
    if (uncertainHash !== null) return toastError(t("uncertain_blocked"));
    // A vote delegation went out after this review opened — from the
    // Governance tab, or from this wallet in another browser tab (the record
    // arrives through the `storage` event). Signing Abstain now would replace
    // that choice and pay a second fee. Asked by the clock, not by the
    // account read: the other choice is in flight whatever the read says.
    if (voteDelegationPending(sentVoteDelegation, rewardAddressBech32, network, Date.now())) {
      setAbstainReview(null);
      setChecked(false);
      return toastError(t("vote_delegation_inflight_blocked"));
    }
    setBusy(true);
    try {
      // Lower-case, the form the indexer answers in: a CIP-30 wallet may
      // return the hash in capitals, and the look-up compares it as text.
      const hash = (await port.signAndSubmit(abstainReview.built, network)).toLowerCase();
      toastSuccess("withdraw_abstain_submitted", { hash: hash.slice(0, 12) });
      const sentAt = Date.now();
      setNow(sentAt);
      if (rewardAddressBech32) {
        onVoteDelegationSent({
          account: rewardAddressBech32,
          network,
          sentAt,
          txHash: hash,
          drepBefore: accountState ? accountState.delegatedDRep : undefined,
          target: DREP_ALWAYS_ABSTAIN,
        });
      } else {
        // Sent, but with no account to file it under, nothing on screen will
        // hold the Abstain offer back. Said, so the next press is not taken
        // for a first one.
        toastError(t("vote_delegation_untracked", { hash: hash.slice(0, 12) }));
      }
      setAbstainReview(null);
      setChecked(false);
    } catch (err) {
      setAbstainReview(null);
      setChecked(false);
      const outcome = reportSignError(err, t);
      if (outcome.kind === "uncertain") onUncertain(outcome.txHash);
    } finally {
      setBusy(false);
    }
  };

  const inputCls =
    "w-full rounded-brand-sm border border-border-soft bg-bg0 px-3 py-2 text-sm focus:border-border-amber outline-none";
  const shortPoolId = (id: string) => (id.length > 20 ? `${id.slice(0, 10)}…${id.slice(-6)}` : id);

  // ── Delegation review / confirm ────────────────────────────────────────────
  if (poolReview) {
    const { pool, needsRegistration, built } = poolReview;
    return (
      <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">{t("delegate_review_title")}</p>
          <span
            className={
              "text-[11px] mono px-2 py-0.5 rounded-brand-sm border " +
              (network === 1
                ? "border-border-amber text-amber-brand bg-amber-brand/10"
                : "border-border-soft text-text-hint bg-bg0")
            }
          >
            {netLabel}
          </span>
        </div>
        <div className="rounded-brand-sm bg-bg0 p-3 text-sm space-y-2">
          <div className="flex justify-between gap-3">
            <span className="text-text-hint shrink-0">{t("delegate_to_pool")}</span>
            <span className="text-right">
              {pool.ticker ? `[${pool.ticker}] ` : ""}
              {pool.name || shortPoolId(pool.poolId)}
            </span>
          </div>
          {/* Ticker/name come from an external indexer (spoofable). Show the full
              pool id — the cryptographic destination — so it can be verified. */}
          <div className="flex justify-between gap-3 border-t border-border-soft pt-2">
            <span className="text-text-hint shrink-0">{t("pool_id_label")}</span>
            <ChallengedValue value={pool.poolId} className="text-right mono text-xs break-all" />
          </div>
          {needsRegistration && (
            <div className="flex justify-between border-t border-border-soft pt-2">
              <span className="text-text-hint">{t("key_deposit_label")}</span>
              <span className="font-semibold">
                {formatAda(BigInt(built.transaction.protocolParams.stakeKeyDeposit.toString()))} ADA
              </span>
            </div>
          )}
          <div className="flex justify-between border-t border-border-soft pt-2">
            <span className="text-text-hint">{t("est_fee")}</span>
            <span>{formatAda(BigInt(built.fee))} ADA</span>
          </div>
        </div>
        {needsRegistration && (
          <p className="text-xs text-text-hint">{t("registration_needed_note")}</p>
        )}

        {/* Ticker/name are spoofable indexer data; the pool id is the real
            destination. Retype its tail so a swapped pool id can't slip by. */}
        <ConfirmGate
          network={network}
          alwaysChallenge
          challenge={tailChallenge(pool.poolId)}
          challengeHint={t("confirm_gate_hint_pool", { len: CHALLENGE_LEN })}
          checkboxLabel={t("delegate_verify_checkbox")}
          confirmed={checked}
          onChange={setChecked}
        />

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              setPoolReview(null);
              setChecked(false);
            }}
            className="flex-1 p-3 rounded-brand border border-border-soft bg-bg1 hover:bg-bg2 text-sm"
          >
            {t("cancel")}
          </button>
          <button
            type="button"
            disabled={busy || !checked}
            onClick={confirmDelegate}
            className="flex-1 p-3 rounded-brand border border-border-amber bg-amber-brand/10 hover:bg-amber-brand/20 text-sm text-amber-brand disabled:opacity-50"
          >
            {busy ? t("submitting") : t("confirm_delegate")}
          </button>
        </div>
        <SignHint port={port} />
      </div>
    );
  }

  // ── Abstain review / confirm (unlocks withdraw) ────────────────────────────
  // Abstain is a chain-level constant, not an address: nothing to mistype or
  // poison, so a checkbox — the same rule the Governance tab follows.
  if (abstainReview) {
    return (
      <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">{t("withdraw_abstain_review_title")}</p>
          <span
            className={
              "text-[11px] mono px-2 py-0.5 rounded-brand-sm border " +
              (network === 1
                ? "border-border-amber text-amber-brand bg-amber-brand/10"
                : "border-border-soft text-text-hint bg-bg0")
            }
          >
            {netLabel}
          </span>
        </div>
        <div className="rounded-brand-sm bg-bg0 p-3 text-sm space-y-2">
          <div className="flex justify-between">
            <span className="text-text-hint">{t("withdraw_abstain_row_label")}</span>
            <span className="font-semibold">{t("gov_abstain")}</span>
          </div>
          <div className="flex justify-between border-t border-border-soft pt-2">
            <span className="text-text-hint">{t("est_fee")}</span>
            <span>{formatAda(BigInt(abstainReview.built.fee))} ADA</span>
          </div>
        </div>

        <label className="flex items-start gap-2 text-xs text-text-dim cursor-pointer">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            className="mt-0.5"
          />
          <span>{t("withdraw_abstain_checkbox")}</span>
        </label>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              setAbstainReview(null);
              setChecked(false);
            }}
            className="flex-1 p-3 rounded-brand border border-border-soft bg-bg1 hover:bg-bg2 text-sm"
          >
            {t("cancel")}
          </button>
          <button
            type="button"
            disabled={busy || !checked}
            onClick={confirmAbstain}
            className="flex-1 p-3 rounded-brand border border-border-amber bg-amber-brand/10 hover:bg-amber-brand/20 text-sm text-amber-brand disabled:opacity-50"
          >
            {busy ? t("submitting") : t("withdraw_abstain_confirm")}
          </button>
        </div>
        <SignHint port={port} />
      </div>
    );
  }

  // ── Withdraw review / confirm ──────────────────────────────────────────────
  if (withdrawReview) {
    return (
      <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">{t("withdraw_review_title")}</p>
          <span
            className={
              "text-[11px] mono px-2 py-0.5 rounded-brand-sm border " +
              (network === 1
                ? "border-border-amber text-amber-brand bg-amber-brand/10"
                : "border-border-soft text-text-hint bg-bg0")
            }
          >
            {netLabel}
          </span>
        </div>
        <div className="rounded-brand-sm bg-bg0 p-3 text-sm space-y-2">
          <div className="flex justify-between">
            <span className="text-text-hint">{t("withdraw_amount_label")}</span>
            <span className="font-semibold">{formatAda(withdrawReview.amount)} ADA</span>
          </div>
          <div className="flex justify-between border-t border-border-soft pt-2">
            <span className="text-text-hint">{t("est_fee")}</span>
            <span>{formatAda(BigInt(withdrawReview.built.fee))} ADA</span>
          </div>
        </div>

        <label className="flex items-start gap-2 text-xs text-text-dim cursor-pointer">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            className="mt-0.5"
          />
          <span>{t("withdraw_verify_checkbox")}</span>
        </label>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              setWithdrawReview(null);
              setChecked(false);
            }}
            className="flex-1 p-3 rounded-brand border border-border-soft bg-bg1 hover:bg-bg2 text-sm"
          >
            {t("cancel")}
          </button>
          <button
            type="button"
            disabled={busy || !checked}
            onClick={confirmWithdraw}
            className="flex-1 p-3 rounded-brand border border-border-amber bg-amber-brand/10 hover:bg-amber-brand/20 text-sm text-amber-brand disabled:opacity-50"
          >
            {busy ? t("submitting") : t("confirm_withdraw")}
          </button>
        </div>
        <SignHint port={port} />
      </div>
    );
  }

  // ── Main view: current delegation + search ─────────────────────────────────
  return (
    <div className="space-y-4">
      <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-3">
        <p className="text-sm text-text-dim">{t("staking_intro")}</p>
        {loadingAccount ? (
          <p className="text-sm text-text-hint">{t("loading")}</p>
        ) : loadError ? (
          <div className="rounded-brand-sm border border-border-amber bg-amber-brand/10 p-3 text-sm space-y-2">
            <p className="text-amber-brand">{t("stake_read_failed")}</p>
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              className="text-xs px-3 py-1.5 rounded-brand-sm border border-border-soft bg-bg1 hover:bg-bg2"
            >
              {t("retry")}
            </button>
          </div>
        ) : (
          <div className="rounded-brand-sm bg-bg0 p-3 text-sm space-y-2">
            <div className="flex justify-between">
              <span className="text-text-hint">{t("current_delegation_label")}</span>
              <span className="font-medium">
                {/* While pending the chain's answer is known to be stale; once
                    "unseen", it is the best guess there is, so show it again. */}
                {watch.kind === "pending"
                  ? t("delegation_waiting")
                  : accountState?.delegatedPoolId
                    ? shortPoolId(accountState.delegatedPoolId)
                    : t("not_delegated")}
              </span>
            </div>
            <div className="flex justify-between border-t border-border-soft pt-2">
              <span className="text-text-hint">{t("rewards_available_label")}</span>
              <span className="font-semibold text-teal-brand">
                {formatAda(accountState?.rewardsAvailable ?? BigInt("0"))} ADA
              </span>
            </div>
          </div>
        )}
        {/* Outside the error branch: a failed re-read must not hide that a
            delegation is out there, or the next press sends a second one. */}
        {watch.kind === "pending" && (
          <p className="text-xs text-amber-brand">
            {t("stake_delegate_pending", { pool: shortPoolId(watch.poolId) })}
          </p>
        )}
        {watch.kind === "unseen" && (
          <p className="text-xs text-amber-brand">
            {t("stake_delegate_unseen", { pool: shortPoolId(watch.poolId) })}
          </p>
        )}
        {/* Same reason, for a vote delegation (Abstain here, or any choice on
            the Governance tab): the line names no choice, because it follows
            all of them alike. */}
        {/* The line that promises Withdraw only where there is something to
            withdraw; with no rewards (or none read) it just says it waits. */}
        {voteInFlight && voteWatch.kind === "pending" && (
          <p className="text-xs text-amber-brand">
            {t(
              accountState !== null && accountState.rewardsAvailable > BigInt("0")
                ? "vote_delegation_pending"
                : "vote_delegation_pending_plain",
            )}
          </p>
        )}
        {voteInFlight &&
          voteWatch.kind === "unseen" &&
          sentVoteDelegation !== null &&
          lookedUp === sentVoteDelegation.txHash && (
          <p className="text-xs text-amber-brand">
            {t("vote_delegation_unseen", { time: clockTime(voteDelegationExpiresAt(sentVoteDelegation), now) })}
          </p>
        )}
        {/* The timed re-read behind the waiting lines failed: the lines stay
            (they are still true), and the reader is told the numbers above
            may be from an older read. */}
        {rereadFailed && (waiting || withdrawal === "held" || voteInFlight || staleReadShowsVote) && (
          <p className="text-xs text-amber-brand">{t("stake_reread_failed")}</p>
        )}
        {/* Ran out without the chain showing it, and the chain still shows no
            vote delegation: say so once, the Abstain offer below is real again. */}
        {!voteInFlight &&
          expiredVoteDelegation !== null &&
          expiredVoteDelegation.account === rewardAddressBech32 &&
          expiredVoteDelegation.network === network &&
          accountState !== null &&
          accountState.delegatedDRep === null && (
            <p className="text-xs text-amber-brand">
              {t("vote_delegation_expired", { time: clockTime(expiredVoteDelegation.sentAt, now) })}
            </p>
          )}
        {/* A sent withdrawal the chain does not have in a block, long after it
            should have landed: the door below is offered again, and this says
            why — so a second send is a choice, not a surprise. */}
        {withdrawal === "unseen" && (
          <p className="text-xs text-amber-brand">{t("withdraw_sent_unseen")}</p>
        )}
        {/* The withdraw door is always on screen once the account is read.
            A button that only appears when there is something to take left a
            user with nothing yet looking for a feature that seemed missing. */}
        {!loadingAccount && !loadError && accountState && (
          <WithdrawDoor
            state={accountState}
            voteInFlight={voteInFlight}
            withdrawHeld={withdrawal === "held"}
            locked={busy || uncertainHash !== null}
            busy={busy}
            onWithdraw={reviewWithdraw}
            onAbstain={reviewAbstain}
            t={t}
          />
        )}
      </div>

      <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-3">
        <div className="flex gap-2">
          <input
            className={inputCls}
            placeholder={t("search_pools_placeholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // The button is disabled while a search is in flight; Enter must
              // obey the same rule, or holding it fires overlapping searches
              // whose replies can land out of order and show the wrong list.
              if (e.key === "Enter" && query.trim() && !searching) runSearch();
            }}
          />
          <button
            type="button"
            disabled={searching || !query.trim()}
            onClick={runSearch}
            className="px-4 rounded-brand border border-border-soft bg-bg1 hover:bg-bg2 text-sm disabled:opacity-50"
          >
            {searching ? t("searching_pools") : t("search_pools_button")}
          </button>
        </div>

        {searched && !searching && pools.length === 0 && (
          <p className="text-sm text-text-hint">{t("no_pools_found")}</p>
        )}

        <div className="space-y-2">
          {pools.map((pool) => {
            const isCurrent = pool.poolId === accountState?.delegatedPoolId;
            return (
              <div
                key={pool.poolId}
                className="rounded-brand-sm border border-border-soft bg-bg0 p-3 text-sm space-y-1"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium">
                    {pool.ticker ? `[${pool.ticker}] ` : ""}
                    {pool.name || shortPoolId(pool.poolId)}
                  </span>
                  {isCurrent ? (
                    <span className="text-xs text-teal-brand">{t("currently_delegated_badge")}</span>
                  ) : (
                    <button
                      type="button"
                      // Also disabled until the account has been read — while
                      // it is still loading and after a failed read alike: with
                      // `accountState` null nothing says whether the stake key
                      // is registered, and guessing "not registered" attaches a
                      // STAKE_KEY_REGISTRATION cert the node rejects for a key
                      // that already is, killing the whole tx behind a review
                      // that shows a phantom 2 ADA deposit. `reviewDelegate`
                      // refuses the same state.
                      disabled={busy || uncertainHash !== null || accountState === null}
                      onClick={() => reviewDelegate(pool)}
                      className="px-3 py-1.5 rounded-brand-sm border border-border-amber bg-amber-brand/10 hover:bg-amber-brand/20 text-xs text-amber-brand disabled:opacity-50"
                    >
                      {t("delegate_button")}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-text-hint">
                  <span>
                    {t("saturation_label")}: {pool.saturationPct.toFixed(1)}%
                  </span>
                  <span>
                    {t("margin_label")}: {pool.marginPct.toFixed(1)}%
                  </span>
                  <span>
                    {t("fixed_cost_label")}: {formatAda(pool.fixedCostLovelace)} ADA
                  </span>
                  <span>
                    {t("pledge_label")}: {formatAda(pool.pledgeLovelace)} ADA
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * The withdraw button and the reason when it cannot be used. Four states,
 * each with its own sentence, so "nothing to take yet", "the chain will refuse
 * this account", "waiting for the fix to land" and "the withdrawal just sent
 * has not shown yet" never look the same:
 *
 * - no rewards        → button shown, disabled, with the reason;
 * - no vote delegation → the rule explained, and Abstain offered — or, once a
 *                        vote delegation is in flight, nothing here: the
 *                        waiting line above (outside the read-error branch)
 *                        says it, and the offer must not be made again;
 * - a withdrawal just sent and still held → a waiting line, no button;
 * - otherwise          → the button.
 */
function WithdrawDoor({
  state,
  voteInFlight,
  withdrawHeld,
  locked,
  busy,
  onWithdraw,
  onAbstain,
  t,
}: {
  state: StakeAccountState;
  voteInFlight: boolean;
  withdrawHeld: boolean;
  locked: boolean;
  busy: boolean;
  onWithdraw: () => void;
  onAbstain: () => void;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  const hasRewards = state.rewardsAvailable > BigInt("0");
  const needsDRep = hasRewards && state.delegatedDRep === null;
  const withdrawCls =
    "w-full p-3 rounded-brand border border-border-teal bg-teal-brand/10 hover:bg-teal-brand/20 text-sm text-teal-brand disabled:opacity-50";

  // A vote delegation is already in flight (this tab's Abstain, or any choice
  // on the Governance tab). The waiting line above says so — showing "this
  // account has not made one yet" and offering Abstain again would invite a
  // second, paid tx that replaces the choice made.
  if (needsDRep && voteInFlight) return null;

  if (needsDRep) {
    return (
      <div className="rounded-brand-sm border border-border-amber bg-amber-brand/10 p-3 text-sm space-y-2">
        <p className="text-amber-brand">{t("withdraw_needs_drep")}</p>
        <button
          type="button"
          disabled={locked}
          onClick={onAbstain}
          className="w-full p-3 rounded-brand border border-border-amber bg-amber-brand/10 hover:bg-amber-brand/20 text-sm text-amber-brand disabled:opacity-50"
        >
          {busy ? t("building") : t("withdraw_abstain_button")}
        </button>
      </div>
    );
  }

  // A withdrawal was just sent and the indexer still reports the balance it
  // took: a second button would sign a withdrawal the node refuses.
  if (withdrawHeld) {
    return <p className="text-xs text-amber-brand">{t("withdraw_sent_waiting")}</p>;
  }

  return (
    <div className="space-y-1">
      <button type="button" disabled={locked || !hasRewards} onClick={onWithdraw} className={withdrawCls}>
        {busy ? t("building") : t("withdraw_rewards")}
      </button>
      {!hasRewards && <p className="text-xs text-text-hint">{t("withdraw_no_rewards")}</p>}
    </div>
  );
}

/**
 * Delegation, reward withdrawal and Abstain on mainnet are off unless the host
 * turned them on (mainnetGate.ts).
 *
 * The gate sits outside the panel rather than inside it, so a blocked screen
 * mounts none of the panel's hooks: the reward-address and stake-account reads
 * and their error toast never run, and the wallet is asked for nothing at all.
 */
export function StakingPanel(props: Parameters<typeof StakingPanelInner>[0]) {
  if (mainnetSpendingBlocked(props.network)) return <MainnetBlocked />;
  return <StakingPanelInner {...props} />;
}
