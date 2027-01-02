/**
 * Where the vault sits at rest.
 *
 * Two backends, one interface, because this wallet ships in two places and the
 * key material must not care which:
 *
 * - **Browser extension** → `chrome.storage.local`. Preferred when present:
 *   it lives in the extension's own origin, which page scripts cannot reach.
 * - **Web page** → IndexedDB.
 *
 * Not `localStorage`, in either case. It is synchronous (so a big encrypted
 * blob blocks the main thread), it is string-only, and — the reason that
 * actually matters — it is the first place every credential-stealing script
 * looks, because it is trivially enumerable in one line. IndexedDB is no
 * stronger a boundary in principle, but it is not the default target, and on
 * an extension the origin separation is a real boundary rather than a
 * cosmetic one.
 *
 * Nothing here is a substitute for the vault's own encryption. Storage is
 * assumed readable by an attacker who reaches the machine; the password is
 * what stands between them and the key.
 */
import type { Derivation } from "./derive";
import type { Vault } from "./vault";
import type { DidSlot } from "./didSlot";
import type { BackupMark } from "./accountBackup";

const DB_NAME = "phoenix-wallet";
const STORE = "vaults";
const DB_VERSION = 1;

/** A stored wallet: the encrypted vault plus non-secret display metadata. */
export type StoredWallet = {
  id: string;
  label: string;
  vault: Vault;
  /** Cached so the list can render before anything is unlocked. */
  firstAddress: string;
  network: number;
  createdAt: string;
  /**
   * BIP-44 account this wallet was last opened at, so unlocking returns the
   * person to where their money is instead of always to account 0.
   *
   * Optional on purpose: records written before accounts existed have no such
   * field, and `undefined` must mean account 0 rather than a broken record. It
   * is a preference, not key material — the seed derives every account, so this
   * grants nothing and losing it costs one menu selection.
   */
  accountIndex?: number;
  /**
   * `"cip1852"` on every wallet saved since the derivation was corrected.
   * Absent on an older record, which must then be opened with the derivation it
   * was created with: about one wallet in 18,700 would otherwise reopen at
   * addresses other than the ones it was paid at. See `childKey` in `derive.ts`.
   */
  derivation?: "cip1852";
  /** Present when the owner turned on opening with their Phoenix DID. */
  didSlot?: DidSlot;
  /**
   * `firstAddress` came with a copy from the account and nothing here derived
   * it yet. Not shown until the first opening replaces it.
   */
  addressUnproven?: true;
  /** The copy in the owner's Phoenix account, once it was read back. */
  backup?: BackupMark;
};

/** The derivation a saved wallet has to be opened with. */
export function derivationOf(w: Pick<StoredWallet, "derivation">): Derivation {
  return w.derivation ?? "library";
}

export interface VaultStore {
  list(): Promise<StoredWallet[]>;
  get(id: string): Promise<StoredWallet | undefined>;
  put(w: StoredWallet): Promise<void>;
  /**
   * Read one record and write what `change` makes of it, with nothing else able
   * to write in between. `undefined` from `change` leaves the record as it is.
   * Resolves to whether something was written. Rejects when `change` hands back
   * a record with another id.
   */
  edit(id: string, change: (now: StoredWallet | undefined) => StoredWallet | undefined): Promise<boolean>;
  remove(id: string): Promise<void>;
  /**
   * Remove a record if it still passes `test`, with nothing able to write in
   * between. Resolves to whether it was removed.
   */
  removeIf(id: string, test: (now: StoredWallet) => boolean): Promise<boolean>;
}

/** What `change` makes of a record, which must still be the same wallet. */
function changed(
  id: string,
  now: StoredWallet | undefined,
  change: (now: StoredWallet | undefined) => StoredWallet | undefined,
): StoredWallet | undefined {
  const next = change(now);
  if (next && next.id !== id) throw new Error("an edit may not change a wallet's id");
  return next;
}

// ─── chrome.storage.local (extension) ─────────────────────────────────────────

type ChromeLike = {
  storage?: {
    local?: {
      get(keys: string | string[] | null): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    };
  };
};

