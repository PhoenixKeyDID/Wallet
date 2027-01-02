// @vitest-environment happy-dom
/**
 * The wallet window a website opens, driven the way the worker drives it:
 * unlock with a real vault, then requests arriving on the port.
 *
 * Each case here was a dead end for a real dApp before it was fixed —
 * `getUtxos` refused, `signData` and `submitTx` parked on a screen whose
 * approve button could never be enabled, the wrong account answering, an
 * English string in the middle of a translated screen.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, waitFor, act, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { Buffer } from "buffer";
import BigNumber from "bignumber.js";
import { Decoder, Encoder } from "@stricahq/cbors";
import { utils as tyUtils, types as tyTypes } from "@stricahq/typhonjs";
import en from "../../../../locales/en/wallet.json";
import vi_ from "../../../../locales/vi/wallet.json";
import { DEFAULT_LOCK_TIMEOUT_MS } from "@/lib/keystore/session";
import { accountFromEntropy, allAddresses, primaryAddress, sealVault } from "@/lib/keystore";
import type { StoredWallet } from "@/lib/keystore/storage";
import { decodeUtxosToInputs } from "@/lib/cardano/tx";
import { baseAddress } from "@/lib/cardano/address";
import { bech32 } from "bech32";
import { verifyCip8 } from "./vendor/lamp-drip-pot/cip8";
import { formatAda } from "@/lib/cardano/provider";
import { blake2b224, blake2b256 } from "@/lib/cardano/hash";
import { dripClaimTxHex, AUTH_NAME } from "./fixtures/dripPotClaim";
import { SHORT_KEY_ENTROPY_HEX } from "./fixtures/shortKeyNode";
import { PROVIDER_REFUSED_REASON, SubmitRejectedError } from "@/lib/cardano/submitError";
import { txIdOf, signForeignTx } from "@/lib/keystore/signForeign";
import { setMainnetSpending } from "@/lib/cardano/mainnetGate";

const mocks = vi.hoisted(() => ({
  wallets: [] as unknown[],
  fetchUtxos: vi.fn(),
  fetchOwnedUtxos: vi.fn(async () => ({ spendable: [], refScript: [] })),
  submitTx: vi.fn(),
  /** Every account `accountFromEntropy` built, in order, with `wipe` spied on. */
  accounts: [] as Array<Awaited<ReturnType<typeof import("@/lib/keystore").accountFromEntropy>>>,
  /** The entropy each `accountFromEntropy` call was handed, kept to look at after unlock. */
  entropies: [] as Uint8Array[],
  /** Set to make the next `accountFromEntropy` call throw after the vault has opened. */
  failNextAccount: false,
  /** How long an approve button must have been on screen; 0 keeps every other test free of waiting. */
  settleMs: 0,
}));

vi.mock("../../../../extension/src/timing", () => ({
  get DECISION_SETTLE_MS() {
    return mocks.settleMs;
  },
  RECONNECT_MIN_MS: 20,
}));

// Pass-through: the window builds its account exactly as before. The test only
// keeps a handle on it, to look at the key bytes after an idle lock.
vi.mock("@/lib/keystore", async (orig) => {
  const real = await orig<typeof import("@/lib/keystore")>();
  return {
    ...real,
    accountFromEntropy: async (...args: Parameters<typeof real.accountFromEntropy>) => {
      mocks.entropies.push(args[0]);
      if (mocks.failNextAccount) {
        mocks.failNextAccount = false;
        throw new Error("account could not be built");
      }
      const a = await real.accountFromEntropy(...args);
      a.wipe = vi.fn(a.wipe);
      mocks.accounts.push(a);
      return a;
    },
  };
});

vi.mock("@/lib/keystore/storage", async (orig) => ({
  ...(await orig<typeof import("@/lib/keystore/storage")>()),
  vaultStore: () => ({
    list: async () => mocks.wallets,
    get: async (id: string) => mocks.wallets.find((w) => (w as StoredWallet).id === id),
    put: async () => {},
    remove: async () => {},
  }),
}));

// Pass-through with a spy: the mainnet gate tests need to see that no
// transaction reached the signer.
vi.mock("@/lib/keystore/signForeign", async (orig) => {
  const real = await orig<typeof import("@/lib/keystore/signForeign")>();
  return { ...real, signForeignTx: vi.fn(real.signForeignTx) };
});

vi.mock("@/lib/cardano/provider", async (orig) => ({
  ...(await orig<typeof import("@/lib/cardano/provider")>()),
  fetchUtxos: mocks.fetchUtxos,
  fetchOwnedUtxos: mocks.fetchOwnedUtxos,
  submitTx: mocks.submitTx,
}));

type Msg = { type: string; id?: string; origin?: string; result?: { ok: boolean; value?: unknown; error?: { code: number; info: string } } };
type FakePort = { sent: Msg[]; deliver(m: unknown): void; disconnected: boolean; /** The worker going away: the browser fires this only at the end that did not close. */ drop(): void };
const ports: FakePort[] = [];

const ORIGIN = "https://dex.example";
const PASSWORD = "correct horse battery";
const ENTROPY = Uint8Array.from(Buffer.alloc(32, 9));
const OUTSIDER = baseAddress("ab".repeat(28), "cd".repeat(28), 0);

let Approve: typeof import("../../../../extension/src/approve").Approve;
let i18n: import("i18next").i18n;
let acct1Primary: string;
let acct0Primary: string;
let acct1Addresses: string[];
let acct1RewardHex: string;
let acct1StakeKeyHash: string;
let acct1: Awaited<ReturnType<typeof accountFromEntropy>>;

beforeAll(async () => {
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      connect: () => {
        let listener: (m: unknown) => void = () => {};
        let dropped: () => void = () => {};
        const port: FakePort & Record<string, unknown> = {
          sent: [],
          disconnected: false,
          deliver: (m) => listener(m),
          postMessage: (m: unknown) => void port.sent.push(m as Msg),
          onMessage: { addListener: (cb: (m: unknown) => void) => void (listener = cb) },
          onDisconnect: { addListener: (cb: () => void) => void (dropped = cb) },
          disconnect: () => void (port.disconnected = true),
          drop: () => dropped(),
        };
        ports.push(port);
        return port;
      },
    },
  };
  window.history.replaceState({}, "", `/approve.html?origin=${encodeURIComponent(ORIGIN)}`);
  const root = document.createElement("div");
  root.id = "root";
  document.body.appendChild(root);

  const vault = await sealVault(ENTROPY, PASSWORD);
  const a0 = await accountFromEntropy(ENTROPY, 0, 0);
  const a1 = await accountFromEntropy(ENTROPY, 1, 0);
  acct0Primary = primaryAddress(a0);
  acct1Primary = primaryAddress(a1);
  acct1Addresses = allAddresses(a1);
  acct1RewardHex = Buffer.from(bech32.fromWords(bech32.decode(a1.rewardAddress, 1023).words)).toString("hex");
  acct1StakeKeyHash = a1.stakeKeyHashHex;
  acct1 = a1;
  mocks.wallets.push({
    id: "w1",
    label: "Main",
    vault,
    firstAddress: acct0Primary,
    network: 0,
    createdAt: "2026-11-01T00:00:00Z",
    // The person last used account 1 — that is where their money is.
    accountIndex: 1,
  } satisfies StoredWallet);

  const mod = await import("../../../../extension/src/approve");
  Approve = mod.Approve;
  i18n = (await import("../../../../extension/src/i18n")).i18n;
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  mocks.fetchUtxos.mockReset();
  mocks.submitTx.mockReset();
  // A test that set it and failed before the vault opened must not hand the
  // failure to the next test's unlock.
  mocks.failNextAccount = false;
  mocks.settleMs = 0;
});

/** Render a fresh window, unlock it, and return the port it opened to the worker. */
async function unlocked() {
  const before = ports.length;
  // Importing the module also mounts its own copy into #root; query only ours.
  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <Approve />
    </I18nextProvider>,
  );
  const view = Object.assign(within(container), { container });
  const pw = await view.findByPlaceholderText(en.local_password);
  fireEvent.change(pw, { target: { value: PASSWORD } });
  fireEvent.click(view.getByText(en.local_unlock_cta));
  await waitFor(() => expect(ports.length).toBe(before + 1), { timeout: 20_000 });
  const port = ports[before]!;
  expect(port.sent[0]).toEqual({ type: "hello", origin: ORIGIN });
  return { port, view };
}

async function ask(port: FakePort, id: string, method: string, params: unknown[]): Promise<Msg> {
  act(() => port.deliver({ type: "request", id, origin: ORIGIN, method, params }));
  let got: Msg | undefined;
  await waitFor(() => {
    got = port.sent.find((m) => m.type === "result" && m.id === id);
    expect(got).toBeDefined();
  });
  return got!;
}

const ourInputs = () => [
  {
    txId: "77".repeat(32),
    index: 1,
    amount: new BigNumber("5000000"),
    tokens: [],
    address: tyUtils.getAddressFromString(acct1Primary) as tyTypes.ShelleyAddress,
  },
];

