// @vitest-environment happy-dom
/**
 * The extension popup's frame (`layout="popup"`).
 *
 * The frame is new; what it frames is not. So these cases pin the two things a
 * redesign can lose without any type error: the warnings still reach the
 * screen (collapsed is allowed, gone is not), and the controls that end a
 * session still end it — Lock in the top bar drops the keys and the password,
 * and switching to another saved wallet locks the open one first.
 *
 * The keystore is replaced as in `LocalWalletPanel.switch.test.tsx`; the
 * overrides stay untyped so this file does not widen check:keystore-boundary.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor, within, act } from "@testing-library/react";
import i18next from "i18next";
import type { ReactElement } from "react";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../../../../locales/en/wallet.json";

const ctx = vi.hoisted(() => ({
  wallets: [] as Record<string, unknown>[],
  /** The balance read fails instead of answering. */
  balanceFails: false,
  /** What the balance read answers. */
  lovelace: BigInt(12_345_678),
  /** How many times a vault was opened (an Argon2id run in the real one). */
  opens: 0,
  /** When set, opening a vault waits for this — the ~1.4 s of Argon2id. */
  openGate: null as Promise<void> | null,
  /** When set, listing the saved wallets waits for this. */
  listGate: null as Promise<void> | null,
  /** Ids the store was asked to delete. */
  removed: [] as string[],
  /** The network every account derivation asked for, in order. */
  derivedNetworks: [] as number[],
  /** The network every balance read asked for, in order. */
  balanceNetworks: [] as number[],
  ADDRESS: "addr_test1qpopupframeaddress0000000000000000000000000000000000000000000",
}));

vi.mock("@/lib/keystore/storage", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    isExtensionContext: () => true,
    vaultStore: () => ({
      list: async () => {
        if (ctx.listGate) await ctx.listGate;
        return ctx.wallets;
      },
      get: async (id: string) => ctx.wallets.find((w) => w.id === id),
      put: async () => {},
      remove: async (id: string) => {
        ctx.removed.push(id);
        ctx.wallets = ctx.wallets.filter((w) => w.id !== id);
      },
    }),
  };
});
vi.mock("@/lib/keystore", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    openVault: async () => {
      ctx.opens += 1;
      if (ctx.openGate) await ctx.openGate;
      return new Uint8Array(16);
    },
    accountFromEntropy: async (_e: Uint8Array, index: number, network: number) => {
      ctx.derivedNetworks.push(network);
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
    // Never resolves: the feature panels stay unmounted, so these cases are
    // about the frame and not about Send or Staking.
    changeAddressHexFor: () => new Promise<string>(() => {}),
  };
});
vi.mock("@/lib/cardano", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    fetchAddressBalance: async (network: number) => {
      ctx.balanceNetworks.push(network);
      if (ctx.balanceFails) throw new Error("indexer unreachable");
      return { lovelace: ctx.lovelace, assets: [] };
    },
  };
});

import { LocalWalletPanel } from "../LocalWalletPanel";
import type { ConnectedSites } from "../ConnectedSitesCard";
import { BalanceView } from "../BalanceView";
import { NOTICES_STALE_EVENT, UNREAD_FIGURE } from "../moneyNotice";

afterEach(() => {
  cleanup();
  ctx.wallets = [];
  ctx.balanceFails = false;
  ctx.lovelace = BigInt(12_345_678);
  ctx.opens = 0;
  ctx.openGate = null;
  ctx.listGate = null;
  ctx.removed = [];
  ctx.derivedNetworks = [];
  ctx.balanceNetworks = [];
});

const wallet = (id: string, label: string) => ({
  id,
  label,
  vault: {},
  firstAddress: ctx.ADDRESS,
  network: 0,
  createdAt: "2026-11-22T00:00:00.000Z",
  accountIndex: 0,
});

// Every render gets its own i18n instance: a component rendered without one
// reads whatever instance an earlier test happened to leave behind, so the
// same test passes in the file and fails run on its own (`-t`).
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

