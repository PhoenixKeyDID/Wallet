// @vitest-environment happy-dom
/**
 * The withdraw door on the Staking tab.
 *
 * Since the Conway hard fork the node refuses a reward withdrawal from a
 * key-based account that has no vote delegation (no DRep, not even Abstain).
 * Before this screen read that, the button built and offered a transaction the
 * chain could only reject; and with zero rewards the button was not drawn at
 * all, so a new user could not find the feature. These tests pin the three
 * states and the one-step Abstain that unlocks the door.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor, configure, act } from "@testing-library/react";
import i18next, { type i18n as I18n } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { type ReactNode, useState } from "react";
import en from "../../../../locales/en/wallet.json";
import type { PhoenixNetwork, WalletPort } from "@/lib/cardano";
import {
  DELEGATION_UNSEEN_MS,
  VOTE_DELEGATION_WATCH_LIMIT_MS,
  WITHDRAWAL_WATCH_LIMIT_MS,
  clockTime,
  type SentVoteDelegation,
  type SentWithdrawal,
} from "../delegationFeedback";

const ACCOUNT = "stake_test1uqtestaccount";
const NETWORK = 0 as const;
const CHANGE_HEX = "60" + "11".repeat(28);
const REWARDS = BigInt(5_000_000);
const TX_HASH = "abcdef0123456789abcdef";

const m = vi.hoisted(() => ({
  getStakeAccountState: vi.fn(),
  buildWithdrawal: vi.fn(),
  buildVoteDelegation: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  fetchTxSeen: vi.fn(),
  rewardBech32: null as string | null,
}));

// Every async wait in this file (`findBy*`, `waitFor`) gets 5 s instead of the
// 1 s default. What these waits cover is a chain of mocked awaits (reward
// address -> account read -> search -> review) plus a full React render of the
// panel; with several vitest workers competing for CPU that chain can run past
// 1 s, and the failure reads "Confirm never enabled" when the button was
// merely not there yet. The wait still ends on the same condition and the same
// assertion; only the point at which it gives up moves. A real regression
// still fails, 4 s later.
configure({ asyncUtilTimeout: 5000 });

vi.mock("@/lib/cardano/staking", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    getStakeAccountState: m.getStakeAccountState,
    buildWithdrawal: m.buildWithdrawal,
    rewardAddressFromHex: () => ({ getBech32: () => m.rewardBech32 ?? ACCOUNT, stakeCredential: {} }),
  };
});
vi.mock("@/lib/cardano/governance", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, buildVoteDelegation: m.buildVoteDelegation };
});
vi.mock("@/lib/cardano", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    fetchProtocolParams: async () => ({}),
    fetchTipSlot: async () => 1000,
    fetchTxSeen: m.fetchTxSeen,
  };
});
vi.mock("@/lib/toast", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, toastSuccess: m.toastSuccess, toastError: m.toastError, toastApiError: vi.fn() };
});

import { StakingPanel } from "../StakingPanel";

const ABSTAIN_TX = { fee: "180000", tag: "abstain-tx" };
const WITHDRAW_TX = { fee: "190000", tag: "withdraw-tx" };

let i18n: I18n;
beforeEach(async () => {
  i18n = i18next.createInstance();
  await i18n.use(initReactI18next).init({
    lng: "en",
    defaultNS: "wallet",
    ns: ["wallet"],
    resources: { en: { wallet: en } },
    interpolation: { escapeValue: false },
  });
  m.getStakeAccountState.mockReset();
  m.buildWithdrawal.mockReset();
  m.buildWithdrawal.mockReturnValue(WITHDRAW_TX);
  m.buildVoteDelegation.mockReset();
  m.buildVoteDelegation.mockReturnValue(ABSTAIN_TX);
  m.toastSuccess.mockReset();
  m.toastError.mockReset();
  m.fetchTxSeen.mockReset();
  m.fetchTxSeen.mockResolvedValue(false);
  m.rewardBech32 = null;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const account = (rewards: bigint, delegatedDRep: string | null) => ({
  registered: true,
  delegatedPoolId: "pool1testpoolxyz9",
  rewardsAvailable: rewards,
  delegatedDRep,
});

function makePort() {
  return {
    kind: "local",
    getInputs: vi.fn(async () => [{}]),
    getRewardAddressHex: vi.fn(async () => "e0" + "22".repeat(28)),
    signAndSubmit: vi.fn(async () => "abcdef0123456789abcdef"),
  } as unknown as WalletPort & { signAndSubmit: ReturnType<typeof vi.fn> };
}

const wrap = (ui: ReactNode) => <I18nextProvider i18n={i18n}>{ui}</I18nextProvider>;

/**
 * Holds the vote-delegation "just sent" state the way `WalletTabs` does, above
 * the panel. The Abstain flow sets it through `onVoteDelegationSent`, and it is
 * what keeps the waiting line up — the state no longer lives inside the panel,
 * so a harness that does not keep it would drop the line the moment it is sent.
 */
