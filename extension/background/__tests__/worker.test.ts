/**
 * Which ports the worker lets answer for a site.
 *
 * A port's name is picked by whoever calls `chrome.runtime.connect`, so any
 * page of this extension could open one called `WALLET_PORT` and send a
 * `hello` naming a site. The worker must only take that from the approval
 * window, `approve.html`, judged from `port.sender.url` — which the browser
 * fills in, not the caller.
 *
 * What is observed is `isEnabled` for a granted site: it answers `true` only
 * while a wallet window is attached for that site. So a refused `hello` reads
 * `false`, an accepted one `true`.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { CHANNEL, WALLET_PORT } from "../../src/rpc/protocol";
import enWallet from "../../../locales/en/wallet.json";

const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const SITES = {
  popup: "https://popup.example",
  lookalike: "https://lookalike.example",
  nosender: "https://nosender.example",
  web: "https://web.example",
  window: "https://dex.example",
  noWindowId: "https://noid.example",
  closedWindow: "https://closed-window.example",
} as const;

/** What `chrome.windows.create` answers; a test may swap it. */
let createWindow: () => Promise<{ id?: number } | undefined> = async () => ({ id: 1 });

const setAccessLevel = vi.fn(async () => {});
const onStartup = vi.fn();
const onInstalled = vi.fn();

type Listener = (m: unknown) => void;
let onConnect: (p: unknown) => void;
let onMessage: (msg: unknown, sender: unknown, send: (r: unknown) => void) => boolean | undefined;

beforeAll(async () => {
  const granted = Object.fromEntries(Object.values(SITES).map((o) => [o, true]));
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      onConnect: { addListener: (cb: typeof onConnect) => void (onConnect = cb) },
      onMessage: { addListener: (cb: typeof onMessage) => void (onMessage = cb) },
      onStartup: { addListener: onStartup },
      onInstalled: { addListener: onInstalled },
      getURL: (path: string) => `${EXT}/${path}`,
    },
    storage: {
      session: {
        // Every test site is granted: the question here is only whether a window is attached.
        get: async (key: string) => ({ [key]: granted }),
        set: async () => {},
      },
      local: { setAccessLevel },
    },
    windows: {
      create: () => createWindow(),
      update: async () => ({}),
      onRemoved: { addListener: () => {}, removeListener: () => {} },
    },
  };
  await import("../worker");
});

/** Open a port as the browser would hand it to the worker, and say hello for `origin`. */
function connectAndHello(sender: { url?: string } | undefined, origin: string) {
  let listener: Listener = () => {};
  const port = {
    name: WALLET_PORT,
    sender,
    postMessage: () => {},
    onMessage: { addListener: (cb: Listener) => void (listener = cb) },
    onDisconnect: { addListener: () => {} },
  };
  onConnect(port);
  listener({ type: "hello", origin });
}

function isEnabled(origin: string): Promise<unknown> {
  return new Promise((resolve) => {
    const kept = onMessage(
      { channel: CHANNEL, kind: "req", id: `ie-${origin}`, method: "isEnabled", params: [] },
      { origin, frameId: 0 },
      (r) => resolve((r as { value?: unknown }).value),
    );
    expect(kept).toBe(true);
  });
}

describe("the stored vaults", () => {
  it("are closed to content scripts as soon as the worker starts", () => {
    expect(setAccessLevel).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
    // And the browser runs the worker at its start, and after an install or update.
    expect(onStartup).toHaveBeenCalledTimes(1);
    expect(onInstalled).toHaveBeenCalledTimes(1);
  });
});

describe("only the approval window's port may attach for a site", () => {
  it("refuses a port opened by another extension page (the toolbar popup)", async () => {
    connectAndHello({ url: `${EXT}/popup.html` }, SITES.popup);
    expect(await isEnabled(SITES.popup)).toBe(false);
  });

  it("refuses a URL that merely starts with approve.html", async () => {
    connectAndHello({ url: `${EXT}/approve.html.evil?origin=x` }, SITES.lookalike);
    expect(await isEnabled(SITES.lookalike)).toBe(false);
  });

  it("refuses a port with no sender URL", async () => {
    connectAndHello(undefined, SITES.nosender);
    expect(await isEnabled(SITES.nosender)).toBe(false);
  });

  it("refuses a port whose sender is a web page", async () => {
    connectAndHello({ url: "https://web.example/approve.html" }, SITES.web);
    expect(await isEnabled(SITES.web)).toBe(false);
  });

  it("accepts the approval window, opened with its ?origin= query", async () => {
    connectAndHello({ url: `${EXT}/approve.html?origin=${encodeURIComponent(SITES.window)}` }, SITES.window);
    expect(await isEnabled(SITES.window)).toBe(true);
  });
});

