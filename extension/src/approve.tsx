/**
 * The wallet window a website's request opens.
 *
 * This is the only page in the extension that both holds keys and answers a
 * website, so the whole security model of CIP-30 injection sits in this file
 * and in `rpc/protocol.ts`. Three properties it must keep:
 *
 * 1. **The origin on screen came from the browser.** It arrives in the URL this
 *    window was opened with, which the background wrote from `sender.origin`.
 *    A page cannot put a string here.
 * 2. **A password is never typed into a web page.** This window is
 *    `chrome-extension://`, which is why the unlock form can exist at all. The
 *    same form on `phoenixkey.me` would be indistinguishable from a phishing
 *    copy of it.
 * 3. **Nothing is signed that cannot be described.** `summariseTx` refuses
 *    rather than guesses, and this screen shows the refusal instead of falling
 *    back to hex. Hex on an approval dialog is not information; it is the
 *    appearance of information.
 *
 * It is a real window (`chrome.windows.create`), never the toolbar popup. The
 * popup is destroyed the moment it loses focus, and `LocalWalletPanel` locks on
 * `visibilitychange` — an approval flow there would lock the wallet at the exact
 * moment the user glanced at the site they were being asked about.
 */
import { StrictMode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider, useTranslation } from "react-i18next";
import { i18n } from "./i18n";
import {
  accountFromEntropy,
  allAddresses,
  externalAddressesHex,
  localPort,
  openVault,
  primaryAddress,
  type Account,
} from "../../src/lib/keystore";
import { derivationOf, vaultStore, type StoredWallet } from "../../src/lib/keystore/storage";
import { DEFAULT_LOCK_TIMEOUT_MS } from "../../src/lib/keystore/session";
import { summariseTx, UndescribableTxError, unconfirmedForeignActions, type TxSummary } from "../../src/lib/cardano/txSummary";
import { signForeignTx, txIdOf, walletViewFrom, type WalletView } from "../../src/lib/keystore/signForeign";
import { isDefiniteRejection, rejectionReasonForSite } from "../../src/lib/cardano/submitError";
import { planDataSign, signDataCip8, DATA_SIGN_CODE, type DataSignPlan } from "../../src/lib/keystore/signData";
import { encodeBalanceHex, encodeInputsAsUtxosHex } from "../../src/lib/cardano/utxoCbor";
import {
  COLLATERAL_CAP_LOVELACE,
  Cip30ArgumentError,
  decodeValueHex,
  pageOf,
  readPaginate,
  selectCollateral,
  selectForAmount,
} from "../../src/lib/cardano/utxoSelect";
import { submitTx } from "../../src/lib/cardano/provider";
import { mainnetSpendingBlocked } from "../../src/lib/cardano/mainnetGate";
import type { WalletPort } from "../../src/lib/cardano/walletPort";
import { TxSummaryView } from "./TxSummaryView";
import { DataSignView } from "./DataSignView";
import {
  displayOrigin,
  refused,
  declined,
  internal,
  proofFailed,
  invalid,
  paginateError,
  dataSignError,
  sendFailed,
  sendRefused,
  WALLET_PORT,
  type ApiError,
} from "./rpc/protocol";
import { DECISION_SETTLE_MS, RECONNECT_MIN_MS } from "./timing";
import { startAppearance } from "./appearance";
import "./popup.css";

startAppearance();

/** `id` is the worker's: unguessable, and only answerable on this window's port. */
type Incoming = { type: "request"; id: string; origin: string; method: string; params: unknown[] };
type Answer = { ok: true; value: unknown } | { ok: false; error: ApiError };

/** A CIP-30 optional argument the page left out — `undefined` arrives as `null` after the wire. */
const absent = (v: unknown) => v === undefined || v === null;

/**
 * Answer one read, for an unlocked account.
 *
 * Out here rather than inside the component so it can be tested without a
 * window, a port or a password. `wp` is the same `WalletPort` the signing path
 * resolves its inputs from: the UTxOs a dApp is shown are exactly the ones this
 * wallet can sign for, read from one source rather than two that could drift.
 */