function renderPopup(connectedSites?: ConnectedSites) {
  return renderWithI18n(<LocalWalletPanel layout="popup" connectedSites={connectedSites} />);
}

async function unlockFirst(connectedSites?: ConnectedSites) {
  const view = await renderPopup(connectedSites);
  const pw = (await screen.findByLabelText(en.local_password)) as HTMLInputElement;
  fireEvent.change(pw, { target: { value: "correct horse battery staple" } });
  fireEvent.click(screen.getByRole("button", { name: en.local_unlock_cta }));
  await screen.findByRole("button", { name: en.local_lock_cta });
  return view;
}

describe("popup: before any wallet exists", () => {
  it("is a welcome screen with the two ways in", async () => {
    await renderPopup();
    expect(await screen.findByText(en.popup_welcome_title)).toBeTruthy();
    expect(screen.getByRole("button", { name: en.local_create_cta })).toBeTruthy();
    expect(screen.getByRole("button", { name: en.local_restore_cta })).toBeTruthy();
  });

  it("keeps the whole risk statement on screen, folded under a one-line summary", async () => {
    const view = await renderPopup();
    await screen.findByText(en.popup_welcome_title);
    const text = view.container.textContent ?? "";
    expect(text).toContain(en.popup_risk_summary);
    expect(text).toContain(en.local_risk_ext);
    expect(text).toContain(en.popup_footer);
    // The web page's sentences are false inside the extension.
    expect(text).not.toContain(en.local_risk_body);
  });

  it("has no Lock button and no tab bar while nothing is unlocked", async () => {
    const view = await renderPopup();
    await screen.findByText(en.popup_welcome_title);
    expect(screen.queryByRole("button", { name: en.local_lock_cta })).toBeNull();
    expect(view.container.querySelector("nav")).toBeNull();
  });
});

describe("popup: opening with a wallet already saved", () => {
  it("does not flash the welcome screen while the saved wallets are being read", async () => {
    ctx.wallets = [wallet("w1", "Daily")];
    let release!: () => void;
    ctx.listGate = new Promise<void>((r) => (release = r));
    const view = await renderPopup();
    const text = () => view.container.textContent ?? "";
    expect(text()).not.toContain(en.popup_welcome_title);
    expect(screen.queryByRole("button", { name: en.local_create_cta })).toBeNull();
    release();
    await screen.findByLabelText(en.local_password);
    expect(text()).not.toContain(en.popup_welcome_title);
  });
});