/** A whole, already-signed-looking transaction: someone else's input, paying someone else. */
const SIGNED_TX = Encoder.encode([
  new Map<number, unknown>([
    [0, [[Buffer.from("11".repeat(32), "hex"), 0]]],
    [
      1,
      [[Buffer.from((tyUtils.getAddressFromString(OUTSIDER) as tyTypes.ShelleyAddress).getHex(), "hex"), 1_000_000]],
    ],
    [2, 200_000],
  ]),
  new Map(),
  true,
  null,
]).toString("hex");

describe("the worker goes away while the wallet is unlocked", () => {
  it("connects again, says hello for the same site, and keeps the wallet unlocked", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    const acct = mocks.accounts.at(-1)!;
    const before = ports.length;
    act(() => port.drop());
    await waitFor(() => expect(ports.length).toBe(before + 1));
    const next = ports[before]!;
    expect(next.sent[0]).toEqual({ type: "hello", origin: ORIGIN });
    expect(acct.wipe).not.toHaveBeenCalled();
    expect(view.queryByPlaceholderText(en.local_password)).toBeNull();
    expect((await ask(next, "after-drop", "getBalance", [])).result?.ok).toBe(true);
  });

  it("takes a request off the screen when the worker that asked is gone, and says so", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "gone", origin: ORIGIN, method: "signTx", params: [SIGNED_TX] }));
    await view.findByText(en.cip30_approve);
    act(() => port.drop());
    expect((await view.findByTestId("answer-dropped")).textContent).toBe(en.cip30_answer_dropped);
    expect(view.queryByText(en.cip30_approve)).toBeNull();
    expect(port.sent.find((m) => m.id === "gone")).toBeUndefined();
  });
});

describe("a click made before the person could read the screen", () => {
  it("does not approve; the same button works once the screen has been up long enough", async () => {
    mocks.settleMs = 400;
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "fast", origin: ORIGIN, method: "enable", params: [] }));
    const allow = await view.findByText(en.cip30_connect_allow);
    expect(allow.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(allow);
    expect(port.sent.find((m) => m.id === "fast")).toBeUndefined();
    await new Promise((r) => setTimeout(r, 450));
    await waitFor(() => expect(view.getByText(en.cip30_connect_allow).getAttribute("aria-disabled")).toBe("false"));
    fireEvent.click(view.getByText(en.cip30_connect_allow));
    await waitFor(() => expect(port.sent.find((m) => m.id === "fast")?.result).toEqual({ ok: true, value: true }));
  });
});

describe("the wallet window opens the account the person last used", () => {
  it("shows account 1's address, not account 0's", async () => {
    const { view } = await unlocked();
    expect(view.container.textContent).toContain(acct1Primary);
    expect(view.container.textContent).not.toContain(acct0Primary);
  });
});

describe("the wallet window opens a wallet the way it was made", () => {
  it("an older record keeps its own addresses; a newer one gets the standard ones", async () => {
    const entropy = () => Uint8Array.from(Buffer.from(SHORT_KEY_ENTROPY_HEX, "hex"));
    const older = primaryAddress(await accountFromEntropy(entropy(), 0, 0, undefined, "library"));
    const standard = primaryAddress(await accountFromEntropy(entropy(), 0, 0, undefined, "cip1852"));
    expect(older).not.toBe(standard);
    const record: StoredWallet = {
      id: "short",
      label: "Short",
      vault: await sealVault(entropy(), PASSWORD),
      firstAddress: older,
      network: 0,
      createdAt: "2026-11-01T00:00:00Z",
      accountIndex: 0,
    };
    const all = mocks.wallets;
    try {
      mocks.wallets = [record];
      expect((await unlocked()).view.container.textContent).toContain(older);
      cleanup();
      mocks.wallets = [{ ...record, firstAddress: standard, derivation: "cip1852" }];
      expect((await unlocked()).view.container.textContent).toContain(standard);
    } finally {
      mocks.wallets = all;
    }
  });
});

describe("getUtxos / getBalance", () => {
  it("answers with CBOR of exactly the inputs the signing path reads, for this account", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port } = await unlocked();
    const res = await ask(port, "u1", "getUtxos", [null, null]);
    expect(res.result?.ok).toBe(true);
    const back = decodeUtxosToInputs(res.result!.value as string[]);
    expect(back.map((i) => `${i.txId}#${i.index}:${i.amount.toFixed(0)}`)).toEqual([`${"77".repeat(32)}#1:5000000`]);
    // Same source as signing: the indexer, asked about this account's addresses.
    expect(mocks.fetchUtxos).toHaveBeenCalledWith(0, acct1Addresses);
  });

  it("`amount` the wallet covers answers the coins that cover it; one it cannot answers null", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port } = await unlocked();
    const covered = await ask(port, "u2", "getUtxos", ["1a000f4240", null]); // 1 ADA
    expect(decodeUtxosToInputs(covered.result!.value as string[]).map((i) => i.index)).toEqual([1]);
    const short = await ask(port, "u2b", "getUtxos", ["1a00989680", null]); // 10 ADA
    expect(short.result).toEqual({ ok: true, value: null });
    const junk = await ask(port, "u2c", "getUtxos", ["zz", null]);
    expect(junk.result).toMatchObject({ ok: false, error: { code: -1 } });
  });

  it("`paginate` past the end is a PaginateError carrying maxSize", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port } = await unlocked();
    const first = await ask(port, "p1", "getUtxos", [null, { page: 0, limit: 1 }]);
    expect((first.result!.value as string[]).length).toBe(1);
    const past = await ask(port, "p2", "getUtxos", [null, { page: 1, limit: 1 }]);
    expect(past.result).toMatchObject({ ok: false, error: { maxSize: 1 } });
    const bad = await ask(port, "p3", "getUtxos", [null, { page: -1, limit: 1 }]);
    expect(bad.result).toMatchObject({ ok: false, error: { code: -1 } });
  });

  it("getCollateral offers a pure-ADA coin up to 5 ADA, and refuses to put up more", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port } = await unlocked();
    const res = await ask(port, "c1", "getCollateral", [null]);
    expect(decodeUtxosToInputs(res.result!.value as string[]).map((i) => i.index)).toEqual([1]);
    const over = await ask(port, "c2", "getCollateral", [{ amount: "1a005b8d80" }]); // 6 ADA
    expect(over.result).toMatchObject({ ok: false, error: { code: -1 } });
  });

  it("getCollateral with no amount offers a 3 ADA coin, not only exactly 5 ADA", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs().map((i) => ({ ...i, amount: new BigNumber("3000000") })));
    const { port } = await unlocked();
    const res = await ask(port, "c4", "getCollateral", []);
    expect(res.result!.value).not.toBeNull();
    expect(decodeUtxosToInputs(res.result!.value as string[]).map((i) => i.index)).toEqual([1]);
  });

  it("getCollateral answers null when every coin carries tokens", async () => {
    const withToken = ourInputs().map((i) => ({
      ...i,
      tokens: [{ policyId: "ab".repeat(28), assetName: "", amount: new BigNumber(1) }],
    }));
    mocks.fetchUtxos.mockResolvedValue(withToken);
    const { port } = await unlocked();
    const res = await ask(port, "c3", "getCollateral", []);
    expect(res.result).toEqual({ ok: true, value: null });
  });

  it("a failed indexer read is an InternalError, not an empty wallet", async () => {
    mocks.fetchUtxos.mockRejectedValue(new Error("koios down"));
    const { port } = await unlocked();
    const res = await ask(port, "u3", "getUtxos", []);
    expect(res.result).toMatchObject({ ok: false, error: { code: -2 } });
  });

  it("getBalance answers the summed value as CBOR hex", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port } = await unlocked();
    const res = await ask(port, "b1", "getBalance", []);
    expect(res.result).toEqual({ ok: true, value: Encoder.encode(BigInt(5_000_000)).toString("hex") });
  });
});

