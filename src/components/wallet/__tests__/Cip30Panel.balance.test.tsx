// @vitest-environment happy-dom
/**
 * A connected browser wallet's balance card, between connecting and the first
 * balance read coming back.
 *
 * `connect` shows the wallet as soon as it answers, then reads the balance —
 * seconds, on a slow wallet. Until that read lands the figures are the zero it
 * reset them to, and "0 ADA" in large type is what an empty wallet shows. So
 * the card shows a dash and no fiat line until the read is in.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";
import i18next from "i18next";
import type { ReactElement } from "react";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../../../../locales/en/wallet.json";

const LOVELACE = BigInt(12_345_678);
const ctx = vi.hoisted(() => ({
  /** When set, the balance read waits for this. */
  balanceGate: null as Promise<void> | null,
  /** When set, the balance read throws. */
  balanceFails: false,
  /** Read when a balance read starts, as a wallet's answer would be. */
  lovelace: BigInt(0),
  /** When set, the wallet's answer to "enable" waits for this. */
  enableGate: null as Promise<void> | null,
  /** When set, the wallet's answer to "enable" is a failure, after its gate. */
  enableFails: false,
  /** Every balance read and every enable started, to wait on by promise, not by clock. */
  pending: [] as Promise<unknown>[],
  /** How many error toasts were raised. */
  toasts: 0,
}));
ctx.lovelace = LOVELACE;

vi.mock("@/lib/cardano", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  const api = {
    getNetworkId: async () => 0,
    getChangeAddress: async () => "00",
  };
  return {
    ...real,
    listWallets: () => [{ key: "slowwallet", name: "Slow", icon: "", apiVersion: "1" }],
    enableWallet: () => {
      const gate = ctx.enableGate;
      const fails = ctx.enableFails;
      const p = (async () => {
        if (gate) await gate;
        if (fails) throw new Error("the wallet extension stopped answering");
        return api;
      })();
      ctx.pending.push(p);
      return p;
    },
    readBalance: () => {
      // What this read answers is fixed when it starts, as a wallet's would be.
      const fails = ctx.balanceFails;
      const lovelace = ctx.lovelace;
      const gate = ctx.balanceGate;
      const p = (async () => {
        if (gate) await gate;
        if (fails) throw new Error("balance read failed");
        return { lovelace, assets: [] };
      })();
      ctx.pending.push(p);
      return p;
    },
    cip30Port: () => ({ kind: "cip30" }),
  };
});
vi.mock("@/lib/toast", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  toastApiError: () => {
    ctx.toasts += 1;
  },
}));
// The feature tabs below the card are not what this file is about.
vi.mock("../WalletTabs", () => ({ WalletTabs: () => null }));

import { Cip30Panel } from "../Cip30Panel";
import { UNREAD_FIGURE } from "../moneyNotice";

afterEach(() => {
  cleanup();
  ctx.balanceGate = null;
  ctx.balanceFails = false;
  ctx.lovelace = LOVELACE;
  ctx.enableGate = null;
  ctx.enableFails = false;
  ctx.pending = [];
  ctx.toasts = 0;
});

/**
 * Wait until every read and enable started so far has settled and the panel
 * has handled what came back. The panel's own `await` on each promise was
 * registered before this one, so it runs first; `act` then flushes the
 * renders. A fixed sleep here let a late write land after the assertions.
 */
async function settle() {
  await act(async () => {
    await Promise.allSettled(ctx.pending);
  });
}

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

// A zero standing alone as a number (see LocalWalletPanel.popup.test.tsx).
const ZERO_FIGURE = /(?<![\d.,])0(?![\d.,])/;

