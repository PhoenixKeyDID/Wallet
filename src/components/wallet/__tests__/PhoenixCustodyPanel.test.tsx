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

const m = vi.hoisted(() => ({ all: vi.fn(), balance: vi.fn(), api: vi.fn() }));

vi.mock("@/lib/wallet", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getAllWallets: () => m.all(),
}));
// The vault is read for real through the HTTP client, so its reply shape is under test.
vi.mock("@/lib/api", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  apiFetch: (path: string) => m.api(path),
}));
vi.mock("../ImportedWalletsPanel", () => ({ ImportedWalletsPanel: () => null }));
vi.mock("../BalanceView", () => ({
  BalanceView: (p: unknown) => {
    m.balance(p);
    return <div data-testid="balance" />;
  },
}));

import { ApiError } from "@/lib/api";
import { PhoenixCustodyPanel } from "../PhoenixCustodyPanel";

const noVault = () => new ApiError({ status: 404, code: "not_found", rawCode: 1351, message: "" });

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
  m.api.mockReset().mockRejectedValue(noVault());
});
afterEach(cleanup);

function resolveWith(entry: Record<string, unknown> | null, status?: unknown) {
  m.all.mockResolvedValue({ wallets: entry ? [{ kind: "phoenix", ...entry }] : [], token_status: status });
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
    ["RING not a quantity", { balances: { lovelace: "5", lamp: "1", ring: "x" } }],
    ["a token a JSON number past 2^53", JSON.parse('{"balances":{"lovelace":"5","lamp":9007199254740993}}')],
  ])("%s: shows the address, never a zero balance", async (_name, part) => {
    resolveWith({ addresses: { fixed: ADDRESS }, ...part });
    await screen.findByText(en.custody_balance_unread);
    expect(screen.getByText(ADDRESS)).toBeTruthy();
    expect(screen.queryByTestId("balance")).toBeNull();
  });

  it.each([
    ["RING missing", { lamp: "0" }, "RING"],
    ["RING null", { lamp: "0", ring: null }, "RING"],
    ["LAMP missing", { ring: "0" }, "LAMP"],
    ["both missing", {}, "LAMP, RING"],
  ])("%s: names it as not read, and keeps the rest of the balance", async (_name, tokens, named) => {
    resolveWith({ addresses: { fixed: ADDRESS }, balances: { lovelace: "5", ...tokens } });
    await screen.findByText(en.custody_tokens_unread.replace("{{tokens}}", named));
    const { assets } = m.balance.mock.lastCall![0] as { assets: { unit: string }[] };
    expect(assets.map((a) => a.unit)).toEqual(Object.keys(tokens).filter((k) => tokens[k as keyof typeof tokens] !== null));
  });

  it.each([
    ["the 0 the backend sends", { lamp: "4", ring: "0" }],
    ["no figure at all", { lamp: "4" }],
  ])("RING not minted, with %s: says so instead of a 0", async (_name, tokens) => {
    resolveWith({ addresses: { fixed: ADDRESS }, balances: { lovelace: "5", ...tokens } }, { lamp: "enabled", ring: "not_minted" });
    await screen.findByText(en.custody_tokens_not_minted.replace("{{tokens}}", "RING"));
    expect(screen.queryByRole("alert")).toBeNull();
    const { assets } = m.balance.mock.lastCall![0] as { assets: { unit: string }[] };
    expect(assets.map((a) => a.unit)).toEqual(["lamp"]);
  });

  it.each([
    ["no status (an older backend)", undefined, "0"],
    ["a null status", null, "0"],
    ["a status of another shape", "not_minted", "0"],
    ["a word this version does not know", { ring: "paused" }, "0"],
    ["an amount the status contradicts", { ring: "not_minted" }, "7"],
  ])("%s: the figure is shown as sent", async (_name, status, ring) => {
    resolveWith({ addresses: { fixed: ADDRESS }, balances: { lovelace: "5", lamp: "0", ring } }, status);
    await screen.findByTestId("balance");
    expect(m.balance).toHaveBeenLastCalledWith(
      expect.objectContaining({ assets: expect.arrayContaining([expect.objectContaining({ unit: "ring", quantity: BigInt(ring) })]) }),
    );
    expect(screen.queryByText(en.custody_tokens_not_minted.replace("{{tokens}}", "RING"))).toBeNull();
  });

  it("a complete entry reaches the balance card unchanged", async () => {
    resolveWith({ addresses: { fixed: ADDRESS }, balances: { lovelace: "36000000000000001", lamp: "2", ring: "3" } });
    await screen.findByTestId("balance");
    expect(m.balance).toHaveBeenLastCalledWith({
      lovelace: BigInt("36000000000000001"),
      assets: [
        { unit: "lamp", policyId: "lamp", assetNameHex: "4c414d50", quantity: BigInt(2), decimals: 6 },
        { unit: "ring", policyId: "ring", assetNameHex: "52494e47", quantity: BigInt(3), decimals: 9 },
      ],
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

describe("PhoenixCustodyPanel — LAMP in the Wakeme vault", () => {
  const wallet = { addresses: { fixed: ADDRESS }, balances: { lovelace: "5", lamp: "0", ring: "0" } };

  it.each([
    ["days that could not be worked out", { owned_lamp: 1500000, conditional_lamp: 1001000000, pending_settle: null }, true],
    [
      "a thread that could not be read",
      { owned_lamp: 1500000, conditional_lamp: 1001000000, pending_settle: null, pending_settle_unavailable: { code: "MAGIC_THREAD_UNREADABLE" } },
      true,
    ],
    [
      "a vault without daily settlement",
      { owned_lamp: 1500000, conditional_lamp: 1001000000, pending_settle: null, pending_settle_unavailable: { code: "VAULT_NOT_V6" } },
      false,
    ],
    [
      "days not yet settled",
      { owned_lamp: "1500000", conditional_lamp: "9", pending_settle: { effective_conditional_lamp: "1001000000", needs_repin: false } },
      false,
    ],
    [
      "days waiting for a repin",
      {
        owned_lamp: "1500000",
        conditional_lamp: "9",
        pending_settle: { effective_conditional_lamp: "1001000000", needs_repin: true, days_waiting_repin: 5 },
      },
      true,
    ],
  ])("%s: shows both amounts in LAMP, apart from the balance", async (_name, vault, estimated) => {
    m.api.mockResolvedValue(vault);
    resolveWith(wallet);
    await screen.findByText(en.vault_title);
    expect(m.api).toHaveBeenCalledWith("/wakeme/vault/did%3Aphoenix%3Apreprod%3A7f3a");
    expect(screen.getByText(en.vault_locked).nextElementSibling?.textContent).toBe("1001 LAMP");
    expect(screen.queryByText(en.vault_estimated) !== null).toBe(estimated);
    expect(screen.getByText(en.vault_owned).nextElementSibling?.textContent).toBe("1.5 LAMP");
    expect(m.balance).toHaveBeenLastCalledWith(
      expect.objectContaining({ assets: expect.arrayContaining([expect.objectContaining({ unit: "lamp", quantity: BigInt(0) })]) }),
    );
  });

  it("a vault that never answers does not hold the balance back", async () => {
    m.api.mockReturnValue(new Promise(() => {}));
    resolveWith(wallet);
    await screen.findByTestId("balance");
    expect(screen.queryByText(en.vault_title)).toBeNull();
  });

  it("no vault: shows no line about it", async () => {
    resolveWith(wallet);
    await screen.findByTestId("balance");
    expect(screen.queryByText(en.vault_title)).toBeNull();
    expect(screen.queryByText(en.vault_unread)).toBeNull();
  });

  it.each([
    ["another 404", new ApiError({ status: 404, code: "not_found", rawCode: 2002, message: "" })],
    ["that code without the 404", new ApiError({ status: 500, code: "http_500", rawCode: 1351, message: "" })],
    ["no reply", new ApiError({ status: 0, code: "network_error", message: "" })],
  ])("%s: says the vault was not read, and keeps the balance", async (_name, err) => {
    m.api.mockRejectedValue(err);
    resolveWith(wallet);
    await screen.findByText(en.vault_unread);
    expect(screen.getByTestId("balance")).toBeTruthy();
    expect(screen.queryByText(en.vault_title)).toBeNull();
  });

  it.each([
    ["empty", undefined],
    ["no owned amount", { conditional_lamp: 1, pending_settle: null }],
    ["a fractional amount", { owned_lamp: 1, conditional_lamp: 1.5, pending_settle: null }],
    ["no pending settlement field", { owned_lamp: 1, conditional_lamp: 1 }],
    ["a pending settlement of another shape", { owned_lamp: 1, conditional_lamp: 1, pending_settle: false }],
    ["a pending settlement without its figure", { owned_lamp: 1, conditional_lamp: 1, pending_settle: {} }],
  ])("a reply that is %s: says the vault was not read, never 0", async (_name, reply) => {
    m.api.mockResolvedValue(reply);
    resolveWith(wallet);
    await screen.findByText(en.vault_unread);
    expect(screen.queryByText(en.vault_title)).toBeNull();
  });
});

describe("AssetList", () => {
  it("divides only where the caller vouches for the token", async () => {
    const { AssetList } = await vi.importActual<typeof import("../BalanceView")>("../BalanceView");
    const row = { policyId: "lamp", assetNameHex: "4c414d50", quantity: BigInt(1001000000) };
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <AssetList assets={[{ ...row, unit: "a", decimals: 6 }, { ...row, unit: "b" }, { ...row, unit: "c", decimals: 9 }]} />
      </I18nextProvider>,
    );
    expect([...container.querySelectorAll("li > span:last-child")].map((e) => e.textContent)).toEqual([
      "1001",
      "1001000000",
      "1.001",
    ]);
  });
});