function Harness({
  port,
  uncertainHash,
  network = NETWORK,
  onSettled,
  initialWithdrawal = null,
}: {
  port: WalletPort;
  uncertainHash: string | null;
  network?: PhoenixNetwork;
  onSettled?: (txHash: string) => void;
  initialWithdrawal?: SentWithdrawal | null;
}) {
  const [sv, setSv] = useState<SentVoteDelegation | null>(null);
  const [sw, setSw] = useState<SentWithdrawal | null>(initialWithdrawal);
  return (
    <StakingPanel
      port={port}
      network={network}
      changeAddress={CHANGE_HEX}
      uncertainHash={uncertainHash}
      onUncertain={() => {}}
      sentDelegation={null}
      onDelegationSent={() => {}}
      onDelegationSettled={() => {}}
      sentWithdrawal={sw}
      onWithdrawalSent={setSw}
      onWithdrawalSettled={(h) => {
        onSettled?.(h);
        setSw((cur) => (cur?.txHash === h ? null : cur));
      }}
      sentVoteDelegation={sv}
      onVoteDelegationSent={setSv}
      onVoteDelegationLanded={(h) => setSv((cur) => (cur?.txHash === h ? null : cur))}
    />
  );
}

function renderPanel(
  port = makePort(),
  uncertainHash: string | null = null,
  onSettled?: (txHash: string) => void,
) {
  render(wrap(<Harness port={port} uncertainHash={uncertainHash} onSettled={onSettled} />));
  return port;
}

/** A line whose text starts with the part of `key` before its `{{time}}`. */
const startsLike = (key: keyof typeof en) => {
  const head = (en[key] as string).split("{{time}}")[0]!;
  return (content: string) => content.startsWith(head);
};

const withdrawButton = () => screen.queryByRole("button", { name: en.withdraw_rewards }) as HTMLButtonElement | null;
const abstainButton = () =>
  screen.queryByRole("button", { name: en.withdraw_abstain_button }) as HTMLButtonElement | null;

describe("StakingPanel withdraw door: no rewards yet", () => {
  it("draws the button disabled, with the reason, instead of hiding it", async () => {
    m.getStakeAccountState.mockResolvedValue(account(BigInt(0), null));
    renderPanel();
    expect(await screen.findByText(en.withdraw_no_rewards)).toBeTruthy();
    expect(withdrawButton()!.disabled).toBe(true);
    // Zero rewards is not the DRep case: no Abstain offer, no rule text.
    expect(abstainButton()).toBeNull();
    expect(screen.queryByText(en.withdraw_needs_drep)).toBeNull();
  });
});

describe("StakingPanel withdraw door: rewards, vote delegation present", () => {
  it("enables withdraw and builds the full balance", async () => {
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    renderPanel();
    await waitFor(() => expect(withdrawButton()?.disabled).toBe(false));
    expect(screen.queryByText(en.withdraw_needs_drep)).toBeNull();
    fireEvent.click(withdrawButton()!);
    await screen.findByText(en.withdraw_review_title);
    expect(m.buildWithdrawal).toHaveBeenCalledTimes(1);
    expect(m.buildWithdrawal.mock.calls[0]![0]).toMatchObject({ amount: REWARDS });
  });
});

describe("StakingPanel: an Abstain sent with no account to file it under", () => {
  it("says so in an error, instead of quietly keeping no waiting line", async () => {
    m.rewardBech32 = "";
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    const port = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: en.withdraw_abstain_button }));
    await screen.findByText(en.withdraw_abstain_review_title);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: en.withdraw_abstain_confirm }));
    await waitFor(() => expect(port.signAndSubmit).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(m.toastError).toHaveBeenCalledWith(
        en.vote_delegation_untracked.replace("{{hash}}", TX_HASH.slice(0, 12)),
      ),
    );
  });
});

