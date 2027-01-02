// @vitest-environment happy-dom
/**
 * Restoring an existing phrase is closed (`../phraseRestore.ts`) until the
 * community has attacked the wallet in Firetry.
 *
 * This file runs with the shipped constant. The other panel suites open it with
 * a mock, so the restore flow itself stays tested for the day it opens again.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../../../../locales/en/wallet.json";

type Saved = {
  id: string;
  label: string;
  vault: unknown;
  firstAddress: string;
  network: number;
  createdAt: string;
  accountIndex: number;
  derivation?: "cip1852";
};

const ctx = vi.hoisted(() => ({
  wallets: [] as Saved[],
  /** What each account was asked to be derived with. */
  derivations: [] as unknown[],
  /** How many times the idle lock was told someone is there. */
  touches: 0,
  ADDRESS: "addr_test1qlocktestaddress0000000000000000000000000000000000000000000",
}));

vi.mock("@/lib/keystore/storage", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  isExtensionContext: () => true,
  vaultStore: () => ({
    list: async () => ctx.wallets,
    get: async (id: string) => ctx.wallets.find((w) => w.id === id),
    put: async () => {},
    edit: async () => true,
    remove: async () => {},
  }),
}));
vi.mock("@/lib/keystore/session", async (orig) => {
  const real = (await orig()) as { WalletSession: { prototype: { touch(): void } } };
  const proto = real.WalletSession.prototype;
  const touch = proto.touch;
  proto.touch = function (this: unknown) {
    ctx.touches += 1;
    touch.call(this);
  };
  return real;
});
vi.mock("@/lib/keystore", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  openVault: async () => new Uint8Array(16),
  accountFromEntropy: async (_e: Uint8Array, index: number, network: number, _depth: unknown, derivation: unknown) => {
    ctx.derivations.push(derivation);
    return {
      index,
      network,
      external: [{ address: ctx.ADDRESS }],
      internal: [],
      nonStandardAddresses: derivation === "library",
      wipe: () => {},
    };
  },
  primaryAddress: () => ctx.ADDRESS,
  allAddresses: () => [ctx.ADDRESS],
  localPort: () => ({ kind: "local" }),
  changeAddressHexFor: async () => "00".repeat(57),
}));
// Mounted once the account is ready; its own suites cover what it draws.
vi.mock("../WalletTabs", () => ({ WalletTabs: () => null }));
vi.mock("@/lib/cardano", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  fetchAddressBalance: async () => ({ lovelace: BigInt(0), assets: [] }),
}));

import { LocalWalletPanel } from "../LocalWalletPanel";

const saved: Saved = {
  id: "w1",
  label: "Daily",
  vault: {},
  firstAddress: ctx.ADDRESS,
  network: 0,
  createdAt: "2026-12-28T00:00:00.000Z",
  accountIndex: 0,
};

afterEach(() => {
  cleanup();
  ctx.wallets = [];
  ctx.derivations = [];
});

async function show(layout: "page" | "popup") {
  const i = i18next.createInstance();
  await i.use(initReactI18next).init({
    lng: "en",
    defaultNS: "wallet",
    ns: ["wallet"],
    resources: { en: { wallet: en } },
    interpolation: { escapeValue: false },
  });
  return render(
    <I18nextProvider i18n={i}>
      <LocalWalletPanel layout={layout} />
    </I18nextProvider>,
  );
}

/** No box a phrase could be typed into, and no button that leads to one. */
function expectNoWayIn(container: HTMLElement) {
  expect(container.querySelector("textarea")).toBeNull();
  expect(screen.queryByRole("button", { name: en.local_restore_cta })).toBeNull();
  expect(screen.queryByRole("button", { name: en.local_words_next })).toBeNull();
}

async function unlock() {
  fireEvent.change(await screen.findByLabelText(en.local_password), { target: { value: "any-password-1" } });
  fireEvent.click(screen.getByRole("button", { name: en.local_unlock_cta }));
  await screen.findByRole("button", { name: en.local_lock_cta });
}

