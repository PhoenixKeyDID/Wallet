// @vitest-environment happy-dom
/**
 * The custody panel against entries the server sent incomplete.
 *
 * Two outcomes are wrong and look alike from outside: the page crashing on a
 * missing `addresses`, and an unread balance shown as an empty wallet. Each case
 * checks the sentence shown AND that no balance card appears beside it.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";
import i18next, { type i18n as I18n } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../../../../locales/en/wallet.json";

const m = vi.hoisted(() => ({ all: vi.fn(), balance: vi.fn() }));

vi.mock("@/lib/wallet", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getAllWallets: () => m.all(),
}));
vi.mock("../ImportedWalletsPanel", () => ({ ImportedWalletsPanel: () => null }));
vi.mock("../BalanceView", () => ({
  BalanceView: (p: unknown) => {
    m.balance(p);
    return <div data-testid="balance" />;
  },
}));

import { PhoenixCustodyPanel } from "../PhoenixCustodyPanel";

const ADDRESS = "addr1zcustody";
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
  m.all.mockReset();
  m.balance.mockReset();
});
afterEach(cleanup);

function resolveWith(entry: Record<string, unknown> | null) {
  m.all.mockResolvedValue({ wallets: entry ? [{ kind: "phoenix", ...entry }] : [] });
  render(
    <I18nextProvider i18n={i18n}>
      <PhoenixCustodyPanel did="did:phoenix:preprod:7f3a" />
    </I18nextProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: en.resolve_custody }));
}

describe("PhoenixCustodyPanel — incomplete entries", () => {
  it.each([
    ["no addresses field", {}],
    ["addresses null", { addresses: null }],
    ["fixed null", { addresses: { fixed: null } }],
    ["fixed blank", { addresses: { fixed: "  " } }],
    ["fixed not text", { addresses: { fixed: 7 } }],
  ])("%s: says the address was not read, and shows no balance", async (_name, part) => {
    resolveWith({ ...part, balances: { lovelace: "0" } });
    await screen.findByText(en.custody_address_unread);
    expect(screen.queryByTestId("balance")).toBeNull();
    expect(screen.queryByText(en.phoenix_no_backend)).toBeNull();
  });

  it.each([
    ["no balances field", {}],
    ["lovelace null", { balances: { lovelace: null } }],
    ["lovelace not a quantity", { balances: { lovelace: "n/a" } }],
    ["a token not a quantity", { balances: { lovelace: "5", lamp: "1.5" } }],
    // Parsed from the wire text, as the client does: JSON.parse turns 36000000000000001 into
    // 36000000000000000, so the panel cannot tell a rounded number from a true one past 2^53.
    ["lovelace a JSON number past 2^53", JSON.parse('{"balances":{"lovelace":36000000000000001}}')],
    ["RING under both names with two figures", { balances: { lovelace: "5", ring: "7", carp: "8" } }],
    ["a token a JSON number past 2^53", JSON.parse('{"balances":{"lovelace":"5","lamp":9007199254740993}}')],
  ])("%s: shows the address, never a zero balance", async (_name, part) => {
    resolveWith({ addresses: { fixed: ADDRESS }, ...part });
    await screen.findByText(en.custody_balance_unread);
    expect(screen.getByText(ADDRESS)).toBeTruthy();
    expect(screen.queryByTestId("balance")).toBeNull();
  });

  it.each([
    ["the old key", { carp: "7" }],
    ["the new key", { ring: "7" }],
    ["both keys, one figure", { ring: "7", carp: "7" }],
  ])("RING sent under %s is shown once, as RING", async (_name, keys) => {
    resolveWith({ addresses: { fixed: ADDRESS }, balances: { lovelace: "5", ...keys } });
    await screen.findByTestId("balance");
    expect(m.balance).toHaveBeenLastCalledWith(
      expect.objectContaining({
        assets: [{ unit: "ring", policyId: "ring", assetNameHex: "52494e47", quantity: BigInt(7) }],
      }),
    );
  });

  it("a complete entry reaches the balance card unchanged", async () => {
    resolveWith({ addresses: { fixed: ADDRESS }, balances: { lovelace: "36000000000000001", lamp: "2", carp: null } });
    await screen.findByTestId("balance");
    expect(m.balance).toHaveBeenLastCalledWith({
      lovelace: BigInt("36000000000000001"),
      assets: [{ unit: "lamp", policyId: "lamp", assetNameHex: "4c414d50", quantity: BigInt(2) }],
      network: 1,
      address: ADDRESS,
      showReceive: true,
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["padded mainnet address", `  ${ADDRESS}  `, ADDRESS, 1],
    ["testnet address", "addr_test1zcustody", "addr_test1zcustody", 0],
  ])("%s: the card gets the trimmed address and its network", async (_name, sent, shown, network) => {
    resolveWith({ addresses: { fixed: sent }, balances: { lovelace: 7 } });
    await screen.findByTestId("balance");
    expect(m.balance).toHaveBeenLastCalledWith(
      expect.objectContaining({ lovelace: BigInt(7), address: shown, network }),
    );
  });

  it("no phoenix entry still reads as no wallet", async () => {
    resolveWith(null);
    await screen.findByText(en.phoenix_no_backend);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