describe("StakingPanel withdraw door: rewards, no vote delegation", () => {
  it("explains the rule and offers Abstain; no withdraw button to build a doomed tx", async () => {
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    renderPanel();
    expect(await screen.findByText(en.withdraw_needs_drep)).toBeTruthy();
    expect(abstainButton()).toBeTruthy();
    expect(withdrawButton()).toBeNull();
    expect(m.buildWithdrawal).not.toHaveBeenCalled();
  });

  it("Abstain → review → confirm signs a vote delegation to Abstain, then waits", async () => {
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    const port = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: en.withdraw_abstain_button }));
    await screen.findByText(en.withdraw_abstain_review_title);
    expect(m.buildVoteDelegation).toHaveBeenCalledTimes(1);
    expect(m.buildVoteDelegation.mock.calls[0]![0]).toMatchObject({ target: { kind: "abstain" }, ttl: 1000 + 7200 });

    const confirm = screen.getByRole("button", { name: en.withdraw_abstain_confirm }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true); // the checkbox comes first
    fireEvent.click(screen.getByRole("checkbox"));
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    expect(await screen.findByText(en.vote_delegation_pending)).toBeTruthy();
    expect(port.signAndSubmit).toHaveBeenCalledTimes(1);
    expect(port.signAndSubmit.mock.calls[0]![0]).toBe(ABSTAIN_TX);
    expect(m.toastSuccess).toHaveBeenCalledWith("withdraw_abstain_submitted", expect.anything());
    // Still locked: the chain has not recorded it yet.
    expect(withdrawButton()).toBeNull();
    expect(abstainButton()).toBeNull();
  });

  it("found by hash while the account still reads no DRep: keeps waiting, no second Abstain; clears once the DRep shows", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: en.withdraw_abstain_button }));
    await screen.findByText(en.withdraw_abstain_review_title);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: en.withdraw_abstain_confirm }));
    await screen.findByText(en.vote_delegation_pending);
    // /tx_status has it in a block, but /account_info (another Koios instance)
    // still reads no DRep. Clearing on the hash alone brought Abstain back.
    m.fetchTxSeen.mockResolvedValue(true);
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(m.fetchTxSeen).toHaveBeenCalledWith(NETWORK, TX_HASH);
    const readsAfterFirstTick = m.getStakeAccountState.mock.calls.length;
    expect(readsAfterFirstTick).toBeGreaterThanOrEqual(3); // mount, tick, re-read on the hit
    expect(screen.getByText(en.vote_delegation_pending)).toBeTruthy();
    expect(abstainButton()).toBeNull();
    expect(screen.queryByText(en.withdraw_needs_drep)).toBeNull();
    // Still polling: the next tick asks again.
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(m.getStakeAccountState.mock.calls.length).toBeGreaterThan(readsAfterFirstTick);
    expect(screen.getByText(en.vote_delegation_pending)).toBeTruthy();
    expect(abstainButton()).toBeNull();

    // The account read catches up: the record goes, withdraw opens.
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    await waitFor(() => expect(screen.queryByText(en.vote_delegation_pending)).toBeNull());
    expect(withdrawButton()?.disabled).toBe(false);
  });

  it("re-reads the account while waiting, and opens withdraw once the chain shows the DRep", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: en.withdraw_abstain_button }));
    await screen.findByText(en.withdraw_abstain_review_title);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: en.withdraw_abstain_confirm }));
    await screen.findByText(en.vote_delegation_pending);
    expect(m.getStakeAccountState).toHaveBeenCalledTimes(1);

    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(m.getStakeAccountState).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(withdrawButton()?.disabled).toBe(false));
    expect(screen.queryByText(en.vote_delegation_pending)).toBeNull();
  });

  it("a lock that arrives while the Abstain review is open still stops the signature", async () => {
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    const port = makePort();
    const view = render(wrap(<Harness port={port} uncertainHash={null} />));
    fireEvent.click(await screen.findByRole("button", { name: en.withdraw_abstain_button }));
    await screen.findByText(en.withdraw_abstain_review_title);
    fireEvent.click(screen.getByRole("checkbox"));
    // Another tab's send turned uncertain while this review sat open.
    view.rerender(wrap(<Harness port={port} uncertainHash={"deadbeef".repeat(8)} />));
    fireEvent.click(screen.getByRole("button", { name: en.withdraw_abstain_confirm }));
    await waitFor(() => expect(m.toastError).toHaveBeenCalledWith(en.uncertain_blocked));
    expect(port.signAndSubmit).not.toHaveBeenCalled();
  });

  it("the Abstain button obeys the uncertain-submit lock, like every other way to sign here", async () => {
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    renderPanel(makePort(), "deadbeef".repeat(8));
    await screen.findByText(en.withdraw_needs_drep);
    expect(abstainButton()!.disabled).toBe(true);
  });
});

/** The panel with a vote delegation already in flight, as the parent hands it down. */
function renderWithSentVote(sent: SentVoteDelegation) {
  render(
    wrap(
      <StakingPanel
        port={makePort()}
        network={NETWORK}
        changeAddress={CHANGE_HEX}
        uncertainHash={null}
        onUncertain={() => {}}
        sentDelegation={null}
        onDelegationSent={() => {}}
        onDelegationSettled={() => {}}
        sentWithdrawal={null}
        onWithdrawalSent={() => {}}
        onWithdrawalSettled={() => {}}
        sentVoteDelegation={sent}
        onVoteDelegationSent={() => {}}
        onVoteDelegationLanded={() => {}}
      />,
    ),
  );
}