describe("popup: an open wallet", () => {
  it("the wallet button in the top bar is named by the wallet it shows", async () => {
    ctx.wallets = [wallet("w1", "Daily")];
    await unlockFirst();
    // The visible text is the name a voice-control user says to press it.
    expect(screen.getByRole("button", { name: /Daily/ })).toBeTruthy();
  });

  it("shows the balance large, the four actions and the bottom tabs — and not the page's tab row", async () => {
    ctx.wallets = [wallet("w1", "Daily")];
    const view = await unlockFirst();
    await screen.findByText("12.345678", { exact: false });
    for (const name of [en.tab_send, en.tab_receive, en.tab_staking, en.tab_history]) {
      expect(screen.getAllByRole("button", { name }).length).toBeGreaterThan(0);
    }
    const nav = view.container.querySelector("nav");
    expect(nav?.textContent).toContain(en.popup_nav_home);
    expect(nav?.textContent).toContain(en.popup_nav_settings);
    // The page layout's tab row carries an emoji per tab; the popup draws its own.
    expect(view.container.textContent).not.toContain("📤");
    // Still preparing (the change address never resolves here): the actions
    // that would open a money form are not pressable yet.
    expect((screen.getByRole("button", { name: en.tab_send }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Lock in the top bar drops back to the unlock screen with an empty password", async () => {
    ctx.wallets = [wallet("w1", "Daily")];
    await unlockFirst();
    fireEvent.click(screen.getByRole("button", { name: en.local_lock_cta }));
    const pw = (await screen.findByLabelText(en.local_password)) as HTMLInputElement;
    expect(pw.value).toBe("");
    expect(screen.queryByRole("button", { name: en.local_lock_cta })).toBeNull();
  });

  it("Settings holds the account switch, auto-lock and the password-gated phrase reveal", async () => {
    ctx.wallets = [wallet("w1", "Daily")];
    const view = await unlockFirst();
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    expect(await screen.findByRole("button", { name: en.local_account_switch })).toBeTruthy();
    expect(view.container.textContent).toContain(en.local_autolock_label);
    expect(view.container.textContent).toContain(en.local_reveal_warning);
    const reveal = screen.getByRole("button", { name: en.local_show_phrase }) as HTMLButtonElement;
    expect(reveal.disabled).toBe(true);
    // The full warning lives here too, not only behind "Learn more".
    expect(view.container.textContent).toContain(en.local_risk_ext);
  });

  it("switching to another saved wallet locks the open one before asking for a password", async () => {
    ctx.wallets = [wallet("w1", "Daily"), wallet("w2", "Savings")];
    await unlockFirst();
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    fireEvent.click(await screen.findByRole("button", { name: en.popup_wallet_switch }));
    await waitFor(() => expect(screen.queryByRole("button", { name: en.local_lock_cta })).toBeNull());
    const select = (await screen.findByLabelText(en.popup_choose_wallet)) as HTMLSelectElement;
    expect(select.value).toBe("w2");
    expect((screen.getByLabelText(en.local_password) as HTMLInputElement).value).toBe("");
  });

  it("the wallet picked while unlocking does not take the opened wallet's name", async () => {
    ctx.wallets = [wallet("w1", "Daily"), wallet("w2", "Savings")];
    let release!: () => void;
    ctx.openGate = new Promise<void>((r) => (release = r));
    await renderPopup();
    const select = (await screen.findByLabelText(en.popup_choose_wallet)) as HTMLSelectElement;
    expect(select.value).toBe("w1");
    fireEvent.change(screen.getByLabelText(en.local_password), { target: { value: "correct horse battery staple" } });
    fireEvent.click(screen.getByRole("button", { name: en.local_unlock_cta }));
    await waitFor(() => expect(ctx.opens).toBe(1));
    // The picker is closed while Daily's keys are being derived…
    expect(select.disabled).toBe(true);
    // …and a change that reaches it anyway does not rename what opens.
    fireEvent.change(select, { target: { value: "w2" } });
    release();
    await screen.findByRole("button", { name: en.local_lock_cta });
    const title = () => document.querySelector(".pw-head .pw-head-title")?.textContent ?? "";
    await waitFor(() => expect(title()).toContain("Daily"));
    expect(title()).not.toContain("Savings");
  });
});

// A zero standing alone as a number. Not `/\b0\b/`: text content runs a
// label into the figure ("Balance0 ADA"), and a letter before the 0 is no word
// boundary — so that pattern would miss a made-up "0 ADA" as easily as a real one.
const ZERO_FIGURE = /(?<![\d.,])0(?![\d.,])/;

describe("popup: removing a saved wallet", () => {
  async function openSettings() {
    ctx.wallets = [wallet("w1", "Daily"), wallet("w2", "Savings")];
    await unlockFirst();
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    await screen.findByText(en.popup_settings_wallets);
  }
  const removeName = (name: string) => en.popup_wallet_remove_named.replace("{{name}}", name);

  it("offers Remove for a closed wallet only, never for the one that is open", async () => {
    await openSettings();
    expect(screen.getByRole("button", { name: removeName("Savings") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: removeName("Daily") })).toBeNull();
  });

  it("removes nothing until the recovery-phrase box is ticked, and Cancel backs out", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: removeName("Savings") }));
    const confirm = screen.getByRole("button", { name: en.popup_wallet_remove_confirm }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(ctx.removed).toEqual([]);
    // Ticked, then backed out of: the tick must not survive the Cancel.
    fireEvent.click(screen.getByRole("checkbox", { name: en.popup_wallet_remove_ack }));
    expect(confirm.disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: en.cancel }));
    expect(screen.queryByRole("button", { name: en.popup_wallet_remove_confirm })).toBeNull();
    // Opening it again starts unticked.
    fireEvent.click(screen.getByRole("button", { name: removeName("Savings") }));
    expect((screen.getByRole("checkbox", { name: en.popup_wallet_remove_ack }) as HTMLInputElement).checked).toBe(false);
  });

  it("ticked and confirmed: that wallet is deleted and leaves the list; the open one stays", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: removeName("Savings") }));
    fireEvent.click(screen.getByRole("checkbox", { name: en.popup_wallet_remove_ack }));
    fireEvent.click(screen.getByRole("button", { name: en.popup_wallet_remove_confirm }));
    await waitFor(() => expect(ctx.removed).toEqual(["w2"]));
    await waitFor(() => expect(screen.queryByText("Savings")).toBeNull());
    expect(screen.getByRole("button", { name: en.local_lock_cta })).toBeTruthy();
  });

  it("a lock ends a half-made removal: after unlocking, the row asks nothing and nothing is ticked", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: removeName("Savings") }));
    fireEvent.click(screen.getByRole("checkbox", { name: en.popup_wallet_remove_ack }));
    expect((screen.getByRole("button", { name: en.popup_wallet_remove_confirm }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole("button", { name: en.local_lock_cta }));
    const pw = (await screen.findByLabelText(en.local_password)) as HTMLInputElement;
    fireEvent.change(pw, { target: { value: "correct horse battery staple" } });
    fireEvent.click(screen.getByRole("button", { name: en.local_unlock_cta }));
    await screen.findByRole("button", { name: en.local_lock_cta });
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    await screen.findByText(en.popup_settings_wallets);
    expect(screen.queryByRole("button", { name: en.popup_wallet_remove_confirm })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: en.popup_wallet_remove_ack })).toBeNull();
    expect(screen.getByRole("button", { name: removeName("Savings") })).toBeTruthy();
    // Opening the removal again starts unticked: the tick from before the lock is gone.
    fireEvent.click(screen.getByRole("button", { name: removeName("Savings") }));
    expect((screen.getByRole("checkbox", { name: en.popup_wallet_remove_ack }) as HTMLInputElement).checked).toBe(false);
    expect(ctx.removed).toEqual([]);
  });
});

