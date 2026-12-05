/**
 * The worker as the one writer of the grant record, and a revoke that lands
 * while a request is waiting in the wallet window.
 *
 * Three things are pinned here, through the worker's real message listener:
 * - the popup's revoke message is taken from `popup.html` and from nothing
 *   else, judged from the URL the browser recorded for the sender;
 * - a revoke from the popup and a grant from an `enable` landing in the same
 *   moment both reach storage (they share the worker's one queue);
 * - a site disconnected while its request sat in the window gets no answer
 *   from that window, only a refusal.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { CHANNEL, WALLET_PORT } from "../../src/rpc/protocol";
import { listGrants, REVOKE_GRANT, type SessionArea } from "../grants";
import enWallet from "../../../locales/en/wallet.json";

const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

/** `chrome.storage.session` in memory; every call yields, as the real one does. */
function memoryArea(): SessionArea {
  const raw: Record<string, unknown> = {};
  const copy = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  return {
    get: async (keys) => {
      await tick();
      const names = keys === null ? Object.keys(raw) : Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(names.filter((k) => k in raw).map((k) => [k, copy(raw[k])]));
    },
    set: async (items) => {
      await tick();
      for (const [k, v] of Object.entries(items)) raw[k] = copy(v);
    },
  };
}

const area = memoryArea();
type Sender = { origin?: string; frameId?: number; url?: string };
let onConnect: (p: unknown) => void;
let onMessage: (msg: unknown, sender: Sender, send: (r: unknown) => void) => boolean | undefined;

beforeAll(async () => {
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      onConnect: { addListener: (cb: typeof onConnect) => void (onConnect = cb) },
      onMessage: { addListener: (cb: typeof onMessage) => void (onMessage = cb) },
      getURL: (path: string) => `${EXT}/${path}`,
    },
    storage: { session: area },
    windows: {
      create: async () => ({ id: 1 }),
      update: async () => ({}),
      onRemoved: { addListener: () => {}, removeListener: () => {} },
    },
  };
  await import("../worker");
});

/** A wallet window attached for `origin`; it records what it is asked and answers on demand. */
function attachWindow(origin: string) {
  const requests: { id: string; method: string }[] = [];
  let toWorker: (m: unknown) => void = () => {};
  onConnect({
    name: WALLET_PORT,
    sender: { url: `${EXT}/approve.html?origin=${encodeURIComponent(origin)}` },
    postMessage: (m: unknown) => void requests.push(m as { id: string; method: string }),
    onMessage: { addListener: (cb: (m: unknown) => void) => void (toWorker = cb) },
    onDisconnect: { addListener: () => {} },
  });
  toWorker({ type: "hello", origin });
  return {
    requests,
    answer: (id: string, result: unknown) => toWorker({ type: "result", id, result }),
  };
}

/** One site request through the worker, resolved with what the page is told. */
function siteRequest(origin: string, method: string, id = `${method}-${origin}`) {
  return new Promise<{ ok: boolean; value?: unknown; error?: { code: number; info: string } }>((resolve) => {
    onMessage({ channel: CHANNEL, kind: "req", id, method, params: [] }, { origin, frameId: 0 }, (r) =>
      resolve(r as { ok: boolean; value?: unknown; error?: { code: number; info: string } }),
    );
  });
}

/** The popup's revoke message, sent from `url`. */
function revokeFrom(url: string | undefined, origin: string) {
  return new Promise<{ ok?: boolean; error?: string }>((resolve) => {
    onMessage({ type: REVOKE_GRANT, origin }, { url }, (r) => resolve(r as { ok?: boolean; error?: string }));
  });
}

/** Let the worker reach the window: wait until the window has `n` requests. */
async function untilAsked(win: { requests: unknown[] }, n: number) {
  for (let i = 0; i < 200 && win.requests.length < n; i += 1) await new Promise((r) => setTimeout(r, 0));
  expect(win.requests.length).toBe(n);
}

/** Connect `origin` the way a site does: `enable`, answered yes by its window. */
async function connect(origin: string) {
  const win = attachWindow(origin);
  const answer = siteRequest(origin, "enable");
  await untilAsked(win, 1);
  win.answer(win.requests[0]!.id, { ok: true, value: true });
  expect(await answer).toMatchObject({ ok: true });
  return win;
}

describe("worker: the popup's revoke message", () => {
  it("from popup.html, revokes that origin and answers ok", async () => {
    await connect("https://a.example");
    await connect("https://b.example");
    expect(await revokeFrom(`${EXT}/popup.html`, "https://a.example")).toEqual({ ok: true });
    expect(await listGrants(area)).toEqual(["https://b.example"]);
    await revokeFrom(`${EXT}/popup.html`, "https://b.example");
  });

  for (const url of [
    "https://a.example/popup.html",
    `${EXT}/approve.html?origin=x`,
    `${EXT}/popup.html.evil`,
    undefined,
  ]) {
    it(`from ${url ?? "a sender with no URL"}, is refused and revokes nothing`, async () => {
      await connect("https://keep.example");
      const answer = await revokeFrom(url, "https://keep.example");
      expect(answer.ok).toBe(false);
      expect(await listGrants(area)).toContain("https://keep.example");
      await revokeFrom(`${EXT}/popup.html`, "https://keep.example");
    });
  }

  it("lands together with a grant from an enable answered at the same moment", async () => {
    await connect("https://old.example");
    const win = attachWindow("https://new.example");
    const enable = siteRequest("https://new.example", "enable");
    await untilAsked(win, 1);
    // The user approves the new site and, in the same instant, disconnects the old one.
    win.answer(win.requests[0]!.id, { ok: true, value: true });
    const revoked = revokeFrom(`${EXT}/popup.html`, "https://old.example");
    expect(await enable).toMatchObject({ ok: true });
    expect(await revoked).toEqual({ ok: true });
    expect(await listGrants(area)).toEqual(["https://new.example"]);
    await revokeFrom(`${EXT}/popup.html`, "https://new.example");
  });
});

describe("worker: a revoke while the window is still asking", () => {
  it.each([
    ["getUtxos", "https://revoked-getutxos.example"],
    ["signTx", "https://revoked-signtx.example"],
    ["signData", "https://revoked-signdata.example"],
  ])("%s: the window's answer does not reach a site disconnected meanwhile", async (method, origin) => {
    const win = await connect(origin);
    const answer = siteRequest(origin, method);
    await untilAsked(win, 2);
    expect(await revokeFrom(`${EXT}/popup.html`, origin)).toEqual({ ok: true });
    // The user, not knowing, approves in the window anyway.
    win.answer(win.requests[1]!.id, { ok: true, value: "a84a00" });
    const got = await answer;
    expect(got).toMatchObject({ ok: false, error: { code: -3, info: enWallet.cip30_not_connected } });
    expect(got.value).toBeUndefined();
  });

  it("a site still connected gets the window's answer", async () => {
    const origin = "https://still.example";
    const win = await connect(origin);
    const answer = siteRequest(origin, "getUtxos");
    await untilAsked(win, 2);
    win.answer(win.requests[1]!.id, { ok: true, value: ["a84a00"] });
    expect(await answer).toMatchObject({ ok: true, value: ["a84a00"] });
    await revokeFrom(`${EXT}/popup.html`, origin);
  });
});