describe("signData: the stake key signs what the screen shows, or the request is refused by code", () => {
  const MESSAGE = "drip-enroll/1\ncampaign: gst-preprod-1\nnetwork: Preprod";
  const payloadHex = () => Buffer.from(MESSAGE, "utf8").toString("hex");

  it("shows the key, the address and the message, and signs with the stake key LAMP's verifier accepts", async () => {
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "d1", origin: ORIGIN, method: "signData", params: [acct1RewardHex, payloadHex()] }));
    await view.findByText(en.cip30_sign_data_key_stake);
    expect(view.getByTestId("sign-data-text").textContent).toBe(MESSAGE);
    expect(view.getByTestId("sign-data-hex").textContent).toBe(payloadHex());
    expect(port.sent.find((m) => m.id === "d1")).toBeUndefined();
    fireEvent.click(view.getByText(en.cip30_sign_data_cta));
    let got: Msg | undefined;
    await waitFor(() => {
      got = port.sent.find((m) => m.type === "result" && m.id === "d1");
      expect(got).toBeDefined();
    });
    expect(got!.result!.ok).toBe(true);
    const v = got!.result!.value as { signature: string; key: string };
    expect(() =>
      verifyCip8(v.signature, v.key, {
        rewardAddressHex: acct1RewardHex,
        stakeKeyHash: acct1StakeKeyHash,
        payload: new Uint8Array(Buffer.from(MESSAGE, "utf8")),
      }),
    ).not.toThrow();
  });

  it("Reject answers DataSignError.UserDeclined (3)", async () => {
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "d2", origin: ORIGIN, method: "signData", params: [acct1RewardHex, payloadHex()] }));
    await view.findByText(en.cip30_sign_data_key_stake);
    fireEvent.click(view.getByText(en.cip30_reject));
    await waitFor(() => expect(port.sent.find((m) => m.id === "d2")?.result).toMatchObject({ ok: false, error: { code: 3 } }));
  });

  it("an address this wallet does not hold is ProofGeneration (1), at once, with no buttons", async () => {
    const { port, view } = await unlocked();
    const res = await ask(port, "d3", "signData", [OUTSIDER, payloadHex()]);
    expect(res.result).toMatchObject({ ok: false, error: { code: 1 } });
    expect(view.queryByText(en.cip30_reject)).toBeNull();
  });

  it("a script reward address is AddressNotPK (2)", async () => {
    const { port } = await unlocked();
    const res = await ask(port, "d4", "signData", ["f0" + "11".repeat(28), payloadHex()]);
    expect(res.result).toMatchObject({ ok: false, error: { code: 2 } });
  });

  it("account 0's reward address is not account 1's to sign for", async () => {
    const { port } = await unlocked();
    const a0 = await accountFromEntropy(ENTROPY, 0, 0);
    const res = await ask(port, "d5", "signData", [a0.rewardAddress, payloadHex()]);
    expect(res.result).toMatchObject({ ok: false, error: { code: 1 } });
  });
});

describe("submitTx is described, then sent — or refused with TxSendError.Refused", () => {
  it("the Send button becomes usable and broadcasts the exact bytes", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    mocks.submitTx.mockResolvedValue("ab".repeat(32));
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "s1", origin: ORIGIN, method: "submitTx", params: [SIGNED_TX] }));
    const send = await view.findByText(en.cip30_submit_cta);
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(port.sent.find((m) => m.id === "s1")).toBeDefined());
    expect(mocks.submitTx).toHaveBeenCalledWith(0, SIGNED_TX);
    expect(port.sent.find((m) => m.id === "s1")!.result).toEqual({ ok: true, value: "ab".repeat(32) });
  });

  it("Reject answers TxSendError.Refused (1), not 2 — which for submitTx means Failure", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "s2", origin: ORIGIN, method: "submitTx", params: [SIGNED_TX] }));
    fireEvent.click(await view.findByText(en.cip30_reject));
    await waitFor(() => expect(port.sent.find((m) => m.id === "s2")).toBeDefined());
    expect(port.sent.find((m) => m.id === "s2")!.result).toMatchObject({ ok: false, error: { code: 1 } });
    expect(mocks.submitTx).not.toHaveBeenCalled();
  });

  it("while the send is out, Reject is locked and the button says it is sending; the node's answer is posted once", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    let finishSend: (hash: string) => void = () => {};
    mocks.submitTx.mockImplementation(() => new Promise<string>((res) => (finishSend = res)));
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "s4", origin: ORIGIN, method: "submitTx", params: [SIGNED_TX] }));
    const send = await view.findByText(en.cip30_submit_cta);
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await view.findByText(en.cip30_submitting);
    const reject = view.getByText(en.cip30_reject) as HTMLButtonElement;
    expect(reject.disabled).toBe(true);
    fireEvent.click(reject);
    expect(port.sent.filter((m) => m.type === "result" && m.id === "s4")).toHaveLength(0);
    await act(async () => {
      finishSend("cd".repeat(32));
    });
    await waitFor(() => expect(port.sent.filter((m) => m.type === "result" && m.id === "s4")).toHaveLength(1));
    expect(port.sent.find((m) => m.id === "s4")!.result).toEqual({ ok: true, value: "cd".repeat(32) });
  });

  it("says it is reading, and a failed read of the wallet's coins is a network notice with Retry, not a bad transaction", async () => {
    let failRead: (e: Error) => void = () => {};
    mocks.fetchUtxos.mockImplementationOnce(() => new Promise((_, rej) => (failRead = rej)));
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "s5", origin: ORIGIN, method: "submitTx", params: [SIGNED_TX] }));
    await view.findByText(en.cip30_reading_tx);
    await act(async () => {
      failRead(new Error("fetch failed"));
    });
    await view.findByText(en.cip30_wallet_read_failed);
    expect(view.queryByText(en.cip30_undescribable, { exact: false })).toBeNull();
    expect((view.getByText(en.cip30_submit_cta) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(view.getByText(en.retry));
    const send = view.getByText(en.cip30_submit_cta) as HTMLButtonElement;
    await waitFor(() => expect(send.disabled).toBe(false));
    expect(view.queryByText(en.cip30_wallet_read_failed)).toBeNull();
    expect(port.sent.filter((m) => m.type === "result" && m.id === "s5")).toHaveLength(0);
  });

  it("a node rejection comes back as TxSendError.Failure with the node's reason", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    mocks.submitTx.mockRejectedValue(new SubmitRejectedError(400, "FeeTooSmallUTxO", "Koios /submittx"));
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "s3", origin: ORIGIN, method: "submitTx", params: [SIGNED_TX] }));
    const send = await view.findByText(en.cip30_submit_cta);
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(port.sent.find((m) => m.id === "s3")).toBeDefined());
    expect(port.sent.find((m) => m.id === "s3")!.result).toMatchObject({
      ok: false,
      error: { code: 2, info: expect.stringContaining("FeeTooSmallUTxO") },
    });
    // The node's reason, not which provider the wallet sent it through.
    expect(port.sent.find((m) => m.id === "s3")!.result!.error!.info).not.toContain("Koios");
    // A definite no leaves nothing on chain: no "look it up" alarm.
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("a 403 from the provider is a Failure with a fixed reason: the body about the person's account stays in the wallet", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    mocks.submitTx.mockRejectedValue(
      new SubmitRejectedError(403, '{"status_code":403,"message":"Invalid project token."}', "Chain endpoint /tx/submit"),
    );
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "s403", origin: ORIGIN, method: "submitTx", params: [SIGNED_TX] }));
    const send = await view.findByText(en.cip30_submit_cta);
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(port.sent.find((m) => m.id === "s403")).toBeDefined());
    const result = port.sent.find((m) => m.id === "s403")!.result!;
    // Still a definite rejection: TxSendError.Failure, and no "look it up" alarm.
    expect(result).toEqual({ ok: false, error: { code: 2, info: PROVIDER_REFUSED_REASON } });
    expect(view.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["a dropped connection", () => new TypeError("Failed to fetch")],
    ["a 503 from the node's proxy", () => new SubmitRejectedError(503, "upstream timeout", "Koios /submittx")],
    // Issue #71: the status alone cannot say the node never read the bytes.
    // A proxy answered 400 after they left; a rejection answer here gets the
    // same payment built again from other inputs.
    [
      "a 400 whose body names no ledger rule",
      () => new SubmitRejectedError(400, "upstream connect error or disconnect/reset before headers", "Koios /submittx"),
    ],
    ["a reply with no hash", () => new Error("Koios /submittx returned no tx hash: <html>")],
  ])("%s is 'result unknown' with the id to look up, on the site and on screen", async (_name, err) => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    mocks.submitTx.mockRejectedValue(err());
    const id = txIdOf(SIGNED_TX);
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "s6", origin: ORIGIN, method: "submitTx", params: [SIGNED_TX] }));
    const send = await view.findByText(en.cip30_submit_cta);
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(port.sent.find((m) => m.id === "s6")).toBeDefined());
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(port.sent.find((m) => m.id === "s6")!.result).toMatchObject({
      ok: false,
      error: { code: 2, info: en.cip30_submit_unknown_site.replace("{{hash}}", id) },
    });
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toBe(en.cip30_submit_unknown.replace("{{hash}}", id));
    // The site building the payment again is the next request most likely to
    // arrive; the notice must still be on that screen.
    act(() => port.deliver({ type: "request", id: "s7", origin: ORIGIN, method: "signTx", params: [SIGNED_TX] }));
    await view.findByText(en.cip30_approve);
    expect((await view.findByRole("alert")).textContent).toContain(id);
  });

  it("the same bytes sent again after an unknown result: a 4xx is not a rejection, and the notice stays", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    // The first send lands but the answer is lost; the copy is then refused
    // for a rule that says nothing about the first one.
    mocks.submitTx
      .mockRejectedValueOnce(new SubmitRejectedError(503, "upstream timeout", "Koios /submittx"))
      .mockRejectedValueOnce(new SubmitRejectedError(400, "OutsideValidityIntervalUTxO", "Koios /submittx"));
    const id = txIdOf(SIGNED_TX);
    const unknownInfo = en.cip30_submit_unknown_site.replace("{{hash}}", id);
    const { port, view } = await unlocked();
    for (const rid of ["r1", "r2"]) {
      act(() => port.deliver({ type: "request", id: rid, origin: ORIGIN, method: "submitTx", params: [SIGNED_TX] }));
      const send = await view.findByText(en.cip30_submit_cta);
      await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(send);
      await waitFor(() => expect(port.sent.find((m) => m.id === rid)).toBeDefined());
      expect(port.sent.find((m) => m.id === rid)!.result).toMatchObject({ ok: false, error: { code: 2, info: unknownInfo } });
    }
    expect((await view.findByRole("alert")).textContent).toBe(en.cip30_submit_unknown.replace("{{hash}}", id));
  });

  it("the idle lock waits while a send is out, so the site is not told 'refused' for bytes that may have landed", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    let settle!: (hash: string) => void;
    mocks.submitTx.mockImplementationOnce(() => new Promise<string>((res) => (settle = res)));
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "s8", origin: ORIGIN, method: "submitTx", params: [SIGNED_TX] }));
    const send = await view.findByText(en.cip30_submit_cta);
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await view.findByText(en.cip30_submitting);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.mouseDown(window);
      act(() => void vi.advanceTimersByTime(DEFAULT_LOCK_TIMEOUT_MS + 1));
    } finally {
      vi.useRealTimers();
    }
    expect(port.disconnected).toBe(false);
    expect(view.queryByPlaceholderText(en.local_password)).toBeNull();
    await act(async () => settle("ab".repeat(32)));
    await waitFor(() => expect(port.sent.find((m) => m.id === "s8")).toBeDefined());
    expect(port.sent.find((m) => m.id === "s8")!.result).toEqual({ ok: true, value: "ab".repeat(32) });
  });

  it("the idle deadline during a send wipes the keys at once; the port waits for the answer, then the window locks", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    let settle!: (hash: string) => void;
    mocks.submitTx.mockImplementationOnce(() => new Promise<string>((res) => (settle = res)));
    const { port, view } = await unlocked();
    const acct = mocks.accounts.at(-1)!;
    // `toBytes()` hands back the live buffer, so these are the key bytes
    // themselves, not copies.
    const keyBytes = [...acct.keyByHash.values()].map((k) => k.toBytes());
    expect(keyBytes.length).toBeGreaterThan(0);
    expect(keyBytes.every((b) => b.some((x) => x !== 0))).toBe(true);
    act(() => port.deliver({ type: "request", id: "h1", origin: ORIGIN, method: "submitTx", params: [SIGNED_TX] }));
    const send = await view.findByText(en.cip30_submit_cta);
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await view.findByText(en.cip30_submitting);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.mouseDown(window);
      act(() => void vi.advanceTimersByTime(DEFAULT_LOCK_TIMEOUT_MS + 1));
    } finally {
      vi.useRealTimers();
    }
    // The send is still out, and the keys are already gone: the account's
    // wipe ran (it also zeroes the account key and the root), the key map is
    // empty, and every key buffer the window held is zero.
    expect(acct.wipe).toHaveBeenCalledTimes(1);
    expect(acct.keyByHash.size).toBe(0);
    expect(keyBytes.every((b) => b.every((x) => x === 0))).toBe(true);
    // What the pending answer needs is still there: the port, and the screen
    // that owns the request.
    expect(port.disconnected).toBe(false);
    expect(view.queryByPlaceholderText(en.local_password)).toBeNull();
    // A read arriving right after the deadline, before anything re-renders,
    // is already refused: `relock` itself cut the account away from the port
    // listener, not the next render.
    const readsBefore = mocks.fetchUtxos.mock.calls.length;
    const early = await ask(port, "h0", "getUtxos", []);
    expect(early.result).toMatchObject({ ok: false, error: { code: -3, info: en.cip30_window_locked } });
    expect(mocks.fetchUtxos.mock.calls.length).toBe(readsBefore);
    // A re-render during the hold (here, a language switch) must not hand the
    // account back to the port listener.
    try {
      await act(async () => {
        await i18n.changeLanguage("vi");
      });
      await view.findByText(vi_.cip30_submitting);
    } finally {
      await act(async () => {
        await i18n.changeLanguage("en");
      });
    }
    await view.findByText(en.cip30_submitting);
    // Anything else arriving now finds the window locked.
    const reads = mocks.fetchUtxos.mock.calls.length;
    const res = await ask(port, "h2", "getUtxos", []);
    expect(res.result).toMatchObject({ ok: false, error: { code: -3, info: en.cip30_window_locked } });
    expect(mocks.fetchUtxos.mock.calls.length).toBe(reads);
    // More activity during the hold does not wipe twice or reopen anything.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.mouseDown(window);
      act(() => void vi.advanceTimersByTime(DEFAULT_LOCK_TIMEOUT_MS + 1));
    } finally {
      vi.useRealTimers();
    }
    expect(acct.wipe).toHaveBeenCalledTimes(1);
    // The node answers: the site hears it, and only then does the window lock.
    await act(async () => settle("ab".repeat(32)));
    await waitFor(() => expect(port.sent.find((m) => m.id === "h1")).toBeDefined());
    expect(port.sent.find((m) => m.id === "h1")!.result).toEqual({ ok: true, value: "ab".repeat(32) });
    await view.findByPlaceholderText(en.local_password);
    expect(port.disconnected).toBe(true);
  });
});

