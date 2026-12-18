// @vitest-environment happy-dom
/**
 * The mainnet switch (`mainnetGate.ts`) on the three screens that ask for a
 * signature: Send, Staking and Governance.
 *
 * On mainnet, while the host has not called `setMainnetSpending(true)`, each
 * screen is replaced by one sentence: no field, no button, nothing built and
 * nothing handed to the wallet to sign. With the switch on, and on the test
 * networks whatever the switch says, the screen is the ordinary one. Both
 * directions are pinned for every screen, so neither "blocked everywhere" nor
 * "blocked nowhere" passes.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, screen, waitFor, configure, act } from "@testing-library/react";
import i18next, { type i18n as I18n } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import type { ReactNode } from "react";
import en from "../../../../locales/en/wallet.json";
import type { PhoenixNetwork, WalletPort } from "@/lib/cardano";
import { setMainnetSpending } from "@/lib/cardano/mainnetGate";

const ACCOUNT = "stake_test1uqtestaccount";
const CHANGE_HEX = "60" + "11".repeat(28);

const m = vi.hoisted(() => ({
  getStakeAccountState: vi.fn(),
  searchPools: vi.fn(),
  buildDelegation: vi.fn(),
  buildWithdrawal: vi.fn(),
  buildVoteDelegation: vi.fn(),
  getVoteDelegationState: vi.fn(),
  buildMultiSend: vi.fn(),
  buildSendOutputs: vi.fn(),
}));

// Same waits as the other panel suites: a chain of mocked awaits plus a full
// render can run past the 1 s default when several workers share the CPU.
configure({ asyncUtilTimeout: 5000 });

vi.mock("@/lib/cardano/staking", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    getStakeAccountState: m.getStakeAccountState,
    searchPools: m.searchPools,
    buildDelegation: m.buildDelegation,
    buildWithdrawal: m.buildWithdrawal,
    rewardAddressFromHex: () => ({ getBech32: () => ACCOUNT, stakeCredential: {} }),
  };
});
vi.mock("@/lib/cardano/governance", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    listDReps: async () => [],
    listGovActions: async () => [],
    getVoteDelegationState: m.getVoteDelegationState,
    rewardAddressFrom: () => ({ getBech32: () => ACCOUNT }),
    buildVoteDelegation: m.buildVoteDelegation,
    parseDRepId: (x: string) => x,
  };
});
vi.mock("@/lib/cardano/send", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, buildMultiSend: m.buildMultiSend, buildSendOutputs: m.buildSendOutputs };
});
vi.mock("@/lib/cardano", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    fetchProtocolParams: async () => ({}),
    fetchTipSlot: async () => 1000,
    fetchTxSeen: async () => false,
  };
});
vi.mock("@/lib/toast", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, toastSuccess: vi.fn(), toastError: vi.fn(), toastApiError: vi.fn() };
});

import { SendPanel } from "../SendPanel";
import { StakingPanel } from "../StakingPanel";
import { GovernancePanel } from "../GovernancePanel";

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
  for (const fn of Object.values(m)) fn.mockReset();
  m.getStakeAccountState.mockResolvedValue({
    registered: true,
    delegatedPoolId: "pool1testpoolxyz9",
    rewardsAvailable: BigInt(0),
    delegatedDRep: null,
  });
  m.searchPools.mockResolvedValue([]);
  m.getVoteDelegationState.mockResolvedValue({ found: true, status: "registered", delegatedDRep: null });
});

afterEach(() => {
  cleanup();
  // The switch is module state: leave it off so no other suite inherits it.
  setMainnetSpending(false);
});

function makePort() {
  return {
    kind: "local",
    getInputs: vi.fn(async () => [{}]),
    getRewardAddressHex: vi.fn(async () => "e0" + "22".repeat(28)),
    getDrepKeyHashHex: vi.fn(async () => "33".repeat(28)),
    signAndSubmit: vi.fn(async () => "ab".repeat(32)),
    signData: vi.fn(async () => ({})),
  } as unknown as WalletPort & {
    signAndSubmit: ReturnType<typeof vi.fn>;
    getDrepKeyHashHex: ReturnType<typeof vi.fn>;
  };
}

const wrap = (ui: ReactNode) => <I18nextProvider i18n={i18n}>{ui}</I18nextProvider>;

const lock = { uncertainHash: null, onUncertain: () => {} };

const screens: Record<string, (port: WalletPort, network: PhoenixNetwork) => ReactNode> = {
  Send: (port, network) => <SendPanel port={port} network={network} changeAddress={CHANGE_HEX} {...lock} />,
  Staking: (port, network) => (
    <StakingPanel
      port={port}
      network={network}
      changeAddress={CHANGE_HEX}
      {...lock}
      sentDelegation={null}
      onDelegationSent={() => {}}
      onDelegationSettled={() => {}}
      sentWithdrawal={null}
      onWithdrawalSent={() => {}}
      onWithdrawalSettled={() => {}}
      sentVoteDelegation={null}
      onVoteDelegationSent={() => {}}
      onVoteDelegationLanded={() => {}}
    />
  ),
  Governance: (port, network) => (
    <GovernancePanel
      port={port}
      network={network}
      changeAddress={CHANGE_HEX}
      {...lock}
      sentVoteDelegation={null}
      onVoteDelegationSent={() => {}}
      onVoteDelegationLanded={() => {}}
    />
  ),
};

/** What the ordinary screen draws once its reads have answered. */
const ordinary: Record<string, () => Promise<unknown>> = {
  Send: async () => {
    expect(await screen.findByText(en.recipients_title)).toBeTruthy();
    expect(screen.getByPlaceholderText("addr...")).toBeTruthy();
  },
  Staking: async () => {
    expect(await screen.findByRole("button", { name: en.withdraw_rewards })).toBeTruthy();
  },
  Governance: async () => {
    expect(await screen.findByRole("button", { name: en.gov_abstain })).toBeTruthy();
  },
};