export async function serveRead(
  acct: Account,
  wp: Pick<WalletPort, "getInputs" | "getReceiveAddressHex" | "getRewardAddressHex">,
  method: string,
  params: unknown[],
  t: (key: string) => string,
): Promise<Answer> {
  try {
    switch (method) {
      case "enable":
        // `enable` is answered by the connect screen, not from here. Two
        // code paths that can both say yes to the same question is one path
        // too many: whichever is reached first decides, and the one with a
        // button on it should be the only one there is.
        return { ok: false, error: refused(t("cip30_declined")) };
      case "getNetworkId":
        // Preview and preprod are both `0` to CIP-30. That is the standard's
        // limitation, not ours, and answering anything else would be a
        // number no dApp knows how to read.
        return { ok: true, value: acct.network === 1 ? 1 : 0 };
      case "getUtxos": {
        // `amount` asks for coins that cover it, and the answer to "I cannot"
        // is `null` — CIP-30's, and the only one a dApp reads correctly. The
        // full list in its place would read as "this covers it".
        let list = await wp.getInputs();
        if (!absent(params[0])) {
          const picked = selectForAmount(list, decodeValueHex(params[0]));
          if (!picked) return { ok: true, value: null };
          list = picked;
        }
        if (!absent(params[1])) {
          const paged = pageOf(list, readPaginate(params[1]));
          if ("maxSize" in paged) return { ok: false, error: paginateError(paged.maxSize) };
          list = paged.page;
        }
        return { ok: true, value: encodeInputsAsUtxosHex(list) };
      }
      case "getBalance":
        return { ok: true, value: encodeBalanceHex(await wp.getInputs()) };
      case "getUsedAddresses":
      case "getUnusedAddresses":
        // Both answer with the receiving chain. Telling the two apart needs
        // a chain query per address, which this wallet does not make here —
        // so it answers the same honest superset to both rather than
        // guessing. What it never answers with is the internal chain: see
        // `externalAddressesHex`.
        return { ok: true, value: externalAddressesHex(acct) };
      case "getChangeAddress": {
        const hex = await wp.getReceiveAddressHex();
        return hex ? { ok: true, value: hex } : { ok: false, error: internal("no address") };
      }
      case "getRewardAddresses":
        return { ok: true, value: [await wp.getRewardAddressHex()] };
      case "getExtensions":
        return { ok: true, value: [] };
      case "getCollateral": {
        // Pure-ADA coins only, capped at 5 ADA: collateral that is taken takes
        // the whole input, so a site must not be able to put tokens or a large
        // coin at stake by asking. What the site does with the answer still
        // passes the signing gate, which accepts collateral only from this
        // wallet and only when the review screen shows it as money at risk.
        const req = params[0] as { amount?: unknown } | null | undefined;
        // No amount: the largest pure-ADA set within the cap (see selectCollateral).
        let target: bigint | undefined;
        if (!absent(req) && !absent(req?.amount)) {
          const want = decodeValueHex(req!.amount);
          if (want.assets.size > 0) return { ok: false, error: invalid(t("cip30_collateral_ada_only")) };
          if (want.lovelace > COLLATERAL_CAP_LOVELACE) return { ok: false, error: invalid(t("cip30_collateral_over_cap")) };
          target = want.lovelace;
        }
        const picked = selectCollateral(await wp.getInputs(), target);
        return { ok: true, value: picked ? encodeInputsAsUtxosHex(picked) : null };
      }
      default:
        return { ok: false, error: refused(t("cip30_unsupported")) };
    }
  } catch (e) {
    if (e instanceof Cip30ArgumentError) return { ok: false, error: invalid(e.message) };
    return { ok: false, error: internal(e instanceof Error ? e.message : String(e)) };
  }
}
type Port = {
  postMessage(m: unknown): void;
  onMessage: { addListener(cb: (m: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
  disconnect(): void;
};
/** Post to the worker; false when the port is already gone. */
function postTo(port: Port, m: unknown): boolean {
  try {
    port.postMessage(m);
    return true;
  } catch {
    return false;
  }
}
const chromeRuntime = (
  globalThis as unknown as { chrome?: { runtime?: { connect(o: { name: string }): Port } } }
).chrome?.runtime;

/**
 * Whether `cur` is the decide screen for exactly `req` — a late summary may
 * land only there. The request object is compared, not only its id: a page
 * that numbers every call "1" would otherwise get the first transaction's
 * summary drawn above the second one's bytes, and Sign signs the bytes.
 */
export function decidingFor(cur: { at: string; req?: unknown }, req: unknown): boolean {
  return cur.at === "decide" && cur.req === req;
}

/**
 * The sentence an unlock that failed shows. An error that names a translation
 * key (`VaultError`, a missing wallet) is shown as that sentence. Anything
 * else came from a library and speaks its internals in English, so the person
 * gets one translated sentence and a reference, and the raw error goes to the
 * window's console under that same reference, where it can be looked up.
 */
export function unlockErrorText(e: unknown, t: (key: string, o?: Record<string, unknown>) => string): string {
  const key = (e as { key?: unknown } | null)?.key;
  if (typeof key === "string" && key) return t(key, { defaultValue: key });
  const ref = `UNLOCK-${e instanceof Error ? e.name : typeof e}`;
  console.error(`[approve] unlock failed (${ref})`, e);
  return t("cip30_unlock_failed", { ref });
}

/** What the window is doing right now. */
type Phase =
  | { at: "unlock" }
  | { at: "idle" }
  /**
   * A site asked to connect and is waiting on a yes or a no.
   *
   * Separate from unlocking on purpose. Unlocking is between a person and their
   * own wallet; granting a website access is between them and that website. When
   * the two are the same act, the only human gesture in the whole flow is typing
   * a wallet password into a window a *web page* caused to appear — which
   * teaches exactly the habit every phishing kit needs, and hands over the
   * address list of anyone curious enough to look at who was asking.
   */
  | { at: "connect"; req: Incoming }
  | {
      at: "decide";
      req: Incoming;
      summary?: TxSummary;
      /**
       * The wallet exactly as `summary` was computed from — its addresses and
       * the UTxOs it held. Set together with `summary`, and the only view
       * `sign()` signs from: a second read at signing could attribute an input
       * the summary never counted and sign for it.
       */
      view?: WalletView;
      /**
       * The foreign entries the person ticked, one by one: withdrawals from
       * accounts that are not this wallet's by reward account (hex), created
       * tokens by `mintConfirmKey(unit)`. Lives on this request's phase, so a
       * new request starts with none confirmed.
       */
      confirmed?: ReadonlySet<string>;
      undescribable?: string;
      /**
       * Reading this wallet's coins failed (network, indexer). Not a verdict
       * on the transaction — the screen says so and offers a retry, which
       * clears this and lets the read run again.
       */
      readFailed?: string;
      /** The reason the read failed, as thrown — Retry cannot fix every one of them. */
      readFailedWhy?: string;
      /** `signData` only: which key, which address, which bytes — decided before the screen opens. */
      dataSign?: DataSignPlan;
    };

export function Approve() {
  const { t } = useTranslation("wallet");
  const store = useMemo(() => vaultStore(), []);

  /**
   * The origin, read from this window's own URL.
   *
   * Written by the background from `sender.origin`. Rendered as a host and
   * never truncated: `pay.bank.example…` and `pay.bank.example.evil.tld` differ
   * only past the point a truncation would cut, which is exactly where someone
   * building a look-alike puts the difference.
   */
  const origin = useMemo(() => {
    const raw = new URLSearchParams(window.location.search).get("origin") ?? "";
    return raw;
  }, []);
  const host = useMemo(() => displayOrigin(origin), [origin]);

  const [wallets, setWallets] = useState<StoredWallet[]>([]);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  /** `busy` for the idle timer, which closes over the render it was armed in. */
  const busyRef = useRef(false);
  busyRef.current = busy;
  /**
   * A submit that went out and got no answer: the id to look up, or "" when
   * the bytes gave none. Kept on every screen until the next send, because the
   * request most likely to follow is the same site building the payment again.
   */
  const [sendUnknown, setSendUnknown] = useState<string | null>(null);
  /**
   * Ids of every send in this window that ended "result unknown". The same
   * bytes sent again come back 4xx `BadInputsUTxO` when the first send landed,
   * so a 4xx for one of these ids is not a rejection.
   */
  const unknownIds = useRef<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [port, setPort] = useState<Port | null>(null);
  /** `port` as of the latest render, for the idle timer's closure. */
  const portRef = useRef<Port | null>(null);
  portRef.current = port;
  /**
   * A request was on screen when the idle deadline locked this window, so it
   * was cancelled and the site was told. Kept until the next request arrives,
   * because the screen that follows the lock (locked, then unlocked again)
   * otherwise reads as if nothing had been asked: the person comes back to
   * "Connected" with no word of why their request is gone.
   */
  const [lockCancelled, setLockCancelled] = useState<string | null>(null);
  /**
   * True when the worker says the site was disconnected between the window's
   * answer and the worker's own grant re-check, so that answer reached nobody.
   * A window that showed "sent" would otherwise keep reading as if it had.
   */
  const [answerDropped, setAnswerDropped] = useState(false);
  /** The worker's end of the port went away; it is reopened, see the connect effect. */
  const [portLost, setPortLost] = useState(false);
  /** Bumped to open a new port for the same unlocked account. */
  const [connection, setConnection] = useState(0);
  const lastConnectRef = useRef(0);
  /**
   * True once a site's `signTx`/`submitTx` was refused because mainnet
   * spending is off (`mainnetGate.ts`). The site got its error at once; this
   * is the sentence that tells the person why nothing appeared to approve.
   */
  const [mainnetRefused, setMainnetRefused] = useState(false);
  const [phase, setPhase] = useState<Phase>({ at: "unlock" });
  /** `phase` as of the latest render, for answers that land after an await. */
  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;
  /**
   * Whether a request is already on screen. A ref rather than `phase`, because
   * the port listener is installed once and would otherwise close over whatever
   * `phase` was at the moment it was installed — which is exactly the stale
   * value an attacker needs.
   */
  const decidingRef = useRef(false);
  /**
   * Whether the approve button on screen has been there long enough to be meant.
   *
   * A site can ask for a signature the instant its connection is allowed, and
   * the new screen puts its button where the last one was: the second click of a
   * double click would sign something nobody read. Browsers hold their own
   * permission buttons back for the same reason. The clock starts again when the
   * screen changes, which includes the moment its description arrives.
   */
  const offered =
    phase.at === "connect"
      ? phase.req
      : phase.at === "decide" && (phase.summary ?? phase.dataSign)
        ? (phase.summary ?? phase.dataSign)
        : null;
  const offeredAtRef = useRef(0);
  const [settledFor, setSettledFor] = useState<unknown>(null);
  useLayoutEffect(() => {
    offeredAtRef.current = performance.now();
    const timer = setTimeout(() => setSettledFor(offered), DECISION_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [offered]);
  /** Drawn as held back while it is, so a click that does nothing has a reason.
   *  Not `disabled`: that would take the keyboard focus off the button. */
  const holding = settledFor !== offered;
  const settled = () => performance.now() - offeredAtRef.current >= DECISION_SETTLE_MS;
  /**
   * The account the port listener answers with, read at the moment a request
   * arrives. The listener lives as long as its port; reading `account` from its
   * closure would answer with whichever account was unlocked when the port
   * opened — a wiped one after an idle lock, or another wallet after re-unlock.
   */
  const accountRef = useRef<Account | null>(null);
  /**
   * Set when the idle deadline passed while a send was out. The keys are
   * already wiped by then; what is left is the port and the request on
   * screen, which the node's answer still needs to reach the site. The rest
   * of the lock happens when that answer lands (the effect on `busy` below).
   * While set, the account is gone as far as any new request is concerned.
   */
  const heldLockRef = useRef(false);
  accountRef.current = heldLockRef.current ? null : account;

  useEffect(() => {
    void store.list().then((ws) => {
      setWallets(ws);
      setPickedId((cur) => cur ?? ws[0]?.id ?? null);
    });
  }, [store]);

  /** Answer one read, using the unlocked account. Signing goes through the decide screen below. */
  const serve = useCallback(
    (acct: Account, req: Incoming): Promise<Answer> =>
      serveRead(acct, localPort(acct), req.method, req.params, t),
    [t],
  );
  const serveRef = useRef(serve);
  serveRef.current = serve;
  const tRef = useRef(t);
  tRef.current = t;

  /**
   * Lock this window back up after five idle minutes.
   *
   * A window this small is easy to leave behind a browser, and until it closes
   * it holds an unlocked account — with a site already granted, a signature is
   * then one click away from anyone at the keyboard. Locking on
   * `visibilitychange` is wrong here for the reason the popup does it: this
   * window is *meant* to sit behind the page it belongs to. Idle time is the
   * measure that fits, and it is the same five minutes the web panel uses.
   */
  useEffect(() => {
    if (!account) return;
    let timer: ReturnType<typeof setTimeout>;
    const relock = () => {
      if (heldLockRef.current) return;
      // The keys go at the deadline, send or no send. `broadcast` read the
      // network before it started and needs nothing else from the account, so
      // holding the whole unlocked account until the node answers kept every
      // private key in memory for no reason the send had.
      accountRef.current = null;
      account.wipe();
      // A request on screen and NOT being answered right now is cancelled by
      // the lock. The site is told at once, with the lock's own sentence —
      // otherwise it waits on a request whose screen is gone; and the person
      // is told after unlocking, because a screen that goes back to
      // "Connected" with no word of the cancellation reads as if nothing had
      // been asked. A send that is out is NOT cancelled: the port stays for it
      // below, and its answer still reaches the site.
      const onScreen = phaseRef.current;
      if (
        !busyRef.current &&
        decidingRef.current &&
        (onScreen.at === "decide" || onScreen.at === "connect")
      ) {
        if (portRef.current) {
          postTo(portRef.current, {
            type: "result",
            id: onScreen.req.id,
            result: { ok: false, error: refused(tRef.current("cip30_window_locked")) },
          });
        }
        setLockCancelled(onScreen.req.origin);
        decidingRef.current = false;
      }
      // But the port stays while a send is out. Closing it makes the worker
      // tell the site "refused" for bytes that may already be at the node —
      // the answer that gets the same payment built and sent twice. The screen
      // and the port are torn down once the answer is posted.
      if (busyRef.current) {
        heldLockRef.current = true;
        return;
      }
      setAccount(null);
      decidingRef.current = false;
      setPhase({ at: "unlock" });
    };
    const restart = () => {
      clearTimeout(timer);
      timer = setTimeout(relock, DEFAULT_LOCK_TIMEOUT_MS);
    };
    restart();
    for (const ev of ["mousedown", "keydown"]) window.addEventListener(ev, restart);
    return () => {
      clearTimeout(timer);
      for (const ev of ["mousedown", "keydown"]) window.removeEventListener(ev, restart);
    };
  }, [account]);

  // Finish a lock the idle deadline started during a send, once the send has
  // settled. `broadcast` posts its answer before it clears `busy`, so the port
  // closes only after the site has been told.
  useEffect(() => {
    if (busy || !heldLockRef.current) return;
    heldLockRef.current = false;
    accountRef.current = null;
    setAccount(null);
    decidingRef.current = false;
    setPhase({ at: "unlock" });
  }, [busy]);

  // Closing the window mid-send has the same effect as the idle lock above; the
  // browser's own "leave this page?" is the one prompt that can stop it.
  useEffect(() => {
    if (!busy) return;
    const hold = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [busy]);

  // A mainnet refusal belongs to the account that received it. Locking, or
  // unlocking another wallet, must not carry its sentence onto this one.
  useEffect(() => setMainnetRefused(false), [account]);

  // A port the worker dropped is reopened once nothing is being sent: the
  // answer of a send still out is settled first, on the screen that shows it.
  useEffect(() => {
    if (!portLost || busy) return;
    const wait = Math.max(0, lastConnectRef.current + RECONNECT_MIN_MS - Date.now());
    const timer = setTimeout(() => {
      setPortLost(false);
      setConnection((n) => n + 1);
    }, wait);
    return () => clearTimeout(timer);
  }, [portLost, busy]);

  // Connect to the background once unlocked, and answer what it forwards. One
  // port per unlocked account: locking, or unlocking another wallet, closes it,
  // and the background answers whatever this window still owed as refused.
  //
  // The browser stops an idle worker after about 30 seconds and the port goes
  // with it. Left there, this window would keep an unlocked wallet nobody can
  // reach, and the site's next request would open a second window asking for
  // the password again. So the drop is heard, and the window connects anew.
  useEffect(() => {
    if (!account || !chromeRuntime) return;
    lastConnectRef.current = Date.now();
    const p = chromeRuntime.connect({ name: WALLET_PORT });
    // Fires only when the other end goes; `disconnect()` below does not.
    p.onDisconnect.addListener(() => {
      // A request on screen lost the worker that was waiting for it, so its
      // answer would reach no one: say so instead of letting it be approved.
      if (decidingRef.current && !busyRef.current) {
        decidingRef.current = false;
        setPhase({ at: "idle" });
        setAnswerDropped(true);
      }
      setPortLost(true);
    });
    p.onMessage.addListener((raw) => {
      const m = raw as { type?: string; id?: unknown };
      // The worker re-checks the grant after this window answers. A site
      // disconnected meanwhile gets nothing; say so here rather than let the
      // screen go on reading as if the answer had been delivered.
      if (m?.type === "answer-dropped") {
        setAnswerDropped(true);
        return;
      }
      const req = raw as Incoming;
      if (req?.type !== "request") return;
      setAnswerDropped(false);
      const acct = accountRef.current;
      if (acct !== account) {
        p.postMessage({ type: "result", id: req.id, result: { ok: false, error: refused(tRef.current("cip30_window_locked")) } });
        return;
      }
      // A request naming a different origin than this window was opened for is
      // not something to reconcile — this window can only honestly describe one
      // site, so it answers for one site.
      if (req.origin !== origin) {
        p.postMessage({ type: "result", id: req.id, result: { ok: false, error: refused(tRef.current("cip30_origin_mismatch")) } });
        return;
      }
      // Mainnet spending is off — the same gate Send, Staking and Governance
      // consult (`mainnetGate.ts`). Nothing in the extension calls
      // `setMainnetSpending`, so in this build the gate is always shut on
      // mainnet; opening it would be its own change. `signTx` and `submitTx`
      // are what move value, so they are answered here, before the wallet is
      // read, before a screen opens, and before any key or the network is
      // touched. `signData` is not gated, by choice: it signs a message, not a
      // transaction, and moves nothing on chain (the spec, §5.8, says why and
      // what that leaves open). Reads stay as they are.
      // signTx answers UserDeclined (2): no CIP-30 code says "refused by the
      // wallet's policy", ProofGeneration (1) would read as a fault, and the
      // `info` sentence carries the real reason for a site that shows it.
      if ((req.method === "signTx" || req.method === "submitTx") && mainnetSpendingBlocked(acct.network)) {
        const why = tRef.current("mainnet_spending_blocked");
        p.postMessage({
          type: "result",
          id: req.id,
          result: { ok: false, error: req.method === "submitTx" ? sendRefused(why) : declined(why) },
        });
        setMainnetRefused(true);
        return;
      }
      // A signing request that got past the gate replaces the old sentence.
      // Reads do not: a site polls getBalance, and clearing on every request
      // would wipe the sentence before the person could read it.
      if (req.method === "signTx" || req.method === "submitTx" || req.method === "signData") {
        setMainnetRefused(false);
      }
      if (req.method === "signData") {
        // Which key would sign is settled here, from the address alone, before
        // anything reaches the screen. An address this account cannot speak
        // for is answered at once — there is nothing for a person to approve,
        // and a screen whose only working button is Reject is a request that
        // hangs until someone works that out.
        const planned = planDataSign(acct, req.params[0], req.params[1]);
        if (!planned.ok) {
          const why = tRef.current(planned.refusal.reason);
          p.postMessage({
            type: "result",
            id: req.id,
            result: {
              ok: false,
              error: planned.refusal.code === -1 ? invalid(why) : dataSignError(planned.refusal.code, why),
            },
          });
          return;
        }
        if (decidingRef.current) {
          p.postMessage({
            type: "result",
            id: req.id,
            result: { ok: false, error: refused(tRef.current("cip30_one_at_a_time")) },
          });
          return;
        }
        decidingRef.current = true;
        setLockCancelled(null);
        setPhase({ at: "decide", req, dataSign: planned.plan });
        return;
      }
      if (req.method === "signTx" || req.method === "submitTx") {
        // One screen describes one transaction. A second request arriving while
        // the first is on screen used to overwrite it, and the summary a person
        // had just finished reading was replaced under their cursor — a page
        // that sends a harmless transaction, waits for the screen to settle,
        // then sends the real one gets a signature for something nobody read.
        // Refusing the second one costs a dApp a retry and costs an attacker
        // the whole approach.
        if (decidingRef.current) {
          p.postMessage({
            type: "result",
            id: req.id,
            result: { ok: false, error: refused(tRef.current("cip30_one_at_a_time")) },
          });
          return;
        }
        decidingRef.current = true;
        setLockCancelled(null);
        setPhase({ at: "decide", req });
        return;
      }
      if (req.method === "enable") {
        // The grant is created by the background only once this window answers
        // `ok`, so holding the answer here is what makes the button mean
        // something. Same one-at-a-time rule as signing.
        if (decidingRef.current) {
          p.postMessage({
            type: "result",
            id: req.id,
            result: { ok: false, error: refused(tRef.current("cip30_one_at_a_time")) },
          });
          return;
        }
        decidingRef.current = true;
        setLockCancelled(null);
        setPhase({ at: "connect", req });
        return;
      }
      void serveRef.current(acct, req).then((result) => postTo(p, { type: "result", id: req.id, result }));
    });
    p.postMessage({ type: "hello", origin });
    setPort(p);
    setPhase({ at: "idle" });
    return () => {
      p.disconnect();
      setPort((cur) => (cur === p ? null : cur));
    };
    // `serve` and `t` are read through refs: a language switch must not close
    // the port, because closing it refuses whatever is on screen.
  }, [account, origin, connection]);

  // Describe a signing request as soon as it arrives, or say it cannot be.
  useEffect(() => {
    if (phase.at !== "decide" || phase.summary || phase.undescribable || phase.readFailed) return;
    const { req } = phase;
    // `submitTx` is described exactly like `signTx`: the bytes are a whole,
    // already-signed transaction, and what the person approves is putting it
    // on the network — so they are shown what it does first.
    if ((req.method !== "signTx" && req.method !== "submitTx") || !account) return;
    const cbor = req.params[0];
    if (typeof cbor !== "string") {
      setPhase({ ...phase, undescribable: t("cip30_not_a_tx") });
      return;
    }
    // Two guards. `cancelled` drops a read this effect started and then
    // re-ran (a language switch re-runs it while the first read is still out),
    // and a read for a request React has already moved away from. The request
    // check (`decidingFor`) does not lean on React's scheduling: whatever order
    // the updater is evaluated in, it only ever writes onto the screen for the
    // very request it read.
    let cancelled = false;
    const stillOnScreen = (cur: Phase): cur is Extract<Phase, { at: "decide" }> => decidingFor(cur, req);
    void (async () => {
      // Two failures, two screens. A failed read of this wallet's coins says
      // nothing about the transaction — telling the person it "cannot be read"
      // sends them back to the site for a transaction that was fine.
      let view: WalletView;
      try {
        const wp = localPort(account);
        // The reference-script UTxOs this wallet owns but never spends: read
        // alongside the spendable ones so the summary can refuse a website that
        // spends one, instead of letting it pass as a stranger's input while
        // this wallet's key signs it away.
        const refScriptInputs = wp.getRefScriptInputs ? await wp.getRefScriptInputs() : [];
        view = walletViewFrom(await wp.getInputs(), await wp.getOwnedAddressesHex(), refScriptInputs);
      } catch (e) {
        const why = t("cip30_wallet_read_failed");
        const detail = e instanceof Error ? e.message : String(e);
        if (!cancelled) setPhase((cur) => (stillOnScreen(cur) ? { ...cur, readFailed: why, readFailedWhy: detail } : cur));
        return;
      }
      try {
        const summary = summariseTx(cbor, view.ownAddressesHex, view.held, account.network === 1 ? 1 : 0, view.heldWithScript);
        if (!cancelled) setPhase((cur) => (stillOnScreen(cur) ? { ...cur, summary, view } : cur));
      } catch (e) {
        const why =
          e instanceof UndescribableTxError ? (e.key ? t(e.key) : e.message) : t("cip30_cannot_read_tx");
        if (!cancelled) setPhase((cur) => (stillOnScreen(cur) ? { ...cur, undescribable: why } : cur));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [phase, account, t]);

  const unlock = async () => {
    if (!pickedId) return;
    setBusy(true);
    setErr(null);
    // Held outside the try so `finally` wipes it on every exit — including an
    // account that fails to build after the vault has opened.
    let entropy: Uint8Array | undefined;
    try {
      const w = await store.get(pickedId);
      if (!w) throw Object.assign(new Error("local_wallet_missing"), { key: "local_wallet_missing" });
      entropy = await openVault(w.vault, pw);
      // The account the person last used, as the wallet's own panel does —
      // not account 0 for every dApp, which shows a site the wrong addresses
      // and an empty balance while the funds sit in account 1.
      const acct = await accountFromEntropy(
        entropy,
        w.accountIndex ?? 0,
        w.network as 0 | 1 | 2,
        undefined,
        derivationOf(w),
      );
      setAccount(acct);
      setPw("");
    } catch (e) {
      setErr(unlockErrorText(e, t));
    } finally {
      entropy?.fill(0);
      setBusy(false);
    }
  };

  /**
   * Answer the request on screen — or, for an answer that arrives after an
   * await, only the request it was started for.
   *
   * `phase` here is the value this render closed over. A broadcast that takes
   * ten seconds answers from a closure ten seconds old: if the screen has since
   * moved to another request, posting `phase.req.id` and going idle would wipe
   * that request off the screen while its site still waits. `phaseRef` is read
   * instead, and the answer is dropped unless it is still the same request.
   */
  const answer = (result: Answer, forReq?: unknown) => {
    const cur = phaseRef.current;
    if ((cur.at !== "decide" && cur.at !== "connect") || !port) return;
    if (forReq !== undefined && cur.req !== forReq) return;
    if (!postTo(port, { type: "result", id: cur.req.id, result })) setAnswerDropped(true);
    decidingRef.current = false;
    setPhase({ at: "idle" });
  };

  /**
   * Sign, but only what was actually described on this screen.
   *
   * The CBOR is re-read from the request rather than from anything the summary
   * produced, and the summary is required to exist — the button is disabled
   * without one. That ordering is the guarantee: a transaction that could not
   * be described cannot reach here, so there is no path where a signature is
   * produced over bytes the user was not shown a description of.
   *
   * The wallet is not read again. Keys are chosen from `phase.view`, the same
   * UTxOs and addresses the summary was computed from, so an input that
   * appeared since — fresh change, an indexer catching up — is not this
   * wallet's as far as this signature goes, and gets no witness.
   */
  const sign = async () => {
    if (phase.at !== "decide" || !account || !phase.summary || !phase.view) return;
    const cbor = phase.req.params[0];
    const partial = phase.req.params[1] === true;
    if (typeof cbor !== "string") {
      answer({ ok: false, error: invalid(t("cip30_not_a_tx")) });
      return;
    }
    setBusy(true);
    try {
      // The confirmations ticked on this screen go to the signer, which
      // refuses a foreign withdrawal that is not among them — the button lock
      // below is the first door, this is the one that holds the key.
      const witnessSetHex = signForeignTx(cbor, account, phase.view, partial, phase.confirmed ?? new Set());
      answer({ ok: true, value: witnessSetHex });
    } catch (e) {
      const key = (e as { key?: string })?.key;
      answer({
        ok: false,
        error: proofFailed(key ? t(key, { defaultValue: key }) : e instanceof Error ? e.message : String(e)),
      });
    } finally {
      setBusy(false);
    }
  };

  /**
   * Sign the message shown on screen, with the key shown on screen.
   *
   * The plan was made from the request when it arrived and is what the screen
   * rendered; it is signed as is, never re-derived from the request, so what is
   * signed cannot drift from what was read.
   */
  const signMessage = () => {
    if (phase.at !== "decide" || !account || !phase.dataSign) return;
    setBusy(true);
    try {
      answer({ ok: true, value: signDataCip8(account, phase.dataSign) });
    } catch (e) {
      answer({
        ok: false,
        error: dataSignError(DATA_SIGN_CODE.ProofGeneration, e instanceof Error ? e.message : String(e)),
      });
    } finally {
      setBusy(false);
    }
  };

  /**
   * Put an already-signed transaction on the network, after the person has
   * read its description.
   *
   * No key is touched here: `submitTx` hands over bytes that were signed
   * elsewhere, usually by this same window a moment earlier. It goes out
   * through the same provider the wallet's own Send tab uses, and the answer is
   * the hash the node reported — or `TxSendError.Failure` with the ledger rule
   * names on a 400 whose body has them, which is the one thing a
   * developer can act on, and a fixed reason on any other 4xx, or a 400 whose
   * body names no ledger rule (`rejectionReasonForSite`).
   *
   * Only the network is read from the account, before the await. The idle
   * lock may wipe the keys while this is out; nothing after the await needs
   * them.
   */
  const broadcast = async () => {
    if (phase.at !== "decide" || !account || !phase.summary) return;
    const cbor = phase.req.params[0];
    if (typeof cbor !== "string") {
      answer({ ok: false, error: invalid(t("cip30_not_a_tx")) });
      return;
    }
    const req = phase.req;
    let id = "";
    try {
      id = txIdOf(cbor);
    } catch {
      // Bytes with no readable body: a notice still stands without an id.
    }
    // The same bytes again after an unknown result: a 4xx most likely means
    // the first send landed, so it must not read as "nothing went out".
    const resend = id !== "" && unknownIds.current.has(id);
    setBusy(true);
    try {
      const hash = await submitTx(account.network, cbor);
      unknownIds.current.delete(id);
      // A send that went through was made with the notice on screen.
      setSendUnknown(null);
      answer({ ok: true, value: hash }, req);
    } catch (e) {
      if (isDefiniteRejection(e) && !resend) {
        // A 4xx the body proves definite is answered as: this transaction
        // did not get in. The proof is in the body (`isDefiniteRejection`):
        // a 400 counts only when it names a ledger rule or is the one
        // measured socket error, and 401/402/403/429 are the provider
        // refusing the person's account before forwarding anything. What the
        // site hears depends on the body (`rejectionReasonForSite`): a 400
        // forwards the ledger rule names in it and nothing else of the
        // body, the one thing the site's developer can act on; anything else
        // gets a fixed reason, because a 401/402/403/429 body is about the
        // person's provider account, and the endpoint label names the
        // provider.
        answer({ ok: false, error: sendFailed(rejectionReasonForSite(e)) }, req);
      } else {
        // No answer, a 5xx, a dropped connection, a 400 whose body names no
        // ledger rule — the bytes may be on chain — or a 4xx for bytes whose
        // earlier send ended that way: "Failed" here is what gets the same
        // payment sent twice, so the site and the screen both get the id to
        // look up instead (`submitError.ts`).
        if (id !== "") unknownIds.current.add(id);
        answer({ ok: false, error: sendFailed(t("cip30_submit_unknown_site", { hash: id || "?" })) }, req);
        setSendUnknown(id);
      }
    } finally {
      setBusy(false);
    }
  };

  // ── render ────────────────────────────────────────────────────────────────

  const UnknownSend = () =>
    sendUnknown === null ? null : (
      <div className="approve-refuse" role="alert">
        <p>{t("cip30_submit_unknown", { hash: sendUnknown || "?" })}</p>
      </div>
    );

  // Drawn on whichever screen is open when the refusal lands — the decide
  // screen too, so a signTx refused while a signData waits is explained at
  // the moment it happened, not after the person has dealt with the other one.
  const MainnetRefused = () =>
    mainnetRefused ? (
      <p className="approve-error" role="alert" data-testid="mainnet-blocked">
        {t("cip30_mainnet_tx_refused")}
      </p>
    ) : null;

  const OriginLine = () => (
    <div className="approve-origin">
      <span className="approve-origin-label">{t("cip30_request_from")}</span>
      <strong className="mono">{host}</strong>
    </div>
  );

  if (!origin) {
    return (
      <div className="approve">
        <p className="approve-error" role="alert">
          {t("cip30_no_origin")}
        </p>
      </div>
    );
  }

  if (!account) {
    return (
      <div className="approve">
        <OriginLine />
        <p>{t("cip30_unlock_intro")}</p>
        {wallets.length === 0 && <p className="approve-error">{t("cip30_no_wallet")}</p>}
        {wallets.length > 1 && (
          <select value={pickedId ?? ""} onChange={(e) => setPickedId(e.target.value)}>
            {wallets.map((w) => (
              <option key={w.id} value={w.id}>
                {w.label}
              </option>
            ))}
          </select>
        )}
        <input
          type="password"
          autoFocus
          placeholder={t("local_password")}
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void unlock();
          }}
        />
        {err && <p className="approve-error">{err}</p>}
        {lockCancelled && (
          <p className="approve-error" role="alert">
            {t("cip30_lock_cancelled", { origin: displayOrigin(lockCancelled) })}
          </p>
        )}
        <button disabled={busy || !pw || !pickedId} onClick={() => void unlock()}>
          {busy ? t("local_unlocking") : t("local_unlock_cta")}
        </button>
        <p className="approve-note">{t("cip30_window_note")}</p>
      </div>
    );
  }

  if (phase.at === "connect") {
    return (
      <div className="approve">
        <OriginLine />
        <p className="mono approve-account">{primaryAddress(account)}</p>
        <div className="approve-summary">
          <p className="approve-heading">{t("cip30_connect_asks")}</p>
          <ul>
            <li>{t("cip30_connect_reads")}</li>
            <li>{t("cip30_connect_no_spend")}</li>
          </ul>
        </div>
        <div className="approve-actions">
          <button onClick={() => answer({ ok: false, error: refused(t("cip30_declined")) })}>
            {t("cip30_reject")}
          </button>
          <button
            disabled={busy}
            aria-disabled={holding}
            onClick={() => {
              if (settled()) answer({ ok: true, value: true });
            }}
            className="approve-primary"
          >
            {t("cip30_connect_allow")}
          </button>
        </div>
      </div>
    );
  }

  if (phase.at === "decide") {
    const { summary, undescribable, readFailed, readFailedWhy, req, dataSign } = phase;
    const describesTx = req.method === "signTx" || req.method === "submitTx";
    const confirmed = phase.confirmed ?? new Set<string>();
    // Signing gives this wallet's authority to every withdrawal and every
    // created token in the body, so `signTx` stays locked until each
    // withdrawal that is not this wallet's, and each created unit, has been
    // ticked. `submitTx` adds no signature — the authority was given
    // when it was signed — and shows the same list without the lock.
    const signLocked = req.method === "signTx" && !!summary && unconfirmedForeignActions(summary, confirmed).length > 0;
    const setConfirmed = (key: string, checked: boolean) =>
      setPhase((cur) => {
        if (cur.at !== "decide" || cur.req !== req) return cur;
        const next = new Set(cur.confirmed ?? []);
        if (checked) next.add(key);
        else next.delete(key);
        return { ...cur, confirmed: next };
      });
    return (
      <div className="approve">
        <OriginLine />
        <p className="mono approve-account">{primaryAddress(account)}</p>
        <UnknownSend />
        <MainnetRefused />

        {answerDropped && (
          <p className="approve-error" role="alert" data-testid="answer-dropped">
            {t("cip30_answer_dropped")}
          </p>
        )}

        {req.method === "submitTx" && <p className="approve-note">{t("cip30_submit_intro")}</p>}

        {undescribable && (
          <div className="approve-refuse">
            <p>⛔ {t("cip30_undescribable")}</p>
            <p className="approve-note">{undescribable}</p>
          </div>
        )}

        {readFailed && (
          <div className="approve-refuse" role="alert">
            <p className="approve-note">{readFailed}</p>
            {readFailedWhy && <p className="approve-note mono">{readFailedWhy}</p>}
            <button onClick={() => setPhase((cur) => (cur.at === "decide" && cur.req === req ? { ...cur, readFailed: undefined, readFailedWhy: undefined } : cur))}>
              {t("retry")}
            </button>
          </div>
        )}

        {describesTx && !summary && !undescribable && !readFailed && (
          <p className="approve-note" role="status">
            {t("cip30_reading_tx")}
          </p>
        )}

        {summary && (
          <TxSummaryView
            summary={summary}
            network={account.network}
            confirmed={confirmed}
            onConfirm={req.method === "signTx" ? setConfirmed : undefined}
            locks={req.method === "signTx"}
          />
        )}
        {dataSign && <DataSignView plan={dataSign} />}

        <div className="approve-actions">
          {/* Locked while a send is out: "rejected" for bytes already on their
              way to the node tells the site to build and ask again, and the
              person pays twice. */}
          <button
            disabled={busy}
            onClick={() =>
              answer({
                ok: false,
                // `submitTx` speaks `TxSendError`, where `2` means Failure.
                error:
                  req.method === "submitTx"
                    ? sendRefused(t("cip30_declined"))
                    : req.method === "signData"
                      ? dataSignError(DATA_SIGN_CODE.UserDeclined, t("cip30_declined"))
                      : declined(t("cip30_declined")),
              })
            }
          >
            {t("cip30_reject")}
          </button>
          <button
            disabled={busy || signLocked || (req.method === "signData" ? !dataSign : !summary || !!undescribable)}
            aria-disabled={holding}
            onClick={() => {
              if (!settled()) return;
              if (req.method === "signData") signMessage();
              else void (req.method === "submitTx" ? broadcast() : sign());
            }}
            className="approve-primary"
          >
            {req.method === "submitTx"
              ? busy
                ? t("cip30_submitting")
                : t("cip30_submit_cta")
              : req.method === "signData"
                ? t("cip30_sign_data_cta")
                : t("cip30_approve")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="approve">
      <OriginLine />
      <p className="mono approve-account">{primaryAddress(account)}</p>
      <UnknownSend />
      <MainnetRefused />
      <p>{t("cip30_connected")}</p>
      {answerDropped && (
        <p className="approve-error" role="alert" data-testid="answer-dropped">
          {t("cip30_answer_dropped")}
        </p>
      )}
      {lockCancelled && (
        <p className="approve-error" role="alert">
          {t("cip30_lock_cancelled", { origin: displayOrigin(lockCancelled) })}
        </p>
      )}
      <p className="approve-note">{t("cip30_close_to_disconnect")}</p>
      <p className="approve-note mono">{t("cip30_address_count", { n: allAddresses(account).length })}</p>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <Approve />
    </I18nextProvider>
  </StrictMode>,
);
