/**
 * What a host gives the wallet when the visitor is signed in with a Phoenix DID.
 *
 * Passed as the `phoenixAccount` prop of `WalletHub` (or `LocalWalletPanel`).
 * Leave it out and nothing about it is drawn. What the host must guarantee
 * behind each call is in `Specs/phoenix-account.md`; the wallet cannot check
 * those promises, only what comes back.
 *
 * To tell the owner why a call failed, reject with `{ ownerMessage }`, already in
 * their language. Any other rejection shows the wallet's own sentence.
 *
 * A different `did` ends any request still open on the phone. So does opening
 * the wallet with its password.
 */

/** How long a request and its key are good for: three minutes to approve, three to come back. */
const REQUEST_LIFE_MS = 6 * 60_000;

/**
 * True once the page is on screen, false when the request made at `asked` is
 * too old to use.
 *
 * Approving on the same phone hides this page. Opening the wallet behind a
 * hidden page would leave it unlocked with nobody looking, so the key waits,
 * and only for a while. The clock decides, counted from the asking: a phone
 * freezes a hidden page, timers and all, and the key itself may reach the page
 * only when it thaws, hours later.
 */
export function pageOnScreen(signal: AbortSignal, asked: number): Promise<boolean> {
  const left = () => asked + REQUEST_LIFE_MS - Date.now();
  if (signal.aborted || left() < 0) return Promise.resolve(false);
  if (document.visibilityState !== "hidden") return Promise.resolve(true);
  return new Promise((resolve) => {
    const settle = (back: boolean) => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onChange);
      signal.removeEventListener("abort", onAbort);
      resolve(back);
    };
    const onChange = () => {
      if (document.visibilityState !== "hidden") settle(left() >= 0);
    };
    const onAbort = () => settle(false);
    const timer = setTimeout(() => settle(false), left());
    document.addEventListener("visibilitychange", onChange);
    signal.addEventListener("abort", onAbort);
  });
}

export type PhoneRequest = {
  /**
   * What the wallet draws as a QR code. Not a web address: a phone's own camera
   * would open one in a browser, and the page there could read the secret in it.
   * At most 2,953 bytes, all that a QR code holds.
   */
  qr: string;
  /** A verified `https:` link into the app, for a page open on the phone itself. */
  appLink?: string;
};

export type PhoenixAccount = {
  /** The signed-in DID. */
  did: string;
  /**
   * Ask the owner's phone for the 32-byte key named `keyRef`. The same DID and
   * `keyRef` always give the same key. Rejects when declined, late or aborted.
   */
  requestUnlockKey(req: {
    keyRef: string;
    signal: AbortSignal;
    onRequest(shown: PhoneRequest): void;
  }): Promise<Uint8Array>;
  /** Copies kept in the account. Leave it out if this host cannot store them. */
  backup?: {
    /**
     * Store `record` under `id`, replacing an earlier one, with `rev` beside it.
     * Both change together. Resolves once they are stored for good.
     */
    save(copy: { id: string; rev: string; record: string }): Promise<void>;
    /** Every copy stored for this DID, with the `rev` it was last saved under. */
    list(): Promise<{ id: string; rev: string }[]>;
    /** Read one back, character for character, from where it is stored, not from a cache. */
    load(id: string): Promise<string>;
  };
};

const KEY_BYTES = 32;
const QR_BYTES = 2953;
const BAD_CODE = "did_unlock_bad_code";
const BAD_KEY = "did_key_invalid";

/** Whether the page may draw this as a link: `javascript:` would run in it. */
function isHttps(link: unknown): link is string {
  if (typeof link !== "string") return false;
  try {
    return new URL(link).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * A call to the host. Of what it rejects with, only `ownerMessage` is kept: a
 * `key` of the host's own must not pick one of the wallet's sentences.
 */
export async function fromHost<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    throw { ownerMessage: (e as { ownerMessage?: unknown } | null | undefined)?.ownerMessage, cause: e };
  }
}

/** The copies the account names. Throws when the answer is not a list of them. */
export async function copiesIn(backup: NonNullable<PhoenixAccount["backup"]>) {
  const copies = await fromHost(() => backup.list());
  if (!Array.isArray(copies) || !copies.every((c) => typeof c?.id === "string" && typeof c.rev === "string")) {
    throw new Error("list() did not return [{ id, rev }]");
  }
  return copies;
}

/** `work`, or an `AbortError` the moment `signal` fires, whether or not `work` ever ends. */
export function untilAborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new DOMException("cancelled", "AbortError"));
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * Ask the phone for a key, and stop waiting the moment the person cancels,
 * whether or not the host heeds its signal, or the host shows a code that cannot
 * be drawn. Either one tells the host to stop. A key that arrives after that is
 * wiped here, because nobody is left to do it.
 */
export function askPhone(
  account: PhoenixAccount,
  { keyRef, signal, onRequest }: Parameters<PhoenixAccount["requestUnlockKey"]>[0],
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    // The host's own signal: a code that cannot be drawn ends the request too.
    const asking = new AbortController();
    let ended = false;
    const end = (why: unknown) => {
      ended = true;
      signal.removeEventListener("abort", stop);
      reject(why);
      asking.abort();
    };
    const stop = () => end(new DOMException("cancelled", "AbortError"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    const show = (shown: PhoneRequest) => {
      if (ended) return;
      // Read once: what was checked is what is drawn.
      const { qr, appLink } = (shown ?? {}) as { qr?: unknown; appLink?: unknown };
      // Drawing one that is too long throws, and takes the whole wallet down.
      if (typeof qr !== "string" || !qr || new TextEncoder().encode(qr).length > QR_BYTES) {
        return end({ key: BAD_CODE });
      }
      if (appLink !== undefined && !isHttps(appLink)) return end({ key: BAD_CODE });
      onRequest({ qr, appLink });
    };
    fromHost<unknown>(() => account.requestUnlockKey({ keyRef, signal: asking.signal, onRequest: show }))
      .then((key) => {
        if (!(key instanceof Uint8Array)) {
          // Most likely the key itself in the wrong wrapping: wiped all the same.
          const other: unknown = key;
          if (ArrayBuffer.isView(other)) new Uint8Array(other.buffer, other.byteOffset, other.byteLength).fill(0);
          else if (other instanceof ArrayBuffer) new Uint8Array(other).fill(0);
          throw { key: BAD_KEY };
        }
        if (ended || key.length !== KEY_BYTES) {
          key.fill(0);
          throw { key: BAD_KEY };
        }
        // Before the caller hears: what the host shows from here on is for a
        // request that is over.
        ended = true;
        resolve(key);
      })
      .catch((why) => {
        ended = true;
        reject(why);
      })
      .finally(() => signal.removeEventListener("abort", stop));
  });
}