/** Let the mount-time reads settle, so anything they would trigger has run. */
const settle = () => act(async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
});

for (const name of Object.keys(screens)) {
  describe(`${name} on mainnet, switch off (the default)`, () => {
    it("shows the sentence and nothing that can be signed", async () => {
      const port = makePort();
      render(wrap(screens[name]!(port, 1)));
      const blocked = await screen.findByTestId("mainnet-blocked");
      expect(blocked.textContent).toBe(en.mainnet_spending_blocked);
      await settle();
      expect(screen.queryAllByRole("button")).toHaveLength(0);
      expect(screen.queryAllByRole("textbox")).toHaveLength(0);
      expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
      expect(port.signAndSubmit).not.toHaveBeenCalled();
      expect(m.buildMultiSend).not.toHaveBeenCalled();
      expect(m.buildDelegation).not.toHaveBeenCalled();
      expect(m.buildWithdrawal).not.toHaveBeenCalled();
      expect(m.buildVoteDelegation).not.toHaveBeenCalled();
    });

    it("asks the wallet and the indexer nothing at all", async () => {
      const port = makePort() as ReturnType<typeof makePort> & Record<string, ReturnType<typeof vi.fn>>;
      render(wrap(screens[name]!(port, 1)));
      await screen.findByTestId("mainnet-blocked");
      await settle();
      expect(port.getInputs).not.toHaveBeenCalled();
      expect(port.getRewardAddressHex).not.toHaveBeenCalled();
      expect(port.getDrepKeyHashHex).not.toHaveBeenCalled();
      expect(port.signData).not.toHaveBeenCalled();
      expect(m.getStakeAccountState).not.toHaveBeenCalled();
      expect(m.getVoteDelegationState).not.toHaveBeenCalled();
      expect(m.searchPools).not.toHaveBeenCalled();
    });
  });

  describe(`${name} on mainnet, switch on`, () => {
    it("is the ordinary screen", async () => {
      setMainnetSpending(true);
      render(wrap(screens[name]!(makePort(), 1)));
      await ordinary[name]!();
      expect(screen.queryByTestId("mainnet-blocked")).toBeNull();
    });
  });

  describe(`${name} on mainnet, switch given a truthy non-true value`, () => {
    it("stays blocked", async () => {
      setMainnetSpending("true" as unknown as boolean);
      render(wrap(screens[name]!(makePort(), 1)));
      expect(await screen.findByTestId("mainnet-blocked")).toBeTruthy();
    });
  });

  for (const network of [0, 2] as const) {
    describe(`${name} on ${network === 0 ? "Preprod" : "Preview"}, switch off`, () => {
      it("is the ordinary screen", async () => {
        render(wrap(screens[name]!(makePort(), network)));
        await ordinary[name]!();
        expect(screen.queryByTestId("mainnet-blocked")).toBeNull();
      });
    });
  }

  describe(`${name}: turning the switch off again`, () => {
    it("blocks mainnet on the next mount", async () => {
      setMainnetSpending(true);
      const first = render(wrap(screens[name]!(makePort(), 1)));
      await ordinary[name]!();
      first.unmount();
      setMainnetSpending(false);
      render(wrap(screens[name]!(makePort(), 1)));
      expect(await screen.findByTestId("mainnet-blocked")).toBeTruthy();
      await waitFor(() => expect(screen.queryAllByRole("button")).toHaveLength(0));
    });
  });
}