describe("popup: connected sites", () => {
  /** A host record the cases can read back: what is granted, and what was revoked. */
  function hostSites(origins: string[], opts: { listFails?: boolean; watchable?: boolean } = {}) {
    const granted = new Set(origins);
    const revoked: string[] = [];
    /** The card's change listeners, as the host holds them. */
    const watchers = new Set<() => void>();
    const sites: ConnectedSites = {
      list: async () => {
        if (opts.listFails) throw new Error("storage unavailable");
        return [...granted].sort();
      },
      revoke: async (origin) => {
        revoked.push(origin);
        granted.delete(origin);
      },
      ...(opts.watchable
        ? {
            watch: (onChange: () => void) => {
              watchers.add(onChange);
              return () => void watchers.delete(onChange);
            },
          }
        : {}),
    };
    /** Another page changed the record: grant `origin` and tell whoever listens. */
    const grantElsewhere = (origin: string) => {
      granted.add(origin);
      for (const w of watchers) w();
    };
    return { sites, revoked, watchers, grantElsewhere };
  }
  async function openSettings(sites?: ConnectedSites) {
    ctx.wallets = [wallet("w1", "Daily")];
    await unlockFirst(sites);
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    await screen.findByText(en.popup_settings_wallets);
  }
  const disconnectName = (site: string) => en.popup_sites_disconnect_named.replace("{{site}}", site);

  it("lists each granted site by its host, the full origin on hover", async () => {
    const { sites } = hostSites(["https://dex.example", "https://pool.example:8443"]);
    await openSettings(sites);
    await screen.findByText(en.popup_sites_title);
    const dex = await screen.findByText("dex.example");
    expect(dex.getAttribute("title")).toBe("https://dex.example");
    expect(screen.getByText("pool.example:8443").getAttribute("title")).toBe("https://pool.example:8443");
    expect(screen.getByRole("button", { name: disconnectName("dex.example") })).toBeTruthy();
    expect(screen.getByText(en.popup_sites_session_note)).toBeTruthy();
    expect(screen.queryByText(en.popup_sites_empty)).toBeNull();
  });

  it("Disconnect revokes that origin only, and its row leaves the list", async () => {
    const host = hostSites(["https://dex.example", "https://pool.example"]);
    await openSettings(host.sites);
    fireEvent.click(await screen.findByRole("button", { name: disconnectName("dex.example") }));
    await waitFor(() => expect(host.revoked).toEqual(["https://dex.example"]));
    await waitFor(() => expect(screen.queryByText("dex.example")).toBeNull());
    expect(screen.getByText("pool.example")).toBeTruthy();
  });

  it("keeps the scheme of a site not on https, so two schemes of one host are two rows", async () => {
    const host = hostSites(["http://dex.example", "https://dex.example"]);
    await openSettings(host.sites);
    const plain = await screen.findByText("http://dex.example");
    expect(plain.getAttribute("title")).toBe("http://dex.example");
    expect(screen.getByText("dex.example").getAttribute("title")).toBe("https://dex.example");
    // The two buttons are named apart, and each ends its own grant.
    fireEvent.click(screen.getByRole("button", { name: disconnectName("http://dex.example") }));
    await waitFor(() => expect(host.revoked).toEqual(["http://dex.example"]));
    expect(screen.getByRole("button", { name: disconnectName("dex.example") })).toBeTruthy();
  });

  it("a site connected while Settings is open joins the list, and the card stops listening when it goes", async () => {
    const host = hostSites(["https://dex.example"], { watchable: true });
    await openSettings(host.sites);
    await screen.findByText("dex.example");
    expect(host.watchers.size).toBe(1);
    host.grantElsewhere("https://pool.example");
    expect(await screen.findByText("pool.example")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_home })[0]!);
    await waitFor(() => expect(screen.queryByText(en.popup_sites_title)).toBeNull());
    expect(host.watchers.size).toBe(0);
  });

  it("a disconnect that fails says so on that row, and the row stays", async () => {
    const host = hostSites(["https://dex.example", "https://pool.example"]);
    host.sites.revoke = async () => {
      throw new Error("worker did not answer");
    };
    await openSettings(host.sites);
    fireEvent.click(await screen.findByRole("button", { name: disconnectName("dex.example") }));
    const alert = await screen.findByText(en.popup_sites_revoke_failed);
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.closest("li")?.textContent).toContain("dex.example");
    expect(screen.getByText("pool.example")).toBeTruthy();
  });

  it("an older read that answers last does not hide a site connected since", async () => {
    let releaseFirst: ((origins: string[]) => void) | undefined;
    let onChange: (() => void) | undefined;
    const sites: ConnectedSites = {
      list: () =>
        releaseFirst === undefined
          ? new Promise<string[]>((resolve) => {
              releaseFirst = resolve;
            })
          : Promise.resolve(["https://a.example", "https://b.example"]),
      revoke: async () => {},
      watch: (cb) => {
        onChange = cb;
        return () => {
          onChange = undefined;
        };
      },
    };
    await openSettings(sites);
    await waitFor(() => expect(onChange).toBeDefined());
    // The record changes while the first read is still out; the second read answers first.
    onChange!();
    expect(await screen.findByText("b.example")).toBeTruthy();
    // The first read lands last, with the list from before b.example connected.
    // `act` after the release flushes its update deterministically; a timer
    // would pass under a mutant whose card is merely slower than 20 ms.
    releaseFirst!(["https://a.example"]);
    await act(async () => {});
    expect(screen.getByText("b.example")).toBeTruthy();
  });

  it("a disconnect that failed says so until a later one succeeds", async () => {
    const host = hostSites(["https://dex.example"]);
    let first = true;
    host.sites.revoke = async () => {
      if (first) {
        first = false;
        throw new Error("worker did not answer");
      }
    };
    await openSettings(host.sites);
    const disconnect = () => screen.getByRole("button", { name: disconnectName("dex.example") });
    fireEvent.click(disconnect());
    expect(await screen.findByText(en.popup_sites_revoke_failed)).toBeTruthy();
    // The second attempt succeeds, so the row must stop claiming it failed.
    fireEvent.click(disconnect());
    await waitFor(() => expect(screen.queryByText(en.popup_sites_revoke_failed)).toBeNull());
  });

  it("with nothing granted, says so", async () => {
    await openSettings(hostSites([]).sites);
    expect(await screen.findByText(en.popup_sites_empty)).toBeTruthy();
    expect(screen.queryByText(en.popup_sites_read_failed)).toBeNull();
  });

  it("a list that could not be read says that, and not that no site is connected", async () => {
    await openSettings(hostSites(["https://dex.example"], { listFails: true }).sites);
    const alert = await screen.findByText(en.popup_sites_read_failed);
    expect(alert.getAttribute("role")).toBe("alert");
    expect(screen.queryByText(en.popup_sites_empty)).toBeNull();
    expect(screen.queryByText("dex.example")).toBeNull();
  });

  it("without a host record there is no Connected sites section", async () => {
    await openSettings();
    expect(screen.queryByText(en.popup_sites_title)).toBeNull();
    expect(screen.queryByText(en.popup_sites_empty)).toBeNull();
  });
});