describe.each(["page", "popup"] as const)("%s: restoring an existing wallet is closed", (layout) => {
  it("says so where the button was, and still creates a new wallet", async () => {
    const { container } = await show(layout);
    expect(await screen.findByText(en.local_restore_locked_title)).toBeTruthy();
    expect(screen.getByText(en.local_restore_locked_body)).toBeTruthy();
    expectNoWayIn(container);
    fireEvent.click(screen.getByRole("button", { name: en.local_create_cta }));
    expect(screen.queryByText(en.local_restore_locked_title)).toBeNull();
  });

  it("Forgot password? answers with where the funds are, not with a phrase box", async () => {
    ctx.wallets = [saved];
    const { container } = await show(layout);
    if (layout === "page") fireEvent.click(await screen.findByRole("button", { name: en.local_unlock_cta }));
    fireEvent.click(await screen.findByRole("button", { name: en.local_forgot_password_locked }));
    expect(screen.getByText(en.local_forgot_password_locked_note)).toBeTruthy();
    expect(screen.getByText(en.local_restore_locked_title)).toBeTruthy();
    expectNoWayIn(container);
    fireEvent.click(screen.getByRole("button", { name: en.popup_back }));
    expect(screen.queryByText(en.local_forgot_password_locked_note)).toBeNull();
  });

  it.each([
    ["saved before the derivation was corrected: a 0 balance elsewhere is explained", undefined],
    ["saved since: nothing extra to say", "cip1852"],
  ] as const)("Forgot password?, %s", async (_name, derivation) => {
    ctx.wallets = [{ ...saved, derivation }];
    await show(layout);
    if (layout === "page") fireEvent.click(await screen.findByRole("button", { name: en.local_unlock_cta }));
    fireEvent.click(await screen.findByRole("button", { name: en.local_forgot_password_locked }));
    expect(screen.getByText(en.local_forgot_password_locked_note)).toBeTruthy();
    expect(screen.queryAllByText(en.local_forgot_password_older_note)).toHaveLength(derivation ? 0 : 1);
  });

  it("typing counts as being there: the idle lock starts over", async () => {
    ctx.wallets = [saved];
    await show(layout);
    if (layout === "page") fireEvent.click(await screen.findByRole("button", { name: en.local_unlock_cta }));
    const box = await screen.findByLabelText(en.local_password);
    const before = ctx.touches;
    fireEvent.keyDown(box, { key: "a" });
    expect(ctx.touches).toBe(before + 1);
  });
});

describe("how much to send here", () => {
  it("popup: in the line that is always on the first screen, and above the receive address", async () => {
    ctx.wallets = [saved];
    await show("popup");
    expect(en.popup_risk_summary).toContain("Snow Drop");
    expect(await screen.findByText(en.popup_risk_summary)).toBeTruthy();
    await unlock();
    expect(screen.queryByText(en.snow_drop_amount_note)).toBeNull();
    const receive = screen.getByRole("button", { name: en.tab_receive }) as HTMLButtonElement;
    await waitFor(() => expect(receive.disabled).toBe(false));
    fireEvent.click(receive);
    expect(screen.getByText(en.snow_drop_amount_note)).toBeTruthy();
  });

  it("page: before a wallet is made, and beside the address once it is open", async () => {
    ctx.wallets = [saved];
    await show("page");
    expect(await screen.findByText(en.snow_drop_amount_note)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: en.local_unlock_cta }));
    expect(screen.queryByText(en.snow_drop_amount_note)).toBeNull();
    const pw = document.querySelector('input[type="password"]') as HTMLInputElement;
    fireEvent.change(pw, { target: { value: "any-password-1" } });
    fireEvent.click(screen.getByRole("button", { name: en.local_unlock_cta }));
    await screen.findByRole("button", { name: en.local_lock_cta });
    expect(screen.getByText(en.snow_drop_amount_note)).toBeTruthy();
  });
});

describe.each(["page", "popup"] as const)("%s: a wallet saved before the derivation was corrected", (layout) => {
  async function open(w: Saved) {
    ctx.wallets = [w];
    await show(layout);
    if (layout === "page") fireEvent.click(await screen.findByRole("button", { name: en.local_unlock_cta }));
    await unlock();
  }

  it("opens the way it was made, and says when the phrase would not find it elsewhere", async () => {
    await open(saved);
    expect(ctx.derivations).toEqual(["library"]);
    expect(screen.getByText(en.local_nonstandard_title)).toBeTruthy();
    expect(screen.getByText(en.local_nonstandard_body)).toBeTruthy();
  });

  it("on mainnet, where sending is off, does not tell the person to send", async () => {
    await open({ ...saved, network: 1 });
    expect(screen.getByText(en.local_nonstandard_blocked_title)).toBeTruthy();
    expect(screen.getByText(en.local_nonstandard_blocked_body)).toBeTruthy();
    expect(screen.queryByText(en.local_nonstandard_body)).toBeNull();
  });

  it("a wallet saved since opens the standard way, with nothing to say", async () => {
    await open({ ...saved, derivation: "cip1852" });
    expect(ctx.derivations).toEqual(["cip1852"]);
    expect(screen.queryByText(en.local_nonstandard_title)).toBeNull();
  });
});