describe("StakingPanel: a vote delegation in flight, over time and through a failed read", () => {
  it("keeps the waiting line when the account read fails", async () => {
    m.getStakeAccountState.mockRejectedValue(new Error("koios down"));
    renderWithSentVote({ account: ACCOUNT, network: NETWORK, sentAt: Date.now(), txHash: TX_HASH, drepBefore: null });
    expect(await screen.findByText(en.stake_read_failed)).toBeTruthy();
    // Outside the error branch: a failed read must not hide that one is in flight.
    // Rewards are not known, so the line does not promise Withdraw.
    expect(screen.getByText(en.vote_delegation_pending_plain)).toBeTruthy();
    expect(screen.queryByText(en.vote_delegation_pending)).toBeNull();
  });

  it("says 'not seen' after ten minutes, and still does not offer Abstain again", async () => {
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    renderWithSentVote({
      account: ACCOUNT,
      network: NETWORK,
      txHash: TX_HASH,
      sentAt: Date.now() - DELEGATION_UNSEEN_MS - 60_000,
      drepBefore: null,
    });
    expect(await screen.findByText(startsLike("vote_delegation_unseen"))).toBeTruthy();
    expect(screen.queryByText(en.vote_delegation_pending)).toBeNull();
    expect(abstainButton()).toBeNull();
    expect(screen.queryByText(en.withdraw_needs_drep)).toBeNull();
  });

  it("turns 'waiting' into 'not seen' on an open panel once ten minutes pass", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    renderWithSentVote({ account: ACCOUNT, network: NETWORK, sentAt: Date.now(), txHash: TX_HASH, drepBefore: null });
    await screen.findByText(en.vote_delegation_pending);
    await act(async () => {
      vi.advanceTimersByTime(DELEGATION_UNSEEN_MS + 20_000);
    });
    expect(await screen.findByText(startsLike("vote_delegation_unseen"))).toBeTruthy();
    expect(screen.queryByText(en.vote_delegation_pending)).toBeNull();
  });

  it("offers Abstain again once the transaction's validity window has closed", async () => {
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    renderWithSentVote({
      account: ACCOUNT,
      network: NETWORK,
      txHash: TX_HASH,
      sentAt: Date.now() - VOTE_DELEGATION_WATCH_LIMIT_MS,
      drepBefore: null,
    });
    expect(await screen.findByText(en.withdraw_needs_drep)).toBeTruthy();
    expect(abstainButton()).toBeTruthy();
    expect(screen.queryByText(startsLike("vote_delegation_unseen"))).toBeNull();
  });
});

describe("StakingPanel: the waiting line names Withdraw only when there is something to withdraw", () => {
  it("no rewards: the plain line, not the one about the Withdraw button", async () => {
    m.getStakeAccountState.mockResolvedValue(account(BigInt(0), null));
    renderWithSentVote({ account: ACCOUNT, network: NETWORK, sentAt: Date.now(), txHash: TX_HASH, drepBefore: null });
    expect(await screen.findByText(en.vote_delegation_pending_plain)).toBeTruthy();
    expect(screen.queryByText(en.vote_delegation_pending)).toBeNull();
  });

  it("the 'not seen' line names the clock time the transaction stops being able to land", async () => {
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    const sentAt = Date.now() - DELEGATION_UNSEEN_MS - 60_000;
    renderWithSentVote({ account: ACCOUNT, network: NETWORK, txHash: TX_HASH, sentAt, drepBefore: null });
    const expiry = clockTime(sentAt + VOTE_DELEGATION_WATCH_LIMIT_MS, Date.now());
    expect(await screen.findByText(en.vote_delegation_unseen.replace("{{time}}", expiry))).toBeTruthy();
  });
});

describe("StakingPanel: a network switch while a signature is open", () => {
  it("drops the old network's account read that lands after the switch", async () => {
    // Preprod has rewards and a DRep; Preview's read fails.
    m.getStakeAccountState.mockImplementation(async (net: number) => {
      if (net === 0) return account(REWARDS, "drep1preprodchoice");
      throw new Error("preview down");
    });
    let finishSign: (hash: string) => void = () => {};
    const port = makePort();
    port.signAndSubmit.mockImplementation(() => new Promise<string>((r) => (finishSign = r)));
    const view = render(wrap(<Harness port={port} uncertainHash={null} network={0} />));
    fireEvent.click(await screen.findByRole("button", { name: en.withdraw_rewards }));
    await screen.findByLabelText(en.withdraw_verify_checkbox);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: en.confirm_withdraw }));
    await waitFor(() => expect(port.signAndSubmit).toHaveBeenCalledTimes(1));

    // The picker moves to Preview while the signer is still open.
    view.rerender(wrap(<Harness port={port} uncertainHash={null} network={2} />));
    expect(await screen.findByText(en.stake_read_failed)).toBeTruthy();

    // The signature completes; its follow-up read goes to Preprod and answers.
    await act(async () => {
      finishSign(TX_HASH);
    });
    await waitFor(() => expect(m.getStakeAccountState).toHaveBeenCalledWith(0, ACCOUNT));
    await act(async () => {});
    // Preview's screen keeps its own (failed) answer: no Preprod rewards, no
    // Withdraw button armed with them.
    expect(screen.getByText(en.stake_read_failed)).toBeTruthy();
    expect(withdrawButton()).toBeNull();
  });

  it("closes an open Abstain review", async () => {
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    const port = makePort();
    const view = render(wrap(<Harness port={port} uncertainHash={null} network={0} />));
    fireEvent.click(await screen.findByRole("button", { name: en.withdraw_abstain_button }));
    expect(await screen.findByText(en.withdraw_abstain_review_title)).toBeTruthy();
    view.rerender(wrap(<Harness port={port} uncertainHash={null} network={2} />));
    await waitFor(() => expect(screen.queryByText(en.withdraw_abstain_review_title)).toBeNull());
    expect(port.signAndSubmit).not.toHaveBeenCalled();
  });
});