/**
 * Extension pages are served from their own scheme. This is the one thing a
 * script running in a web page cannot forge: it can define `globalThis.chrome`,
 * it can define `chrome.runtime.id`, it can hand back any object it likes — but
 * it cannot change the document's own protocol.
 *
 * That matters because the previous rule was "does `chrome.storage.local`
 * exist". A script on any page could satisfy it with six lines, and two things
 * followed. The vault got written into the attacker's object instead of
 * IndexedDB, handing over the encrypted blob to grind the password offline. And
 * `isExtensionContext()` returned true, which is what suppresses the "this is a
 * web page, an unlocked key is reachable by any script here" warning — so the
 * UI reassured the user in exactly the case the warning exists for.
 *
 * The API check stays as well, because the scheme alone does not prove the
 * storage API is present. It is the scheme that carries the security weight.
 */
const EXTENSION_PROTOCOLS = new Set([
  "chrome-extension:",
  "moz-extension:",
  "safari-web-extension:",
  "ms-browser-extension:",
]);

function inExtensionOrigin(): boolean {
  const proto = (globalThis as { location?: { protocol?: string } }).location?.protocol;
  return typeof proto === "string" && EXTENSION_PROTOCOLS.has(proto);
}

function chromeLocal() {
  if (!inExtensionOrigin()) return undefined;
  const c = (globalThis as unknown as { chrome?: ChromeLike; browser?: ChromeLike });
  return c.browser?.storage?.local ?? c.chrome?.storage?.local;
}

const CHROME_KEY = "phoenix.wallets";

let lastWrite: Promise<unknown> = Promise.resolve();

/**
 * Run one read-modify-write of the wallet map at a time.
 *
 * Every wallet lives under one key, so two windows of the extension saving at
 * once would each write back the map they read, and the wallet saved first
 * would be gone. The Web Lock covers every window of this origin; the promise
 * chain covers this one where the API is missing.
 */
function exclusively<T>(write: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (locks) return locks.request(CHROME_KEY, write) as Promise<T>;
  const run = lastWrite.then(write, write);
  lastWrite = run.then(() => {}, () => {});
  return run;
}

function chromeStore(): VaultStore {
  const area = chromeLocal()!;
  const all = async (): Promise<Record<string, StoredWallet>> => {
    const got = await area.get(CHROME_KEY);
    return (got[CHROME_KEY] as Record<string, StoredWallet> | undefined) ?? {};
  };
  return {
    async list() {
      return Object.values(await all());
    },
    async get(id) {
      return (await all())[id];
    },
    async put(w) {
      await exclusively(async () => {
        const map = await all();
        map[w.id] = w;
        await area.set({ [CHROME_KEY]: map });
      });
    },
    async edit(id, change) {
      let written = false;
      await exclusively(async () => {
        const map = await all();
        const next = changed(id, map[id], change);
        if (!next) return;
        map[id] = next;
        await area.set({ [CHROME_KEY]: map });
        written = true;
      });
      return written;
    },
    async remove(id) {
      await exclusively(async () => {
        const map = await all();
        delete map[id];
        await area.set({ [CHROME_KEY]: map });
      });
    },
    async removeIf(id, test) {
      return exclusively(async () => {
        const map = await all();
        const now = map[id];
        if (!now || !test(now)) return false;
        delete map[id];
        await area.set({ [CHROME_KEY]: map });
        return true;
      });
    },
  };
}

// ─── IndexedDB (web page) ─────────────────────────────────────────────────────

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexeddb_open_failed"));
  });
}

/**
 * One transaction, settled by the TRANSACTION, not the request.
 *
 * A request's `success` only means the store accepted it into a transaction
 * that has not committed yet. The commit can still fail — quota exceeded, the
 * disk full, the browser closing the database — and arrives as `abort` after
 * `success` has already fired. Resolving on `success` told the create-wallet
 * screen the encrypted seed was saved when the browser then threw it away, and
 * that screen is what lets a person close the tab believing they are done.
 *
 * So: the result is read on `success` but handed out on `complete`; `abort`
 * and `error` reject; and the database closes on every path, not only the
 * happy one, so a failed write does not leave a connection blocking the next
 * version upgrade.
 */