describe("the connected screen is translated", () => {
  it("prints the address count through i18n, not a hard-coded English word", async () => {
    const { view } = await unlocked();
    await waitFor(() => expect(view.container.textContent).toContain(en.cip30_connected));
    expect(view.container.textContent).toContain(
      en.cip30_address_count.replace("{{n}}", String(acct1Addresses.length)),
    );
  });
});

describe("signTx: a signing step that fails is TxSignError.ProofGeneration (1)", () => {
  it("answers 1 with the reason, not UserDeclined (2) — the person did approve", async () => {
    // The transaction spends only someone else's input, so the signer has
    // nothing of this wallet's to sign and refuses. Signing does not read the
    // wallet again, so the read that would fail is never made.
    mocks.fetchUtxos.mockResolvedValueOnce(ourInputs()).mockRejectedValueOnce(new Error("koios down"));
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "t1", origin: ORIGIN, method: "signTx", params: [SIGNED_TX] }));
    const approve = await view.findByText(en.cip30_approve);
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(approve);
    await waitFor(() => expect(port.sent.find((m) => m.id === "t1")).toBeDefined());
    expect(port.sent.find((m) => m.id === "t1")!.result).toMatchObject({
      ok: false,
      error: { code: 1, info: en.sign_no_required_witnesses },
    });
  });
});

describe("signTx signs from the wallet the screen described, not from a second read", () => {
  // The wallet's coin 77…#1, spent next to someone else's input. The summary is
  // computed while the indexer has not yet seen that coin, so the screen says
  // this wallet spends nothing. If Sign read the wallet again, the coin would
  // appear, be attributed to this wallet, and get a witness the person never
  // saw described.
  const spendsLateCoin = () =>
    Encoder.encode([
      new Map<number, unknown>([
        [0, [[Buffer.from("11".repeat(32), "hex"), 0], [Buffer.from("77".repeat(32), "hex"), 1]]],
        [1, [[Buffer.from((tyUtils.getAddressFromString(OUTSIDER) as tyTypes.ShelleyAddress).getHex(), "hex"), 5_800_000]]],
        [2, 200_000],
      ]),
      new Map(),
      true,
      null,
    ]).toString("hex");

  it("a wallet input the summary did not see gets no witness: Sign answers ProofGeneration, not a signature", async () => {
    // First read (the summary): empty. Every later read: the coin is there.
    mocks.fetchUtxos.mockResolvedValueOnce([]).mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "late1", origin: ORIGIN, method: "signTx", params: [spendsLateCoin(), true] }));
    const approve = await view.findByText(en.cip30_approve);
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    const readsAtSummary = mocks.fetchUtxos.mock.calls.length;
    fireEvent.click(approve);
    await waitFor(() => expect(port.sent.find((m) => m.id === "late1")).toBeDefined());
    const res = port.sent.find((m) => m.id === "late1")!.result!;
    expect(res).toMatchObject({ ok: false, error: { code: 1, info: en.sign_no_required_witnesses } });
    expect(res.value).toBeUndefined();
    expect(mocks.fetchUtxos.mock.calls.length).toBe(readsAtSummary);
  });

  it("the same transaction, with the coin seen at summary time, is signed by that coin's key", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "late2", origin: ORIGIN, method: "signTx", params: [spendsLateCoin(), true] }));
    const approve = await view.findByText(en.cip30_approve);
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(approve);
    await waitFor(() => expect(port.sent.find((m) => m.id === "late2")).toBeDefined());
    const res = port.sent.find((m) => m.id === "late2")!.result!;
    expect(res.ok).toBe(true);
    const ws = Decoder.decode(Buffer.from(res.value as string, "hex")).value as Map<number, [Buffer, Buffer][]>;
    expect(Array.from(ws.get(0)!).map(([pub]) => Buffer.from(blake2b224(pub)).toString("hex"))).toEqual([
      acct1.external[0]!.keyHashHex,
    ]);
  });
});