describe("popup: what it does not make up", () => {
  it("shows a dash, not 0 ADA, while the balance has not been read", async () => {
    // "0 ADA" in large type over "Balance not read" is a number the page made
    // up for data it never got.
    ctx.wallets = [wallet("w1", "Daily")];
    ctx.balanceFails = true;
    const view = await unlockFirst();
    await screen.findByText(en.local_balance_unavailable, { exact: false });
    const figure = view.container.querySelector(".pw-balance-figure")!;
    expect(figure.getAttribute("data-settled")).toBe("false");
    expect(figure.textContent).toContain(UNREAD_FIGURE);
    expect(figure.textContent).not.toMatch(ZERO_FIGURE);
  });

  it("the page's balance card does the same", async () => {
    const unread = await renderWithI18n(<BalanceView lovelace={BigInt(0)} assets={[]} network={0} settled={false} />);
    // The figure itself: the test-network note under it has a dash of its own.
    const unreadFigure = unread.container.querySelector("[data-settled]")!;
    expect(unreadFigure.getAttribute("data-settled")).toBe("false");
    expect(unreadFigure.textContent).toContain(UNREAD_FIGURE);
    expect(unreadFigure.textContent).not.toMatch(ZERO_FIGURE);
    cleanup();
    // Unchanged for a balance that was read: zero read is zero.
    const read = await renderWithI18n(<BalanceView lovelace={BigInt(0)} assets={[]} network={0} />);
    const readFigure = read.container.querySelector("[data-settled]")!;
    expect(readFigure.getAttribute("data-settled")).toBe("true");
    expect(readFigure.textContent).toMatch(ZERO_FIGURE);
    expect(readFigure.textContent).not.toContain(UNREAD_FIGURE);
  });

  it("marks the open wallet in Saved wallets as open, with no button to open it again", async () => {
    ctx.wallets = [wallet("w1", "Daily"), wallet("w2", "Savings")];
    await unlockFirst();
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    const current = await screen.findByText(en.popup_wallet_current);
    expect(current.tagName).not.toBe("BUTTON");
    expect(current.closest("button")).toBeNull();
    expect(current.getAttribute("aria-current")).toBe("true");
    // One switch button: for the wallet that is not open.
    expect(screen.getAllByRole("button", { name: en.popup_wallet_switch })).toHaveLength(1);
  });

  it("tells the host its notices are stale on a right password and on a lock", async () => {
    // The extension clears its banners on this; without it a failed-password
    // banner stayed over the open wallet and a balance error over the next
    // unlock screen.
    let fired = 0;
    const count = () => (fired += 1);
    window.addEventListener(NOTICES_STALE_EVENT, count);
    try {
      ctx.wallets = [wallet("w1", "Daily")];
      await unlockFirst();
      expect(fired).toBe(1);
      fireEvent.click(screen.getByRole("button", { name: en.local_lock_cta }));
      await screen.findByLabelText(en.local_password);
      expect(fired).toBe(2);
    } finally {
      window.removeEventListener(NOTICES_STALE_EVENT, count);
    }
  });
});

