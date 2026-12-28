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
 * A different `did` ends any request still open on the phone.
 */

/** How long an approved key waits for the person to come back to this page. */
const RETURN_WINDOW_MS = 3 * 60_000;

/**
 * True once the page is on screen, false if nobody came back in time.
 *
 * Approving on the same phone hides this page. Opening the wallet behind a
 * hidden page would leave it unlocked with nobody looking, so the key waits,
 * and only for a while.
 */
export function pageOnScreen(signal: AbortSignal): Promise<boolean> {
  if (document.visibilityState !== "hidden") return Promise.resolve(true);
  return new Promise((resolve) => {
    const settle = (back: boolean) => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onChange);
      signal.removeEventListener("abort", onAbort);
      resolve(back);
    };
    const onChange = () => {
      if (document.visibilityState !== "hidden") settle(true);
    };
    const onAbort = () => settle(false);
    const timer = setTimeout(() => settle(false), RETURN_WINDOW_MS);
    document.addEventListener("visibilitychange", onChange);
    signal.addEventListener("abort", onAbort);
  });
}

export type PhoneRequest = {
  /**
   * What the wallet draws as a QR code. Not a web address: a phone's own camera
   * would open one in a browser, and the page there could read the secret in it.
   */
  qr: string;
  /** A verified link into the app, for a page open on the phone itself. */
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
    /** Store `record` under `id`, replacing an earlier one. Resolves once it is stored for good. */
    save(id: string, record: string): Promise<void>;
    /** The ids stored for this DID. */
    list(): Promise<string[]>;
    /** Read one back from where it is stored, not from a cache. */
    load(id: string): Promise<string>;
  };
};

const KEY_BYTES = 32;

/**
 * Ask the phone for a key, and stop waiting the moment the person cancels,
 * whether or not the host heeds `signal`. A key that arrives after that is
 * wiped here, because nobody is left to do it.
 */
export function askPhone(
  account: PhoenixAccount,
  { keyRef, signal, onRequest }: Parameters<PhoenixAccount["requestUnlockKey"]>[0],
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new DOMException("cancelled", "AbortError"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    const asked = account.requestUnlockKey({
      keyRef,
      signal,
      onRequest: (shown) => {
        if (!signal.aborted) onRequest(shown);
      },
    });
    Promise.resolve(asked)
      .then((key: unknown) => {
        if (!(key instanceof Uint8Array)) throw { key: "did_key_invalid" };
        if (signal.aborted || key.length !== KEY_BYTES) {
          key.fill(0);
          throw { key: "did_key_invalid" };
        }
        resolve(key);
      })
      .catch(reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}