describe("signTx on a LAMP drip-pot claim, partialSign = true", () => {
  it("shows the burn and the collateral at risk, and Sign returns the witness set for this wallet's two keys", async () => {
    const fee = { txId: "71".repeat(32), index: 1 };
    const coll = { txId: "72".repeat(32), index: 0, lovelace: BigInt(5_000_000) };
    const at = (bech: string) => tyUtils.getAddressFromString(bech) as tyTypes.ShelleyAddress;
    const inputs = () => [
      { txId: fee.txId, index: fee.index, amount: new BigNumber("5000000"), tokens: [], address: at(acct1.external[0]!.address) },
      { txId: coll.txId, index: coll.index, amount: new BigNumber("5000000"), tokens: [], address: at(acct1.external[1]!.address) },
    ];
    mocks.fetchUtxos.mockResolvedValue(inputs());
    const cbor = dripClaimTxHex({
      walletAddressHex: at(acct1.external[0]!.address).getHex(),
      feeInput: fee,
      collateralInput: coll,
      network: 0,
    });
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "c1", origin: ORIGIN, method: "signTx", params: [cbor, true] }));
    const approve = await view.findByText(en.cip30_approve);
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    const text = view.container.textContent ?? "";
    expect(text).toContain(en.cip30_burns);
    expect(text).toContain(AUTH_NAME.slice(0, 8));
    expect(text).toContain(en.cip30_collateral_risk.replace("{{ada}}", formatAda(BigInt(1_500_000))));
    fireEvent.click(approve);
    await waitFor(() => expect(port.sent.find((m) => m.id === "c1")).toBeDefined());
    const res = port.sent.find((m) => m.id === "c1")!.result!;
    expect(res.ok).toBe(true);
    const ws = Decoder.decode(Buffer.from(res.value as string, "hex")).value as Map<number, [Buffer, Buffer][]>;
    expect([...ws.keys()]).toEqual([0]);
    const hashes = Array.from(ws.get(0)!).map(([pub]) => Buffer.from(blake2b224(pub)).toString("hex")).sort();
    expect(hashes).toEqual([acct1.external[0]!.keyHashHex, acct1.external[1]!.keyHashHex].sort());
    // Each signature checks over the hash of the body bytes exactly as sent.
    const tx = Buffer.from(cbor, "hex");
    const body = Buffer.from(Encoder.encode((Decoder.decode(tx).value as unknown[])[0]));
    expect(tx.subarray(1, 1 + body.length).equals(body)).toBe(true);
    const { verify, createPublicKey } = await import("node:crypto");
    for (const [pub, sig] of ws.get(0)!) {
      const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pub]);
      expect(verify(null, Buffer.from(blake2b256(body)), createPublicKey({ key: spki, format: "der", type: "spki" }), sig)).toBe(true);
    }
  });
});

describe("signTx partialSign: a key another wallet must add", () => {
  // This wallet's input, plus field 14 naming a key hash this wallet does not
  // hold — a co-signer. Without partialSign the dApp said this wallet could
  // finish alone, and it cannot.
  const coSigned = () =>
    Encoder.encode([
      new Map<number, unknown>([
        [0, [[Buffer.from("77".repeat(32), "hex"), 1]]],
        [1, [[Buffer.from((tyUtils.getAddressFromString(OUTSIDER) as tyTypes.ShelleyAddress).getHex(), "hex"), 1_000_000]]],
        [2, 200_000],
        [14, [Buffer.from("ee".repeat(28), "hex")]],
      ]),
      new Map(),
      true,
      null,
    ]).toString("hex");

  const run = async (id: string, params: unknown[]) => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id, origin: ORIGIN, method: "signTx", params }));
    const approve = await view.findByText(en.cip30_approve);
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(approve);
    await waitFor(() => expect(port.sent.find((m) => m.id === id)).toBeDefined());
    return port.sent.find((m) => m.id === id)!.result!;
  };

  it("without partialSign answers ProofGeneration (1), not a partial witness set", async () => {
    const res = await run("p1", [coSigned()]);
    expect(res).toMatchObject({ ok: false, error: { code: 1, info: en.sign_key_not_in_wallet } });
  });

  it("with partialSign = true answers this wallet's one witness", async () => {
    const res = await run("p2", [coSigned(), true]);
    expect(res.ok).toBe(true);
    const ws = Decoder.decode(Buffer.from(res.value as string, "hex")).value as Map<number, [Buffer, Buffer][]>;
    const hashes = Array.from(ws.get(0)!).map(([pub]) => Buffer.from(blake2b224(pub)).toString("hex"));
    expect(hashes).toEqual([acct1.external[0]!.keyHashHex]);
  });
});

describe("enable: Reject is APIError.Refused (-3), the code CIP-30 gives a declined connection", () => {
  it("answers -3, not TxSignError.UserDeclined (2)", async () => {
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "e1", origin: ORIGIN, method: "enable", params: [] }));
    fireEvent.click(await view.findByText(en.cip30_reject));
    await waitFor(() => expect(port.sent.find((m) => m.id === "e1")).toBeDefined());
    expect(port.sent.find((m) => m.id === "e1")!.result).toMatchObject({ ok: false, error: { code: -3 } });
  });
});

describe("an idle lock closes the port the unlocked account answered on", () => {
  it("disconnects, and a request still arriving on that port is refused, not served by a wiped account", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // Restart the idle timer under fake time, then let it run out.
      fireEvent.mouseDown(window);
      act(() => void vi.advanceTimersByTime(DEFAULT_LOCK_TIMEOUT_MS + 1));
    } finally {
      vi.useRealTimers();
    }
    await view.findByPlaceholderText(en.local_password);
    expect(port.disconnected).toBe(true);
    const res = await ask(port, "r1", "getUtxos", []);
    expect(res.result).toMatchObject({ ok: false, error: { code: -3, info: en.cip30_window_locked } });
    expect(mocks.fetchUtxos).not.toHaveBeenCalled();
  });

  it("refuses a request that lands after the lock fires but before the window re-renders", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.mouseDown(window);
      // The lock and the request share one tick: React commits only when the
      // act callback returns, so the listener still holds the old `account` and
      // the port is still open. Only the ref says the account is gone.
      act(() => {
        vi.advanceTimersByTime(DEFAULT_LOCK_TIMEOUT_MS + 1);
        expect(port.disconnected).toBe(false);
        port.deliver({ type: "request", id: "gap1", origin: ORIGIN, method: "getUtxos", params: [] });
      });
    } finally {
      vi.useRealTimers();
    }
    await view.findByPlaceholderText(en.local_password);
    const res = port.sent.find((m) => m.type === "result" && m.id === "gap1");
    expect(res?.result).toMatchObject({ ok: false, error: { code: -3, info: en.cip30_window_locked } });
    expect(mocks.fetchUtxos).not.toHaveBeenCalled();
  });
});