/**
 * A vote delegation sent while the switch was on, still in flight when the
 * host turns the switch off.
 *
 * The blocked screen mounts none of the Staking panel, so the panel's own
 * "has it landed?" read does not run while it is blocked. What must hold: the
 * record is neither ended nor reported as landed while blocked (the panel
 * cannot know), and once the switch is on again the same record is picked up
 * and ends on the first read that shows the choice.
 */
describe("Staking: an in-flight vote delegation across the switch going off and on", () => {
  const DREP = "drep1inflighttarget";
  const sent = {
    account: ACCOUNT,
    network: 1 as PhoenixNetwork,
    sentAt: Date.now() - 60_000,
    txHash: "cd".repeat(32),
    drepBefore: null,
    target: DREP,
  };
  const staking = (port: WalletPort, onLanded: () => void) => (
    <StakingPanel
      port={port}
      network={1}
      changeAddress={CHANGE_HEX}
      {...lock}
      sentDelegation={null}
      onDelegationSent={() => {}}
      onDelegationSettled={() => {}}
      sentWithdrawal={null}
      onWithdrawalSent={() => {}}
      onWithdrawalSettled={() => {}}
      sentVoteDelegation={sent}
      onVoteDelegationSent={() => {}}
      onVoteDelegationLanded={onLanded}
    />
  );

  it("is left alone while blocked, and ends once the screen is back and the chain shows it", async () => {
    m.getStakeAccountState.mockResolvedValue({
      registered: true,
      delegatedPoolId: "pool1testpoolxyz9",
      rewardsAvailable: BigInt(0),
      delegatedDRep: DREP,
    });
    const onLanded = vi.fn();

    // Switch off: the sentence, no read, and the record is not touched.
    const blocked = render(wrap(staking(makePort(), onLanded)));
    expect(await screen.findByTestId("mainnet-blocked")).toBeTruthy();
    await settle();
    expect(m.getStakeAccountState).not.toHaveBeenCalled();
    expect(onLanded).not.toHaveBeenCalled();
    blocked.unmount();

    // Switch on again: the same record is read against the chain and ends.
    setMainnetSpending(true);
    render(wrap(staking(makePort(), onLanded)));
    await waitFor(() => expect(onLanded).toHaveBeenCalledWith(sent.txHash));
  });
});