/** Withdraw → tick → confirm, through the screen. */
async function withdrawThroughUi(port: WalletPort & { signAndSubmit: ReturnType<typeof vi.fn> }) {
  fireEvent.click(await screen.findByRole("button", { name: en.withdraw_rewards }));
  await screen.findByLabelText(en.withdraw_verify_checkbox);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: en.confirm_withdraw }));
  await waitFor(() => expect(port.signAndSubmit).toHaveBeenCalledTimes(1));
}

describe("StakingPanel: a withdrawal just sent is held until the balance or the TTL says it is over", () => {
  // The indexer goes on reporting the old balance after the withdrawal lands.
  // Every read below returns REWARDS until the test changes it, which is the
  // state in which the old screen offered the same withdrawal a second time.

  it("offers no second withdraw button while the indexer still reports the balance withdrawn", async () => {
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const port = renderPanel();
    await withdrawThroughUi(port);
    expect(await screen.findByText(en.withdraw_sent_waiting)).toBeTruthy();
    // The post-submit read came back with the old balance, and still no button.
    await waitFor(() => expect(m.getStakeAccountState.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(screen.getByText(en.withdraw_sent_waiting)).toBeTruthy();
    expect(withdrawButton()).toBeNull();
    expect(m.buildWithdrawal).toHaveBeenCalledTimes(1);
  });

  it("lets go once a re-read reports less than was withdrawn", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const port = renderPanel();
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);
    m.getStakeAccountState.mockResolvedValue(account(BigInt(0), "drep_always_abstain"));
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(await screen.findByText(en.withdraw_no_rewards)).toBeTruthy();
    expect(screen.queryByText(en.withdraw_sent_waiting)).toBeNull();
    expect(withdrawButton()!.disabled).toBe(true);
  });

  it("lets go once the transaction's validity window has closed, even on the old balance", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    // Found in a block: every read of the old balance is stale, so only the
    // window closing lets the record go (not the "not seen" path).
    m.fetchTxSeen.mockResolvedValue(true);
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const settled = vi.fn();
    const port = renderPanel(makePort(), null, settled);
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);
    // One tick short of the window: still held. The window is counted on the
    // monotonic clock (`performance.now()`), which only the ticks move.
    await act(async () => {
      vi.advanceTimersByTime(WITHDRAWAL_WATCH_LIMIT_MS - 40_000);
    });
    expect(screen.getByText(en.withdraw_sent_waiting)).toBeTruthy();
    expect(withdrawButton()).toBeNull();
    // Past it: the transaction can no longer land, so the balance on screen is real.
    await act(async () => {
      vi.advanceTimersByTime(40_000);
    });
    await waitFor(() => expect(withdrawButton()?.disabled).toBe(false));
    expect(screen.queryByText(en.withdraw_sent_waiting)).toBeNull();
    // The record is handed back once, so the parent stops carrying it.
    expect(settled).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledWith(TX_HASH);
  });

  it("a slow read from right after the send, answering after the hold let go, does not bring the old balance back", async () => {
    // The read made right after the signature is slow (the provider's fetch
    // has no timeout). The timed re-read started later answers first with the
    // balance gone, the hold lets go and the parent drops the record — and
    // then the slow read lands with the balance that was just withdrawn.
    // Nothing holds any more, so laying that answer on screen would offer the
    // same withdrawal a second time.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const port = renderPanel();
    await waitFor(() => expect(m.getStakeAccountState).toHaveBeenCalledTimes(1));
    let answerSlowRead: (v: ReturnType<typeof account>) => void = () => {};
    m.getStakeAccountState.mockImplementationOnce(
      () => new Promise((resolve) => (answerSlowRead = resolve)),
    );
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);
    await waitFor(() => expect(m.getStakeAccountState).toHaveBeenCalledTimes(2));

    m.getStakeAccountState.mockResolvedValue(account(BigInt(0), "drep_always_abstain"));
    vi.setSystemTime(Date.now() + 1_000);
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(await screen.findByText(en.withdraw_no_rewards)).toBeTruthy();
    expect(screen.queryByText(en.withdraw_sent_waiting)).toBeNull();

    await act(async () => {
      answerSlowRead(account(REWARDS, "drep_always_abstain"));
    });
    expect(screen.getByText(en.withdraw_no_rewards)).toBeTruthy();
    expect(withdrawButton()!.disabled).toBe(true);
    expect(m.buildWithdrawal).toHaveBeenCalledTimes(1);
  });
});