describe("a summary read late lands only on the request it was read for", () => {
  const pays = (lovelace: number) =>
    Encoder.encode([
      new Map<number, unknown>([
        [0, [[Buffer.from("11".repeat(32), "hex"), 0]]],
        [1, [[Buffer.from((tyUtils.getAddressFromString(OUTSIDER) as tyTypes.ShelleyAddress).getHex(), "hex"), lovelace]]],
        [2, 200_000],
      ]),
      new Map(),
      true,
      null,
    ]).toString("hex");
  const later = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };
  const ticks = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };

  // The request check on its own, as a function: React 19 commits the Reject
  // (and runs the effect's cleanup) before a late read continues, so through
  // the window `cancelled` already catches the cases below. This pins the
  // check that holds whatever order React evaluates the updater in.
  it("decidingFor accepts only the decide screen for the very same request object", async () => {
    const { decidingFor } = await import("../../../../extension/src/approve");
    const a = { id: "1", origin: ORIGIN, method: "signTx", params: [pays(1_111_111)] };
    const sameIdOtherTx = { id: "1", origin: ORIGIN, method: "signTx", params: [pays(2_222_222)] };
    expect(decidingFor({ at: "decide", req: a }, a)).toBe(true);
    expect(decidingFor({ at: "decide", req: sameIdOtherTx }, a)).toBe(false);
    expect(decidingFor({ at: "decide", req: { ...a, id: "2" } }, a)).toBe(false);
    expect(decidingFor({ at: "idle" }, a)).toBe(false);
    expect(decidingFor({ at: "connect", req: a }, a)).toBe(false);
  });

  // Reject the first request and deliver the second in one act, then let the
  // first one's read finish: the screen must show the second transaction.
  for (const secondId of ["second", "first"]) {
    it(`Reject + a new request (id ${secondId === "first" ? "reused" : "fresh"}) in one tick: the screen shows the new transaction`, async () => {
      const firstRead = later<unknown[]>();
      mocks.fetchUtxos.mockImplementationOnce(() => firstRead.promise).mockResolvedValue(ourInputs());
      const { port, view } = await unlocked();
      act(() => port.deliver({ type: "request", id: "first", origin: ORIGIN, method: "signTx", params: [pays(1_111_111), true] }));
      await waitFor(() => expect(mocks.fetchUtxos).toHaveBeenCalledTimes(1));
      const reject = await view.findByText(en.cip30_reject);
      await act(async () => {
        fireEvent.click(reject);
        port.deliver({ type: "request", id: secondId, origin: ORIGIN, method: "signTx", params: [pays(2_222_222), true] });
        firstRead.resolve(ourInputs());
        await ticks();
      });
      expect(port.sent.find((m) => m.type === "result" && m.id === "first")!.result).toMatchObject({ ok: false, error: { code: 2 } });
      await waitFor(() => expect(view.container.textContent).toContain(`${formatAda(BigInt(2_222_222))} ADA`));
      expect(view.container.textContent).not.toContain(`${formatAda(BigInt(1_111_111))} ADA`);
    });
  }

  // A language switch re-runs the effect for the request still on screen. The
  // first read is answered later, from an older view of the wallet that does
  // not hold the coin; if it landed it would replace the newer summary and
  // view, and Sign would refuse a coin the screen had just shown as this
  // wallet's. `cancelled` is the guard here — the request is the same one.
  it("a language switch while the first read is out: the late first read does not replace the newer one", async () => {
    const spendsOurCoin = Encoder.encode([
      new Map<number, unknown>([
        [0, [[Buffer.from("77".repeat(32), "hex"), 1]]],
        [1, [[Buffer.from((tyUtils.getAddressFromString(OUTSIDER) as tyTypes.ShelleyAddress).getHex(), "hex"), 4_800_000]]],
        [2, 200_000],
      ]),
      new Map(),
      true,
      null,
    ]).toString("hex");
    const firstRead = later<unknown[]>();
    mocks.fetchUtxos.mockImplementationOnce(() => firstRead.promise).mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    try {
      act(() => port.deliver({ type: "request", id: "lang1", origin: ORIGIN, method: "signTx", params: [spendsOurCoin, false] }));
      await waitFor(() => expect(mocks.fetchUtxos).toHaveBeenCalledTimes(1));
      await act(async () => {
        await i18n.changeLanguage("vi");
      });
      const approve = await view.findByText(vi_.cip30_approve);
      await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
      await act(async () => {
        firstRead.resolve([]);
        await ticks();
      });
      fireEvent.click(view.getByText(vi_.cip30_approve));
      await waitFor(() => expect(port.sent.find((m) => m.id === "lang1")).toBeDefined());
      expect(port.sent.find((m) => m.id === "lang1")!.result!.ok).toBe(true);
    } finally {
      await act(async () => {
        await i18n.changeLanguage("en");
      });
    }
  });
});

describe("signTx with a withdrawal from a script account that is not this wallet's", () => {
  // An ordinary spend of this wallet's coin, with one line slipped in: a
  // 0-lovelace withdrawal from a script reward account carrying a `reward`
  // redeemer, next to a script input. A contract that counts "a withdrawal for
  // my credential, signed by these keys" as a vote takes this signature as one.
  const SCRIPT_REWARD = "f0" + "5c".repeat(28);
  const injected = () =>
    Encoder.encode([
      new Map<number, unknown>([
        [0, [[Buffer.from("77".repeat(32), "hex"), 1], [Buffer.from("aa".repeat(32), "hex"), 0]]],
        [1, [[Buffer.from((tyUtils.getAddressFromString(OUTSIDER) as tyTypes.ShelleyAddress).getHex(), "hex"), 2_000_000]]],
        [2, 300_000],
        [5, new Map([[Buffer.from(SCRIPT_REWARD, "hex"), 0]])],
      ]),
      new Map<number, unknown>([
        [
          5,
          new Map<unknown, unknown>([
            [[0, 1], [0, [1000, 100000]]],
            [[3, 0], [0, [1000, 100000]]],
          ]),
        ],
      ]),
      true,
      null,
    ]).toString("hex");
  const stakeAddress = bech32.encode("stake_test", bech32.toWords(Buffer.from(SCRIPT_REWARD, "hex")), 1000);
  const ticks = async () => {
    for (let i = 0; i < 5; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  };

  it("names the withdrawal and its redeemer, keeps Sign locked, and signs only after that entry is ticked", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "fw1", origin: ORIGIN, method: "signTx", params: [injected(), true] }));
    await view.findByText(en.cip30_foreign_actions_heading);
    expect(view.container.textContent).toContain(stakeAddress);
    expect(view.container.textContent).toContain(en.cip30_withdrawal_redeemer);
    expect(view.container.textContent).toContain(`${"aa".repeat(32)}#0`);
    expect(view.container.textContent).toContain(en.cip30_input_redeemer);
    const approve = view.getByText(en.cip30_approve) as HTMLButtonElement;
    // The summary is on screen and nothing else holds the button: the lock is
    // the unconfirmed withdrawal, and it holds.
    await ticks();
    expect(approve.disabled).toBe(true);
    expect(view.getByTestId("sign-locked")).toBeTruthy();
    fireEvent.click(approve);
    expect(port.sent.find((m) => m.id === "fw1")).toBeUndefined();

    fireEvent.click(view.getByTestId(`confirm-${SCRIPT_REWARD}`));
    await waitFor(() => expect(approve.disabled).toBe(false));
    fireEvent.click(approve);
    await waitFor(() => expect(port.sent.find((m) => m.id === "fw1")).toBeDefined());
    const res = port.sent.find((m) => m.id === "fw1")!.result!;
    expect(res.ok).toBe(true);
    const ws = Decoder.decode(Buffer.from(res.value as string, "hex")).value as Map<number, [Buffer, Buffer][]>;
    expect(Array.from(ws.get(0)!).map(([pub]) => Buffer.from(blake2b224(pub)).toString("hex"))).toEqual([
      acct1.external[0]!.keyHashHex,
    ]);
  });

  it("unticking the entry locks Sign again, and a click then sends nothing", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "fw4", origin: ORIGIN, method: "signTx", params: [injected(), true] }));
    await view.findByText(en.cip30_foreign_actions_heading);
    const approve = view.getByText(en.cip30_approve) as HTMLButtonElement;
    await ticks();
    const box = view.getByTestId(`confirm-${SCRIPT_REWARD}`) as HTMLInputElement;
    fireEvent.click(box);
    await waitFor(() => expect(approve.disabled).toBe(false));
    fireEvent.click(box);
    await waitFor(() => expect(approve.disabled).toBe(true));
    expect(box.checked).toBe(false);
    expect(view.getByTestId("sign-locked")).toBeTruthy();
    fireEvent.click(approve);
    await ticks();
    expect(port.sent.find((m) => m.id === "fw4")).toBeUndefined();
  });

  it("a new request starts with nothing confirmed", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "fw2", origin: ORIGIN, method: "signTx", params: [injected(), true] }));
    await view.findByText(en.cip30_foreign_actions_heading);
    fireEvent.click(view.getByTestId(`confirm-${SCRIPT_REWARD}`));
    fireEvent.click(view.getByText(en.cip30_reject));
    await waitFor(() => expect(port.sent.find((m) => m.id === "fw2")).toBeDefined());
    act(() => port.deliver({ type: "request", id: "fw3", origin: ORIGIN, method: "signTx", params: [injected(), true] }));
    await view.findByText(en.cip30_foreign_actions_heading);
    await ticks();
    expect((view.getByText(en.cip30_approve) as HTMLButtonElement).disabled).toBe(true);
    expect((view.getByTestId(`confirm-${SCRIPT_REWARD}`) as HTMLInputElement).checked).toBe(false);
  });

  // submitTx signs nothing. The withdrawal is still named, but a lock note and
  // boxes nobody can tick, beside a Send button that works, would teach the
  // person that this note means nothing.
  it("submitTx names the same withdrawal without boxes or a lock note, and Send works", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "fw4", origin: ORIGIN, method: "submitTx", params: [injected()] }));
    await view.findByText(en.cip30_foreign_actions_heading);
    expect(view.container.textContent).toContain(stakeAddress);
    expect(view.container.textContent).toContain(en.cip30_withdrawal_redeemer);
    await ticks();
    expect(view.queryByTestId("sign-locked")).toBeNull();
    expect(view.queryByTestId(`confirm-${SCRIPT_REWARD}`)).toBeNull();
    const send = view.getByText(en.cip30_submit_cta) as HTMLButtonElement;
    await waitFor(() => expect(send.disabled).toBe(false));
  });
});