describe("a window the browser opened without an id", () => {
  // `onRemoved` matches the window by id. With none, closing the window could
  // never end the wait, and the page's call would hang with no answer at all.
  for (const answer of [{}, undefined] as const) {
    it(`answers APIError.Refused at once when windows.create returns ${JSON.stringify(answer) ?? "undefined"}`, async () => {
      createWindow = async () => answer;
      try {
        const res = await Promise.race([
          new Promise((resolve) => {
            onMessage(
              { channel: CHANNEL, kind: "req", id: "noid", method: "getUtxos", params: [] },
              { origin: SITES.noWindowId, frameId: 0 },
              resolve,
            );
          }),
          new Promise((resolve) => setTimeout(() => resolve("no answer within 1s"), 1_000)),
        ]);
        expect(res).toMatchObject({ ok: false, error: { code: -3 } });
      } finally {
        createWindow = async () => ({ id: 1 });
      }
    });
  }
});

// Issue #59: a window closed mid-request settles with the method's own decline
// code — the same its Reject button would have answered — and the sentences a
// site reads come from the locale files, not fixed English. A generic
// `APIError.Refused` reads as "the wallet disconnected" to some dApps, which
// answer it by asking `enable` again instead of showing the person anything.
describe("a window closed mid-request answers the method's own decline", () => {
  /** Attach an approval window for `origin` that answers nothing, and how to close it. */
  function attachWindow(origin: string): { close: () => void; requests: unknown[]; answer: (m: unknown) => void } {
    const requests: unknown[] = [];
    let disconnect: () => void = () => {};
    let toWindow: (m: unknown) => void = () => {};
    const port = {
      name: WALLET_PORT,
      sender: { url: `${EXT}/approve.html?origin=${encodeURIComponent(origin)}` },
      postMessage: (m: unknown) => void requests.push(m),
      onMessage: { addListener: (cb: (m: unknown) => void) => void (toWindow = cb) },
      onDisconnect: { addListener: (cb: () => void) => void (disconnect = cb) },
    };
    onConnect(port);
    // The window's hello goes down the port, as the browser would deliver it.
    toWindow({ type: "hello", origin });
    return { close: () => disconnect(), requests, answer: (m: unknown) => toWindow(m) };
  }

  /** One site request through the worker, resolved with what the page is told. */
  function siteRequest(
    origin: string,
    method: string,
  ): Promise<{ ok: boolean; error?: { code: number; info: string } }> {
    return new Promise((resolve) => {
      const kept = onMessage(
        { channel: CHANNEL, kind: "req", id: `close-${method}`, method, params: ["00"] },
        { origin, frameId: 0 },
        (r) => resolve(r as { ok: boolean; error?: { code: number; info: string } }),
      );
      expect(kept).toBe(true);
    });
  }

  for (const [method, code] of [
    ["signTx", 2], // TxSignError.UserDeclined
    ["submitTx", 1], // TxSendError.Refused
    ["signData", 3], // DataSignError.UserDeclined
  ] as const) {
    it(`closing the window during ${method} answers code ${code}, with the translated window-closed sentence`, async () => {
      const origin = SITES.closedWindow;
      const win = attachWindow(origin);
      const answer = siteRequest(origin, method);
      // The request reached the window before it closed.
      await new Promise((r) => setTimeout(r, 20));
      expect(win.requests.length).toBe(1); // the forwarded request, still unanswered
      win.close();
      expect(await answer).toMatchObject({
        ok: false,
        error: { code, info: enWallet.cip30_window_closed },
      });
    });
  }

  it("a site disconnected while its request is open is refused, and the window is told its answer was dropped", async () => {
    const origin = SITES.window;
    const win = attachWindow(origin);
    const answer = siteRequest(origin, "getUtxos");
    await new Promise((r) => setTimeout(r, 20));
    const forwarded = win.requests.find((m) => (m as { type?: string }).type === "request") as {
      id: string;
    };
    expect(forwarded).toBeDefined();

    const chrome = (globalThis as unknown as { chrome: { storage: { session: { get: unknown } } } }).chrome;
    const granted = chrome.storage.session.get;
    chrome.storage.session.get = async () => ({});
    try {
      win.answer({ type: "result", id: forwarded.id, result: { ok: true, value: [] } });
      expect(await answer).toMatchObject({
        ok: false,
        error: { code: -3, info: enWallet.cip30_not_connected },
      });
      // The window-facing request id is the registry's, not the page's; the
      // notice carries the page's id, which the window does not need.
      expect(win.requests).toContainEqual(expect.objectContaining({ type: "answer-dropped" }));
    } finally {
      chrome.storage.session.get = granted;
    }
  });

  it("a site that never connected is refused with the translated sentence", async () => {
    // The grants store answers nothing for this origin, so the worker refuses
    // before any window is asked.
    (globalThis as unknown as { chrome: { storage: { session: { get: unknown } } } }).chrome.storage.session.get =
      async () => ({});
    try {
      const answer = siteRequest("https://never-connected.example", "getUtxos");
      expect(await answer).toMatchObject({
        ok: false,
        error: { code: -3, info: enWallet.cip30_not_connected },
      });
    } finally {
      (globalThis as unknown as { chrome: { storage: { session: { get: unknown } } } }).chrome.storage.session.get =
        async (key: string) => ({ [key]: Object.fromEntries(Object.values(SITES).map((o) => [o, true])) });
    }
  });
});