describe("#57: a held withdrawal, a re-read that fails, a balance that grows, another network", () => {
  it("says so when every re-read fails while a sent withdrawal is held", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const port = renderPanel();
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);
    expect(screen.queryByText(en.stake_reread_failed)).toBeNull();

    m.getStakeAccountState.mockRejectedValue(new Error("indexer down"));
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(await screen.findByText(en.stake_reread_failed)).toBeTruthy();
    // Still held: a failed read says nothing about the withdrawal.
    expect(screen.getByText(en.withdraw_sent_waiting)).toBeTruthy();
    expect(withdrawButton()).toBeNull();
  });

  it("lets go when a later read shows MORE than was withdrawn (a new epoch paid out after it landed)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const port = renderPanel();
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);
    m.getStakeAccountState.mockResolvedValue(account(REWARDS + BigInt(1_000_000), "drep_always_abstain"));
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    await waitFor(() => expect(withdrawButton()?.disabled).toBe(false));
    expect(screen.queryByText(en.withdraw_sent_waiting)).toBeNull();
  });

  it("a clock stepped back after the send does not keep the door held (issue #72)", async () => {
    // The withdrawal lands and the balance reads 0; then the clock steps back
    // an hour (NTP, a laptop waking). Timed off the wall clock, the read that
    // shows the balance gone read as started BEFORE the send, and the door
    // stayed on "waiting" for the length of the step. "After the send" is
    // counted by the read counter, so the step changes nothing.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const port = renderPanel();
    await withdrawThroughUi(port);
    // The post-submit read answered with the old balance: held.
    await screen.findByText(en.withdraw_sent_waiting);
    vi.setSystemTime(Date.now() - 3_600_000);
    // The next read, started after the step, answers with the balance gone.
    m.getStakeAccountState.mockResolvedValue(account(BigInt(0), "drep_always_abstain"));
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(await screen.findByText(en.withdraw_no_rewards)).toBeTruthy();
    expect(screen.queryByText(en.withdraw_sent_waiting)).toBeNull();
  });

  it("is held on its own network only: another network offers its button, and the hold is there on the way back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Both networks report the same balance and a DRep, so only the network
    // in the record tells them apart.
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const port = makePort();
    const view = render(wrap(<Harness port={port} uncertainHash={null} network={0} />));
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);

    vi.setSystemTime(Date.now() + 5_000);
    view.rerender(wrap(<Harness port={port} uncertainHash={null} network={2} />));
    await waitFor(() => expect(withdrawButton()?.disabled).toBe(false));
    expect(screen.queryByText(en.withdraw_sent_waiting)).toBeNull();

    vi.setSystemTime(Date.now() + 5_000);
    view.rerender(wrap(<Harness port={port} uncertainHash={null} network={0} />));
    expect(await screen.findByText(en.withdraw_sent_waiting)).toBeTruthy();
    expect(withdrawButton()).toBeNull();
  });

  it("survives preprod → preview → preprod when preview reports another balance for the same stake_test address", async () => {
    // Preprod and preview give the same key the same stake_test1 address, so
    // only the network tells the two reads apart. Preview has never seen this
    // key (unregistered, 0); preprod's indexer still reports the old balance.
    // The first render back on preprod must not judge the preprod record with
    // preview's 0 — that would release it, and the stale preprod read that
    // follows would offer the same withdrawal again.
    vi.useFakeTimers({ toFake: ["Date"] });
    m.getStakeAccountState.mockImplementation(async (net: PhoenixNetwork) =>
      net === 2
        ? { registered: false, delegatedPoolId: null, rewardsAvailable: BigInt(0), delegatedDRep: null }
        : account(REWARDS, "drep_always_abstain"),
    );
    const port = makePort();
    const view = render(wrap(<Harness port={port} uncertainHash={null} network={0} />));
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);

    vi.setSystemTime(Date.now() + 5_000);
    view.rerender(wrap(<Harness port={port} uncertainHash={null} network={2} />));
    await screen.findByText(en.withdraw_no_rewards);
    expect(screen.queryByText(en.withdraw_sent_waiting)).toBeNull();

    vi.setSystemTime(Date.now() + 5_000);
    view.rerender(wrap(<Harness port={port} uncertainHash={null} network={0} />));
    expect(await screen.findByText(en.withdraw_sent_waiting)).toBeTruthy();
    await waitFor(() =>
      expect(m.getStakeAccountState.mock.calls.filter((c) => c[0] === 0).length).toBeGreaterThanOrEqual(3),
    );
    await act(async () => {});
    expect(screen.getByText(en.withdraw_sent_waiting)).toBeTruthy();
    expect(withdrawButton()).toBeNull();
  });
});