describe("signTx with tokens a website's transaction creates", () => {
  // An ordinary spend of this wallet's coin, with two tokens created under one
  // policy. Each unit is its own box; Sign waits for both.
  const POLICY = "a1".repeat(28);
  const GOLD = Buffer.from("GOLD", "utf8").toString("hex");
  const SILVER = Buffer.from("SILVER", "utf8").toString("hex");
  const minting = () =>
    Encoder.encode([
      new Map<number, unknown>([
        [0, [[Buffer.from("77".repeat(32), "hex"), 1]]],
        [1, [[Buffer.from((tyUtils.getAddressFromString(OUTSIDER) as tyTypes.ShelleyAddress).getHex(), "hex"), 2_000_000]]],
        [2, 300_000],
        [9, new Map([[Buffer.from(POLICY, "hex"), new Map([[Buffer.from(GOLD, "hex"), 1], [Buffer.from(SILVER, "hex"), 2]])]])],
      ]),
      new Map<number, unknown>(),
      true,
      null,
    ]).toString("hex");
  const ticks = async () => {
    for (let i = 0; i < 5; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  };

  it("lists each token, keeps Sign locked until every unit is ticked, then signs", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "mt1", origin: ORIGIN, method: "signTx", params: [minting(), true] }));
    await view.findByText(en.cip30_mints_heading);
    expect(view.container.textContent).toContain("1 GOLD");
    expect(view.container.textContent).toContain("2 SILVER");
    const approve = view.getByText(en.cip30_approve) as HTMLButtonElement;
    await ticks();
    expect(approve.disabled).toBe(true);
    expect(view.getByTestId("sign-locked")).toBeTruthy();

    // One of two units under the same policy: still locked, and a click sends nothing.
    fireEvent.click(view.getByTestId(`confirm-mint-${POLICY}${GOLD}`));
    await ticks();
    expect(approve.disabled).toBe(true);
    fireEvent.click(approve);
    await ticks();
    expect(port.sent.find((m) => m.id === "mt1")).toBeUndefined();

    fireEvent.click(view.getByTestId(`confirm-mint-${POLICY}${SILVER}`));
    await waitFor(() => expect(approve.disabled).toBe(false));
    fireEvent.click(approve);
    await waitFor(() => expect(port.sent.find((m) => m.id === "mt1")).toBeDefined());
    const res = port.sent.find((m) => m.id === "mt1")!.result!;
    expect(res.ok).toBe(true);
    const ws = Decoder.decode(Buffer.from(res.value as string, "hex")).value as Map<number, [Buffer, Buffer][]>;
    expect(Array.from(ws.get(0)!).map(([pub]) => Buffer.from(blake2b224(pub)).toString("hex"))).toEqual([
      acct1.external[0]!.keyHashHex,
    ]);
  });
});

// Issue #59, points 1 and 3: an idle lock while a request is on screen
// cancels it and says so — to the site, with the lock's own translated
// sentence, and to the person, once they come back and unlock; the refusals a
// site reads come from the locale files, not fixed English.
describe("#59: the idle lock over a request on screen, and translated refusals", () => {
  it("cancels the request, tells the site with cip30_window_locked, and says so after unlocking", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "lock1", origin: ORIGIN, method: "signTx", params: [SIGNED_TX] }));
    // The request is on screen, described.
    await view.findByText(en.cip30_leaves_wallet);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.mouseDown(window);
      act(() => void vi.advanceTimersByTime(DEFAULT_LOCK_TIMEOUT_MS + 1));
    } finally {
      vi.useRealTimers();
    }

    // The site is told at once, with the lock's own sentence — not left
    // waiting on a request whose screen is gone.
    const told = port.sent.find((m) => m.type === "result" && m.id === "lock1");
    expect(told?.result).toMatchObject({ ok: false, error: { code: -3, info: en.cip30_window_locked } });

    // The locked screen says what happened to the request, not just "unlock".
    const notice = en.cip30_lock_cancelled.replace("{{origin}}", "dex.example");
    expect(await view.findByText(notice)).toBeTruthy();

    // And it is still said after unlocking, on the "Connected" screen the
    // person comes back to — which otherwise reads as if nothing had been asked.
    const pw = await view.findByPlaceholderText(en.local_password);
    fireEvent.change(pw, { target: { value: PASSWORD } });
    fireEvent.click(view.getByText(en.local_unlock_cta));
    await waitFor(() => expect(view.getByText(en.cip30_connected)).toBeTruthy(), { timeout: 20_000 });
    expect(view.getByText(notice)).toBeTruthy();
  });

  it("refuses a second request while one is on screen, with the translated sentence", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "one1", origin: ORIGIN, method: "signTx", params: [SIGNED_TX] }));
    await view.findByText(en.cip30_leaves_wallet);
    act(() => port.deliver({ type: "request", id: "one2", origin: ORIGIN, method: "signTx", params: [SIGNED_TX] }));
    await waitFor(() => {
      const res = port.sent.find((m) => m.type === "result" && m.id === "one2");
      expect(res?.result).toMatchObject({ ok: false, error: { code: -3, info: en.cip30_one_at_a_time } });
    });
    // The first request is untouched on screen.
    expect(view.getByText(en.cip30_leaves_wallet)).toBeTruthy();
  });

  it("refuses a request naming another site, with the translated sentence", async () => {
    const { port } = await unlocked();
    act(() =>
      port.deliver({ type: "request", id: "mm1", origin: "https://other.example", method: "getUtxos", params: [] }),
    );
    await waitFor(() => {
      const res = port.sent.find((m) => m.type === "result" && m.id === "mm1");
      expect(res?.result).toMatchObject({ ok: false, error: { code: -3, info: en.cip30_origin_mismatch } });
    });
  });
});

describe("a window is told when its answer was dropped", () => {
  it("says the site was disconnected, so the answer was not delivered", async () => {
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "drop1", origin: ORIGIN, method: "signTx", params: [SIGNED_TX] }));
    await view.findByText(en.cip30_leaves_wallet);
    // The worker re-checks the grant after the window answers; this is that
    // re-check failing, reported back down the same port.
    act(() => port.deliver({ type: "answer-dropped", id: "drop1" }));
    const notice = await view.findByText(en.cip30_answer_dropped);
    expect(notice.getAttribute("role")).toBe("alert");
  });
});

describe("unlock leaves no seed bytes behind", () => {
  async function typeAndUnlock() {
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <Approve />
      </I18nextProvider>,
    );
    const view = within(container);
    const pw = await view.findByPlaceholderText(en.local_password);
    fireEvent.change(pw, { target: { value: PASSWORD } });
    fireEvent.click(view.getByText(en.local_unlock_cta));
    return view;
  }

  it("wipes the opened entropy once the account is built", async () => {
    mocks.entropies.length = 0;
    const before = ports.length;
    await typeAndUnlock();
    await waitFor(() => expect(ports.length).toBe(before + 1), { timeout: 20_000 });
    expect(mocks.entropies).toHaveLength(1);
    expect(mocks.entropies[0]!.every((b) => b === 0)).toBe(true);
  });

  it("wipes the opened entropy when the account fails to build after the vault opened", async () => {
    mocks.entropies.length = 0;
    mocks.failNextAccount = true;
    const before = ports.length;
    const view = await typeAndUnlock();
    // The library's English never reaches the screen: one translated sentence
    // and a reference the console carries too.
    await view.findByText(en.cip30_unlock_failed.replace("{{ref}}", "UNLOCK-Error"), undefined, { timeout: 20_000 });
    expect(view.queryByText(/account could not be built/)).toBeNull();
    expect(mocks.entropies).toHaveLength(1);
    // The vault did open: these were the real seed bytes, not an empty buffer.
    expect(mocks.entropies[0]!.length).toBe(ENTROPY.length);
    expect(mocks.entropies[0]!.every((b) => b === 0)).toBe(true);
    // And the window did not connect to the worker with no account.
    expect(ports.length).toBe(before);
  });
});