describe("popup: choosing a password", () => {
  // The public BIP-39 test vector; nothing in this file derives a real key from it.
  const VECTOR =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  const FIRST = "TestPopup-2026!";

  async function reachPasswordStep(first: string = FIRST) {
    await renderPopup();
    fireEvent.click(await screen.findByRole("button", { name: en.local_restore_cta }));
    fireEvent.change(await screen.findByPlaceholderText(en.local_restore_placeholder), {
      target: { value: VECTOR },
    });
    fireEvent.click(screen.getByRole("button", { name: en.local_words_next }));
    // Read the two fields from the card that chooses the password.
    const card = within((await screen.findByRole("heading", { name: en.local_password_title })).parentElement!);
    fireEvent.change(card.getByLabelText(en.local_password), { target: { value: first } });
    return card.getByLabelText(en.local_password_again);
  }

  it("does not call the passwords different while the first one is still empty", async () => {
    const again = await reachPasswordStep("");
    fireEvent.change(again, { target: { value: "TestPopup" } });
    expect(screen.queryByText(en.local_password_mismatch)).toBeNull();
    expect((screen.getByRole("button", { name: en.local_save_cta }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("says why Save is disabled once the second password has gone a different way", async () => {
    const again = await reachPasswordStep();
    const save = () => screen.getByRole("button", { name: en.local_save_cta }) as HTMLButtonElement;

    // Half typed: still a prefix of the first, so no complaint yet.
    fireEvent.change(again, { target: { value: FIRST.slice(0, 6) } });
    expect(screen.queryByText(en.local_password_mismatch)).toBeNull();
    expect(save().disabled).toBe(true);

    // Diverged: the button stays disabled and the reason is on screen.
    fireEvent.change(again, { target: { value: "TestPopup-2027!" } });
    expect(screen.getByText(en.local_password_mismatch)).toBeTruthy();
    expect(save().disabled).toBe(true);

    // Longer than the first is also a mismatch, not a half-typed copy.
    fireEvent.change(again, { target: { value: `${FIRST}x` } });
    expect(screen.getByText(en.local_password_mismatch)).toBeTruthy();

    // Equal: the reason goes away and Save is enabled.
    fireEvent.change(again, { target: { value: FIRST } });
    expect(screen.queryByText(en.local_password_mismatch)).toBeNull();
    expect(save().disabled).toBe(false);
  });
});

// The header badge is the one network signal on every screen, so before a
// wallet is open it names the wallet the unlock screen is about — not the
// picker for a new wallet's network, which defaults to Preprod.
describe("popup: the network badge before a wallet is open", () => {
  const badge = () => document.querySelector(".pw-head .pw-net")?.textContent ?? "";

  it("names a saved Mainnet wallet's network on the unlock screen", async () => {
    ctx.wallets = [{ ...wallet("m1", "Main"), network: 1 }];
    await renderPopup();
    await screen.findByLabelText(en.local_password);
    expect(badge()).toContain(en.network_mainnet);
    expect(badge()).not.toContain(en.popup_net_preprod);
  });

  it("follows the wallet picked to unlock", async () => {
    ctx.wallets = [wallet("t1", "Test"), { ...wallet("m1", "Main"), network: 1 }];
    await renderPopup();
    await screen.findByLabelText(en.local_password);
    expect(badge()).toContain(en.popup_net_preprod);
    fireEvent.change(screen.getByLabelText(en.popup_choose_wallet), { target: { value: "m1" } });
    await waitFor(() => expect(badge()).toContain(en.network_mainnet));
  });
});

describe("popup: switching network in Settings", () => {
  async function openSettings(sites?: ConnectedSites) {
    ctx.wallets = [wallet("w1", "Daily")];
    await unlockFirst(sites);
    fireEvent.click(screen.getAllByRole("button", { name: en.popup_nav_settings })[0]!);
    await screen.findByText(en.popup_network_switch_hint);
  }

  const badge = () => document.querySelector(".pw-head .pw-net")?.textContent ?? "";

  async function switchTo(value: string) {
    const select = screen.getByLabelText(en.popup_network_switch_label) as HTMLSelectElement;
    expect(select.value).toBe("0");
    fireEvent.change(select, { target: { value } });
    fireEvent.change(screen.getByLabelText(en.popup_network_switch_password), {
      target: { value: "correct horse battery staple" },
    });
    fireEvent.click(screen.getByRole("button", { name: en.popup_network_switch_cta }));
  }

  it("re-derives the open wallet on the chosen network and reads there, and the header follows", async () => {
    await openSettings();
    await switchTo("1");
    await waitFor(() => expect(ctx.derivedNetworks).toContain(1));
    await waitFor(() => expect(badge()).toContain(en.network_mainnet));
    // The balance is read on the network the wallet now says it is on, not the
    // one it was opened on.
    await waitFor(() => expect(ctx.balanceNetworks.at(-1)).toBe(1));
  });

  it("ends every connected site's grant, so it has to ask again", async () => {
    const revoked: string[] = [];
    const sites: ConnectedSites = {
      list: async () => ["https://dex.example", "https://pool.example"],
      revoke: async (origin) => void revoked.push(origin),
    };
    await openSettings(sites);
    await switchTo("1");
    await waitFor(() => expect(revoked).toEqual(["https://dex.example", "https://pool.example"]));
  });

  it("offers no switch to the network the wallet is already on", async () => {
    await openSettings();
    const select = screen.getByLabelText(en.popup_network_switch_label) as HTMLSelectElement;
    fireEvent.change(screen.getByLabelText(en.popup_network_switch_password), {
      target: { value: "correct horse battery staple" },
    });
    expect(select.value).toBe("0");
    const button = screen.getByRole("button", { name: en.popup_network_switch_cta }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});

describe("popup: Enter on an empty password", () => {
  it("opens no vault", async () => {
    ctx.wallets = [wallet("w1", "Daily")];
    await renderPopup();
    const pw = await screen.findByLabelText(en.local_password);
    fireEvent.keyDown(pw, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 20));
    expect(ctx.opens).toBe(0);
    expect(screen.queryByRole("button", { name: en.local_lock_cta })).toBeNull();
  });
});

describe("popup: an empty account other than Account 0", () => {
  it("'Back to Account 0' on Home opens Settings with the switch form set to 0", async () => {
    ctx.wallets = [{ ...wallet("w1", "Daily"), accountIndex: 1 }];
    ctx.lovelace = BigInt(0);
    await unlockFirst();
    const back = await screen.findByRole("button", { name: en.local_account_back_zero });
    expect(screen.queryByText(en.local_account_switch_help)).toBeNull();
    fireEvent.click(back);
    expect(await screen.findByText(en.local_account_switch_help)).toBeTruthy();
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("0");
  });
});