describe("#58: the timed re-read behind a vote delegation in flight", () => {
  it("says so when a re-read fails, keeps the waiting line, and drops the warning on the next good read", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    renderWithSentVote({ account: ACCOUNT, network: NETWORK, sentAt: Date.now(), txHash: TX_HASH, drepBefore: null });
    await screen.findByText(en.vote_delegation_pending);
    expect(screen.queryByText(en.stake_reread_failed)).toBeNull();

    // An answer of an unexpected shape throws inside the read; so does a dead indexer.
    m.getStakeAccountState.mockRejectedValue(new Error("Indexer response has no delegated_drep field"));
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(await screen.findByText(en.stake_reread_failed)).toBeTruthy();
    expect(screen.getByText(en.vote_delegation_pending)).toBeTruthy();

    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    await waitFor(() => expect(screen.queryByText(en.stake_reread_failed)).toBeNull());
    expect(screen.getByText(en.vote_delegation_pending)).toBeTruthy();
  });
});

describe("#58: the expiry time carries the date when it falls on another day", () => {
  it("sent at 23:19, the 'not seen' line names 01:19 of the next day with its date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 13, 23, 30));
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, null));
    const sentAt = new Date(2026, 10, 13, 23, 19).getTime();
    expect(Date.now() - sentAt).toBeGreaterThan(DELEGATION_UNSEEN_MS);
    renderWithSentVote({ account: ACCOUNT, network: NETWORK, txHash: TX_HASH, sentAt, drepBefore: null });
    expect(
      await screen.findByText(en.vote_delegation_unseen.replace("{{time}}", "2026-11-14 01:19")),
    ).toBeTruthy();
  });
});

/**
 * Review of #57. A withdrawal the node accepted and then dropped from its
 * mempool never moves the balance, and the door said "Waiting for the chain to
 * record it" for the whole validity window, about two hours, with no way out
 * but a reload. The transaction is now looked up by hash like a vote
 * delegation is; and the read order no longer trusts the wall clock.
 */
describe("#57 review: a withdrawal looked up by hash, and reads ordered by count", () => {
  // One timed tick past `DELEGATION_UNSEEN_MS`: the look-up on that tick is
  // the first one started after the threshold.
  const PAST_UNSEEN_TICKS = DELEGATION_UNSEEN_MS / 20_000 + 1;
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(20_000);
      });
    }
  };

  it("not in a block past ten minutes: the door is offered again, and says the withdrawal was not seen", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const port = renderPanel();
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);
    await waitFor(() => expect(m.fetchTxSeen).toHaveBeenCalledWith(NETWORK, TX_HASH.toLowerCase()));

    await ticks(PAST_UNSEEN_TICKS - 1);
    expect(screen.getByText(en.withdraw_sent_waiting)).toBeTruthy();
    expect(screen.queryByText(en.withdraw_sent_unseen)).toBeNull();

    await ticks(1);
    expect(await screen.findByText(en.withdraw_sent_unseen)).toBeTruthy();
    expect(screen.queryByText(en.withdraw_sent_waiting)).toBeNull();
    expect(withdrawButton()!.disabled).toBe(false);
    // And it can be sent again.
    fireEvent.click(withdrawButton()!);
    await waitFor(() => expect(m.buildWithdrawal).toHaveBeenCalledTimes(2));
  });

  it("a look-up that fails is not 'not seen': still held past ten minutes", async () => {
    // The only definite answer came before the threshold; every look-up after
    // it failed. Neither may be read as "not in a block" past ten minutes.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.fetchTxSeen.mockReset();
    m.fetchTxSeen.mockResolvedValueOnce(false);
    m.fetchTxSeen.mockRejectedValue(new Error("koios down"));
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const port = renderPanel();
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);
    await ticks(PAST_UNSEEN_TICKS + 2);
    expect(m.fetchTxSeen.mock.calls.length).toBeGreaterThan(PAST_UNSEEN_TICKS);
    expect(screen.getByText(en.withdraw_sent_waiting)).toBeTruthy();
    expect(screen.queryByText(en.withdraw_sent_unseen)).toBeNull();
    expect(withdrawButton()).toBeNull();
  });

  it("found in a block once: a later 'not in a block' from a lagging instance does not offer it again", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.fetchTxSeen.mockReset();
    m.fetchTxSeen.mockResolvedValueOnce(true);
    m.fetchTxSeen.mockResolvedValue(false);
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const port = renderPanel();
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);
    await ticks(PAST_UNSEEN_TICKS + 2);
    expect(screen.getByText(en.withdraw_sent_waiting)).toBeTruthy();
    expect(screen.queryByText(en.withdraw_sent_unseen)).toBeNull();
    expect(withdrawButton()).toBeNull();
  });

  it("a clock stepped back does not drop the reads made after the step", async () => {
    // The mount read is taken at T. The clock then goes back an hour (NTP, a
    // laptop waking). Ordered by `Date.now()`, every read after that started
    // "before" the one on screen and was dropped, so the balance gone never
    // showed and the door stayed on "waiting".
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const port = renderPanel();
    await waitFor(() => expect(m.getStakeAccountState).toHaveBeenCalledTimes(1));
    await screen.findByRole("button", { name: en.withdraw_rewards });
    vi.setSystemTime(Date.now() - 3_600_000);
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);

    m.getStakeAccountState.mockResolvedValue(account(BigInt(0), "drep_always_abstain"));
    await ticks(1);
    expect(await screen.findByText(en.withdraw_no_rewards)).toBeTruthy();
    expect(screen.queryByText(en.withdraw_sent_waiting)).toBeNull();
  });
});