describe("mainnet: signTx and submitTx are refused while the host has not turned mainnet spending on", () => {
  // The stored wallet is switched to mainnet for this block only. The window
  // builds its account from `w.network`, so every account below is mainnet's.
  const wallet = () => mocks.wallets[0] as StoredWallet;
  let mainnetPrimary: string;
  let mainnetRewardHex: string;
  const MAINNET_OUTSIDER = baseAddress("ab".repeat(28), "cd".repeat(28), 1);
  const at = (bech: string) => tyUtils.getAddressFromString(bech) as tyTypes.ShelleyAddress;
  /** This wallet's mainnet coin 77…#1, spent to someone else's mainnet address. */
  const mainnetTx = () =>
    Encoder.encode([
      new Map<number, unknown>([
        [0, [[Buffer.from("77".repeat(32), "hex"), 1]]],
        [1, [[Buffer.from(at(MAINNET_OUTSIDER).getHex(), "hex"), 4_800_000]]],
        [2, 200_000],
      ]),
      new Map(),
      true,
      null,
    ]).toString("hex");
  const mainnetInputs = () => [
    { txId: "77".repeat(32), index: 1, amount: new BigNumber("5000000"), tokens: [], address: at(mainnetPrimary) },
  ];

  beforeAll(async () => {
    const a1 = await accountFromEntropy(ENTROPY, 1, 1);
    mainnetPrimary = primaryAddress(a1);
    mainnetRewardHex = Buffer.from(bech32.fromWords(bech32.decode(a1.rewardAddress, 1023).words)).toString("hex");
  });
  beforeEach(() => {
    wallet().network = 1;
    vi.mocked(signForeignTx).mockClear();
  });
  afterEach(() => {
    wallet().network = 0;
    setMainnetSpending(false);
  });

  it("signTx is TxSignError.UserDeclined (2) with the gate's sentence, at once: no wallet read, no unlock, no signature", async () => {
    mocks.fetchUtxos.mockResolvedValue(mainnetInputs());
    const { port, view } = await unlocked();
    const accountsBuilt = mocks.accounts.length;
    const res = await ask(port, "m1", "signTx", [mainnetTx()]);
    expect(res.result).toEqual({ ok: false, error: { code: 2, info: en.mainnet_spending_blocked } });
    // The site gets the gate's own sentence; the person is told, in the
    // window's sentence, that it was this website's request that was refused.
    expect((await view.findByTestId("mainnet-blocked")).textContent).toBe(en.cip30_mainnet_tx_refused);
    // No decide screen, no password prompt, no second unlock, no wallet read, no signer.
    expect(view.queryByText(en.cip30_approve)).toBeNull();
    expect(view.queryByPlaceholderText(en.local_password)).toBeNull();
    expect(mocks.accounts.length).toBe(accountsBuilt);
    expect(mocks.fetchUtxos).not.toHaveBeenCalled();
    expect(signForeignTx).not.toHaveBeenCalled();
  });

  it("submitTx is TxSendError.Refused (1) with the gate's sentence, and nothing reaches the provider", async () => {
    mocks.fetchUtxos.mockResolvedValue(mainnetInputs());
    mocks.submitTx.mockResolvedValue("ab".repeat(32));
    const { port, view } = await unlocked();
    const res = await ask(port, "m2", "submitTx", [SIGNED_TX]);
    expect(res.result).toEqual({ ok: false, error: { code: 1, info: en.mainnet_spending_blocked } });
    expect((await view.findByTestId("mainnet-blocked")).textContent).toBe(en.cip30_mainnet_tx_refused);
    expect(view.queryByText(en.cip30_submit_cta)).toBeNull();
    expect(mocks.submitTx).not.toHaveBeenCalled();
  });

  it("getNetworkId and getBalance are still answered on mainnet", async () => {
    mocks.fetchUtxos.mockResolvedValue(mainnetInputs());
    const { port } = await unlocked();
    expect((await ask(port, "m3", "getNetworkId", [])).result).toEqual({ ok: true, value: 1 });
    expect((await ask(port, "m4", "getBalance", [])).result!.ok).toBe(true);
  });

  it("signData is not gated: it moves no value, and the stake key still signs on mainnet", async () => {
    const { port, view } = await unlocked();
    const payload = Buffer.from("hello mainnet", "utf8").toString("hex");
    act(() => port.deliver({ type: "request", id: "m5", origin: ORIGIN, method: "signData", params: [mainnetRewardHex, payload] }));
    fireEvent.click(await view.findByText(en.cip30_sign_data_cta));
    await waitFor(() => expect(port.sent.find((m) => m.id === "m5")).toBeDefined());
    expect(port.sent.find((m) => m.id === "m5")!.result!.ok).toBe(true);
    expect(view.queryByTestId("mainnet-blocked")).toBeNull();
  });

  describe("with setMainnetSpending(true)", () => {
    it("signTx is described and signed as before", async () => {
      setMainnetSpending(true);
      mocks.fetchUtxos.mockResolvedValue(mainnetInputs());
      const { port, view } = await unlocked();
      act(() => port.deliver({ type: "request", id: "m6", origin: ORIGIN, method: "signTx", params: [mainnetTx()] }));
      const approve = await view.findByText(en.cip30_approve);
      await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(approve);
      await waitFor(() => expect(port.sent.find((m) => m.id === "m6")).toBeDefined());
      expect(port.sent.find((m) => m.id === "m6")!.result!.ok).toBe(true);
      expect(signForeignTx).toHaveBeenCalledTimes(1);
      expect(view.queryByTestId("mainnet-blocked")).toBeNull();
    });

    it("submitTx is described and sent to mainnet as before", async () => {
      setMainnetSpending(true);
      mocks.fetchUtxos.mockResolvedValue(mainnetInputs());
      mocks.submitTx.mockResolvedValue("ab".repeat(32));
      const { port, view } = await unlocked();
      const tx = mainnetTx();
      act(() => port.deliver({ type: "request", id: "m7", origin: ORIGIN, method: "submitTx", params: [tx] }));
      const send = await view.findByText(en.cip30_submit_cta);
      await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(send);
      await waitFor(() => expect(port.sent.find((m) => m.id === "m7")).toBeDefined());
      expect(mocks.submitTx).toHaveBeenCalledWith(1, tx);
      expect(port.sent.find((m) => m.id === "m7")!.result).toEqual({ ok: true, value: "ab".repeat(32) });
    });
  });
});

describe("a testnet account is not touched by the mainnet gate", () => {
  it("submitTx reaches the decide screen with the gate at its default", async () => {
    vi.mocked(signForeignTx).mockClear();
    mocks.fetchUtxos.mockResolvedValue(ourInputs());
    mocks.submitTx.mockResolvedValue("ab".repeat(32));
    const { port, view } = await unlocked();
    act(() => port.deliver({ type: "request", id: "n1", origin: ORIGIN, method: "submitTx", params: [SIGNED_TX] }));
    const send = await view.findByText(en.cip30_submit_cta);
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(port.sent.find((m) => m.id === "n1")).toBeDefined());
    expect(mocks.submitTx).toHaveBeenCalledWith(0, SIGNED_TX);
    expect(view.queryByTestId("mainnet-blocked")).toBeNull();
  });
});

describe("the mainnet sentence belongs to the account that was refused", () => {
  it("is gone once the window relocks and opens onto a testnet wallet", async () => {
    const w = mocks.wallets[0] as StoredWallet;
    w.network = 1;
    try {
      const { port, view } = await unlocked();
      const res = await ask(port, "s1", "signTx", [SIGNED_TX]);
      expect(res.result!.ok).toBe(false);
      await view.findByTestId("mainnet-blocked");
      // Idle lock, then the same window is unlocked onto a testnet wallet.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        fireEvent.mouseDown(window);
        act(() => void vi.advanceTimersByTime(DEFAULT_LOCK_TIMEOUT_MS + 1));
      } finally {
        vi.useRealTimers();
      }
      const pw = await view.findByPlaceholderText(en.local_password);
      w.network = 0;
      const before = ports.length;
      fireEvent.change(pw, { target: { value: PASSWORD } });
      fireEvent.click(view.getByText(en.local_unlock_cta));
      await waitFor(() => expect(ports.length).toBe(before + 1), { timeout: 20_000 });
      await waitFor(() => expect(view.container.textContent).toContain(en.cip30_connected));
      // The effect that opens the port also clears the sentence, and React
      // draws that one render later: on a slow machine "Connected" and the old
      // sentence are both there for a moment.
      await waitFor(() => expect(view.queryByTestId("mainnet-blocked")).toBeNull());
    } finally {
      w.network = 0;
    }
  });
});

describe("a mainnet refusal is told on the screen that is open when it lands", () => {
  it("shows on a signData screen still waiting, not only after it is dealt with", async () => {
    const w = mocks.wallets[0] as StoredWallet;
    w.network = 1;
    try {
      const { port, view } = await unlocked();
      const rewardHex = Buffer.from(
        bech32.fromWords(bech32.decode((await accountFromEntropy(ENTROPY, 1, 1)).rewardAddress, 1023).words),
      ).toString("hex");
      const payload = Buffer.from("hello", "utf8").toString("hex");
      act(() => port.deliver({ type: "request", id: "d1", origin: ORIGIN, method: "signData", params: [rewardHex, payload] }));
      await view.findByText(en.cip30_sign_data_cta);
      const res = await ask(port, "d2", "signTx", [SIGNED_TX]);
      expect(res.result!.ok).toBe(false);
      // The signData screen is still the one open, and it carries the sentence.
      expect(view.getByText(en.cip30_sign_data_cta)).not.toBeNull();
      expect((await view.findByTestId("mainnet-blocked")).textContent).toBe(en.cip30_mainnet_tx_refused);
      expect(port.sent.find((m) => m.id === "d1")).toBeUndefined();
    } finally {
      w.network = 0;
    }
  });
});

describe("a read does not wipe the mainnet sentence before it can be read", () => {
  it("stays on screen while the site keeps polling with reads", async () => {
    const w = mocks.wallets[0] as StoredWallet;
    w.network = 1;
    try {
      const { port, view } = await unlocked();
      const res = await ask(port, "s1", "signTx", [SIGNED_TX]);
      expect(res.result!.ok).toBe(false);
      await view.findByTestId("mainnet-blocked");
      // Any read reaches the window; whether it is answered is not the point here.
      await ask(port, "b1", "getNetworkId", []);
      await act(async () => {});
      expect(view.queryByTestId("mainnet-blocked")).not.toBeNull();
    } finally {
      w.network = 0;
    }
  });
});