function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        let result: T;
        let t: IDBTransaction;
        let req: IDBRequest<T>;
        try {
          t = db.transaction(STORE, mode);
          req = run(t.objectStore(STORE));
          req.onsuccess = () => {
            result = req.result;
          };
        } catch (err) {
          db.close();
          reject(err);
          return;
        }
        t.oncomplete = () => {
          db.close();
          resolve(result);
        };
        t.onabort = () => {
          db.close();
          reject(t.error ?? new Error("indexeddb_transaction_aborted"));
        };
        // A request's `error` bubbles here BEFORE the transaction aborts, and
        // `t.error` is only set by that abort — so at this point it is still
        // null and the real cause (ConstraintError, DataError…) lives on the
        // request that failed, which for an edit is not the one it began with. This reject wins; the later one from `onabort` is ignored.
        t.onerror = (event) => {
          reject((event.target as IDBRequest).error ?? t.error ?? new Error("indexeddb_request_failed"));
        };
      }),
  );
}

/**
 * Read one record, then act on it inside the same transaction, so no other
 * window writes in between. If `act` throws, nothing is written, and the caller
 * gets that error rather than the abort it causes.
 */
function readThen(id: string, act: (s: IDBObjectStore, now: StoredWallet | undefined) => void): Promise<void> {
  let thrown: { why: unknown } | undefined;
  return tx("readwrite", (s) => {
    const read: IDBRequest<StoredWallet | undefined> = s.get(id);
    read.addEventListener("success", () => {
      try {
        act(s, read.result);
      } catch (why) {
        thrown = { why };
        s.transaction.abort();
      }
    });
    return read;
  }).then(
    () => undefined,
    (err) => {
      throw thrown ? thrown.why : err;
    },
  );
}

function idbStore(): VaultStore {
  return {
    list: () => tx<StoredWallet[]>("readonly", (s) => s.getAll() as IDBRequest<StoredWallet[]>),
    get: (id) => tx<StoredWallet | undefined>("readonly", (s) => s.get(id)),
    put: (w) => tx("readwrite", (s) => s.put(w)).then(() => undefined),
    edit: (id, change) => {
      let written = false;
      return readThen(id, (s, now) => {
        const next = changed(id, now, change);
        if (!next) return;
        s.put(next);
        written = true;
      }).then(() => written);
    },
    remove: (id) => tx("readwrite", (s) => s.delete(id)).then(() => undefined),
    removeIf: (id, test) => {
      let removed = false;
      return readThen(id, (s, now) => {
        if (!now || !test(now)) return;
        s.delete(id);
        removed = true;
      }).then(() => removed);
    },
  };
}

// ─── in-memory (SSR and tests) ────────────────────────────────────────────────

function memoryStore(): VaultStore {
  const map = new Map<string, StoredWallet>();
  return {
    async list() {
      return [...map.values()];
    },
    async get(id) {
      return map.get(id);
    },
    async put(w) {
      map.set(w.id, w);
    },
    async edit(id, change) {
      const next = changed(id, map.get(id), change);
      if (next) map.set(id, next);
      return next !== undefined;
    },
    async remove(id) {
      map.delete(id);
    },
    async removeIf(id, test) {
      const now = map.get(id);
      return now !== undefined && test(now) && map.delete(id);
    },
  };
}

/**
 * Pick a backend. Extension storage wins where it exists; a page with no
 * IndexedDB (server render, a locked-down browser) gets a memory store that
 * forgets on reload rather than throwing — the UI reports "no wallet saved",
 * which is true, instead of crashing.
 */
export function vaultStore(): VaultStore {
  if (chromeLocal()) return chromeStore();
  if (typeof indexedDB !== "undefined") return idbStore();
  return memoryStore();
}

/**
 * True when running inside a browser extension rather than a web page.
 *
 * Answered from the document's own scheme, not from whether an object called
 * `chrome` happens to exist — see `inExtensionOrigin` above for why the second
 * question has a different answer than it looks like it has.
 */
export function isExtensionContext(): boolean {
  return Boolean(chromeLocal());
}

/** Opaque id for a new wallet — display only, never key material. */
export function newWalletId(): string {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