/**
 * Issue #72. Three gaps in the held-withdrawal door: the door waited on the
 * wall clock (a clock stepped back after the send held it for the length of
 * the step — pinned above), Confirm on the review screen did not re-check
 * `held`, and nothing re-rendered the panel while the door was open, so the
 * record never reached `released` until the panel mounted again.
 */
describe("#72: the confirm re-check and the release while the panel stays open", () => {
  /** The panel with a withdrawal record already in `unseen`, as the parent hands it down. */
  const renderWithSentWithdrawal = (sent: SentWithdrawal, settled: ReturnType<typeof vi.fn>) => {
    const port = makePort();
    render(
      wrap(
        <Harness port={port} uncertainHash={null} onSettled={settled} initialWithdrawal={sent} />,
      ),
    );
    return port;
  };

  it("Confirm on an open review does not send a second withdrawal once the door goes back to held", async () => {
    // The door is `unseen` (not in a block past ten minutes), so the review
    // opens. While it sits open, the look-up finds the transaction in a block:
    // the door goes back to `held`, and the Confirm behind it must not send a
    // second withdrawal the node would refuse.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    m.fetchTxSeen.mockResolvedValue(false);
    const settled = vi.fn();
    const sent: SentWithdrawal = {
      account: ACCOUNT,
      network: NETWORK,
      amount: REWARDS,
      sentAt: Date.now(),
      // Asked past the ten-minute threshold: the first look-up on mount says
      // "not in a block", so the door is `unseen` and offered again.
      sentMono: performance.now() - DELEGATION_UNSEEN_MS - 60_000,
      readSeq: 0,
      txHash: TX_HASH.toLowerCase(),
    };
    const port = renderWithSentWithdrawal(sent, settled);
    expect(await screen.findByText(en.withdraw_sent_unseen)).toBeTruthy();

    // The door is offered again; the review opens on it.
    fireEvent.click(withdrawButton()!);
    await screen.findByText(en.withdraw_review_title);

    // The look-up now finds the transaction in a block: back to `held`. The
    // review screen stays up (it has no line of its own for the door), so the
    // state shows through what Confirm does with it.
    m.fetchTxSeen.mockResolvedValue(true);
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });

    // Confirm behind the held door: refused, the review closed, nothing
    // signed, and the closed door's waiting line is what is left on screen.
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: en.confirm_withdraw }));
    await waitFor(() => expect(m.toastError).toHaveBeenCalledWith(en.withdraw_sent_waiting));
    expect(port.signAndSubmit).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(en.withdraw_review_title)).toBeNull());
    expect(await screen.findByText(en.withdraw_sent_waiting)).toBeTruthy();
    expect(withdrawButton()).toBeNull();
  });

  it("releases the record while the panel stays open, once the validity window closes", async () => {
    // The balance moved (the door opened), and the panel stayed on screen:
    // the re-read above stops in `open`, so without a clock of its own the
    // record could never reach `released` and the parent carried it until the
    // next mount.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    m.getStakeAccountState.mockResolvedValue(account(REWARDS, "drep_always_abstain"));
    const settled = vi.fn();
    const port = renderPanel(makePort(), null, settled);
    await withdrawThroughUi(port);
    await screen.findByText(en.withdraw_sent_waiting);

    // A read after the send shows the balance gone: the door opens.
    m.getStakeAccountState.mockResolvedValue(account(BigInt(0), "drep_always_abstain"));
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(await screen.findByText(en.withdraw_no_rewards)).toBeTruthy();
    expect(screen.queryByText(en.withdraw_sent_waiting)).toBeNull();

    // The window closes with the panel still open: the record goes, handed
    // back once, so the parent stops carrying it.
    await act(async () => {
      vi.advanceTimersByTime(WITHDRAWAL_WATCH_LIMIT_MS);
    });
    await waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
    expect(settled).toHaveBeenCalledWith(TX_HASH);
    expect(screen.queryByText(en.withdraw_sent_waiting)).toBeNull();
  });
});