describe("Cip30Panel: the balance card before the first read", () => {
  it("shows a dash, not 0 ADA, while the balance read has not come back", async () => {
    let release!: () => void;
    ctx.balanceGate = new Promise<void>((r) => (release = r));
    const view = await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(en.disconnect);
    const text = () => view.container.textContent ?? "";
    // The figure follows the card's label: "Balance— ADA", not "Balance0 ADA".
    // (The test-network note further down carries a dash of its own, so the
    // dash is looked for right after the label, not anywhere on the card.)
    expect(text()).toContain(`${en.balance_label}${UNREAD_FIGURE}`);
    expect(text()).not.toMatch(new RegExp(`${en.balance_label}${ZERO_FIGURE.source}\\s*ADA`));
    release();
    await screen.findByText(/12\.345678/);
    expect(text()).not.toContain(`${en.balance_label}${UNREAD_FIGURE}`);
  });

  it("shows the figure once Refresh reads it, after the first read failed", async () => {
    ctx.balanceFails = true;
    const view = await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(en.balance_load_failed);
    ctx.balanceFails = false;
    fireEvent.click(screen.getByText(en.refresh));
    await screen.findByText(/12\.345678/);
    const text = view.container.textContent ?? "";
    expect(text).not.toContain(`${en.balance_label}${UNREAD_FIGURE}`);
  });

  it("does not show a Refresh of the previous wallet under the wallet connected after it", async () => {
    const view = await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(/12\.345678/);
    // Refresh hangs; meanwhile the user disconnects and connects again, and
    // that wallet's balance read fails.
    let release!: () => void;
    ctx.balanceGate = new Promise<void>((r) => (release = r));
    fireEvent.click(screen.getByText(en.refresh));
    ctx.balanceGate = null;
    fireEvent.click(screen.getByText(en.disconnect));
    ctx.balanceFails = true;
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(en.balance_load_failed);
    release();
    await settle();
    const text = view.container.textContent ?? "";
    expect(text).not.toMatch(/12\.345678/);
    expect(text).toContain(`${en.balance_label}${UNREAD_FIGURE}`);
    expect(text).toContain(en.balance_load_failed);
  });

  it("does not mark the wallet connected after as unread when a Refresh from before fails", async () => {
    const view = await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(/12\.345678/);
    // Refresh hangs and will fail; meanwhile the user disconnects and connects
    // again, and that wallet's balance reads fine.
    let release!: () => void;
    ctx.balanceGate = new Promise<void>((r) => (release = r));
    ctx.balanceFails = true;
    fireEvent.click(screen.getByText(en.refresh));
    ctx.balanceGate = null;
    ctx.balanceFails = false;
    fireEvent.click(screen.getByText(en.disconnect));
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(/12\.345678/);
    release();
    await settle();
    const text = view.container.textContent ?? "";
    expect(text).toMatch(/12\.345678/);
    expect(text).not.toContain(`${en.balance_label}${UNREAD_FIGURE}`);
    expect(text).not.toContain(en.balance_load_failed);
  });

  it("does not write a first read that comes back after a newer Refresh", async () => {
    // The first read hangs; the user presses Refresh, which lands with the new
    // figure; then the first read comes back with the old one.
    let release!: () => void;
    ctx.balanceGate = new Promise<void>((r) => (release = r));
    ctx.lovelace = BigInt(1_111_111);
    const view = await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(en.disconnect);
    ctx.balanceGate = null;
    ctx.lovelace = BigInt(2_222_222);
    fireEvent.click(screen.getByText(en.refresh));
    await screen.findByText(/2\.222222/);
    release();
    await settle();
    expect(ctx.pending).toHaveLength(3); // enable, the first read, the Refresh
    const text = view.container.textContent ?? "";
    expect(text).toMatch(/2\.222222/);
    expect(text).not.toMatch(/1\.111111/);
  });

  it("does not mark the balance unread when a first read fails after a newer Refresh landed", async () => {
    let release!: () => void;
    ctx.balanceGate = new Promise<void>((r) => (release = r));
    ctx.balanceFails = true;
    const view = await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(en.disconnect);
    ctx.balanceGate = null;
    ctx.balanceFails = false;
    ctx.lovelace = BigInt(2_222_222);
    fireEvent.click(screen.getByText(en.refresh));
    await screen.findByText(/2\.222222/);
    release();
    await settle();
    expect(ctx.pending).toHaveLength(3);
    const text = view.container.textContent ?? "";
    expect(text).toMatch(/2\.222222/);
    expect(text).not.toContain(en.balance_load_failed);
  });

  it("frees the wallet list when the user disconnects while the first read hangs", async () => {
    let release!: () => void;
    ctx.balanceGate = new Promise<void>((r) => (release = r));
    ctx.lovelace = BigInt(1_111_111);
    const view = await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(en.disconnect);
    fireEvent.click(screen.getByText(en.disconnect));
    // The list is usable at once: no locked buttons, no spinner, no Cancel.
    const pick = (await screen.findByText("Slow")).closest("button")!;
    expect(pick.disabled).toBe(false);
    expect(screen.queryByText(en.connecting)).toBeNull();
    expect(screen.queryByText(en.cancel)).toBeNull();
    // Connect again; then the abandoned read comes back and writes nothing.
    ctx.balanceGate = null;
    ctx.lovelace = LOVELACE;
    fireEvent.click(pick);
    await screen.findByText(/12\.345678/);
    release();
    await settle();
    const text = view.container.textContent ?? "";
    expect(text).toMatch(/12\.345678/);
    expect(text).not.toMatch(/1\.111111/);
  });

  it("does not end the next connect when an abandoned first read comes back", async () => {
    let releaseRead!: () => void;
    ctx.balanceGate = new Promise<void>((r) => (releaseRead = r));
    await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(en.disconnect);
    fireEvent.click(screen.getByText(en.disconnect));
    // The next connect waits on the wallet.
    let releaseEnable!: () => void;
    ctx.enableGate = new Promise<void>((r) => (releaseEnable = r));
    ctx.balanceGate = null;
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(en.connecting);
    releaseRead();
    // Wait for everything but the new enable, which is held on purpose; waiting
    // on it too would never return.
    expect(ctx.pending).toHaveLength(3); // the first enable, its read, the new enable
    await act(async () => {
      await Promise.allSettled(ctx.pending.slice(0, 2));
    });
    // Still connecting: the old attempt's ending is not this attempt's.
    expect(screen.queryByText(en.connecting)).not.toBeNull();
    expect(screen.queryByText(en.cancel)).not.toBeNull();
    expect(screen.getByText("Slow").closest("button")!.disabled).toBe(true);
    releaseEnable();
    await screen.findByText(/12\.345678/);
  });

  it("frees the list on Cancel, and a wallet answering after it does not connect", async () => {
    let releaseEnable!: () => void;
    ctx.enableGate = new Promise<void>((r) => (releaseEnable = r));
    await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(en.connecting);
    fireEvent.click(screen.getByText(en.cancel));
    expect(screen.queryByText(en.connecting)).toBeNull();
    expect(screen.getByText("Slow").closest("button")!.disabled).toBe(false);
    releaseEnable();
    await settle();
    expect(ctx.pending).toHaveLength(1); // the enable; no balance read started
    expect(screen.queryByText(en.disconnect)).toBeNull();
    expect(screen.getByText("Slow").closest("button")!.disabled).toBe(false);
  });

  it("raises no error when a connect the user cancelled fails later, over the connect after it", async () => {
    let releaseOld!: () => void;
    ctx.enableGate = new Promise<void>((r) => (releaseOld = r));
    ctx.enableFails = true;
    await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(en.connecting);
    fireEvent.click(screen.getByText(en.cancel));
    // The next connect is under way, and its wallet has not answered yet.
    ctx.enableGate = new Promise<void>(() => {});
    ctx.enableFails = false;
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(en.connecting);
    releaseOld();
    await act(async () => {
      await Promise.allSettled(ctx.pending.slice(0, 1));
    });
    expect(ctx.toasts).toBe(0);
    // The connect in progress is untouched by the old one's failure.
    expect(screen.queryByText(en.connecting)).not.toBeNull();
  });

  it("still raises the error of the connect in progress", async () => {
    ctx.enableFails = true;
    await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await settle();
    expect(ctx.toasts).toBe(1);
  });

  it("raises no error for a Refresh that fails after the user disconnected", async () => {
    await renderWithI18n(<Cip30Panel />);
    fireEvent.click(await screen.findByText("Slow"));
    await screen.findByText(/12\.345678/);
    let release!: () => void;
    ctx.balanceGate = new Promise<void>((r) => (release = r));
    ctx.balanceFails = true;
    fireEvent.click(screen.getByText(en.refresh));
    fireEvent.click(screen.getByText(en.disconnect));
    await screen.findByText(en.choose_wallet);
    release();
    await settle();
    expect(ctx.pending).toHaveLength(3);
    expect(ctx.toasts).toBe(0);
  });
});
