/**
 * The record of which sites the user has connected, read and written in one
 * place.
 *
 * Two pages touch it: the service worker, which grants a site when the user
 * approves `enable` and checks the grant on every request, and the toolbar
 * popup, whose Settings lists the connected sites and revokes them one at a
 * time. Both import from here so the storage key and the record's shape cannot
 * drift apart between them — a popup that read a different key would show
 * "no sites connected" while the worker kept serving them.
 *
 * ## One writer
 *
 * The record is one key holding every origin, so a grant and a revoke are both
 * read–modify–write of the same value. Two pages doing that at once lose one of
 * the writes without a word: the popup reads {A, B}, the worker reads {A, B},
 * the popup writes {B}, the worker writes {A, B, C} — and A, which the user
 * just disconnected, is connected again. The other order drops C, a site the
 * user just approved.
 *
 * So only the worker writes. The popup reads the record directly (a read loses
 * nothing) and asks the worker to revoke with a message
 * (`revokeThroughWorker`); the worker runs every write, and every read that
 * decides a request, through one queue (`createGrantStore`), so no write starts
 * before the one ahead of it has landed. The stored shape is unchanged, so
 * grants made before this need no migration.
 *
 * ## When a revoke takes effect
 *
 * For every answer that has not yet been re-checked: the worker reads the record
 * when a request arrives, and reads it again when the wallet window answers
 * anything but `enable` (`handle()` in `worker.ts`). A site disconnected while
 * its request sat in an open approval window is refused that answer, and every
 * later one, until it calls `enable` again and the user approves it again. An
 * answer whose re-check already ran before the revoke reached the queue still
 * goes out: the revoke ends what comes after it, not a reply already on its way.
 *
 * The record lives in `chrome.storage.session`, so closing the browser still
 * revokes every grant; see the worker's docstring for why.
 */

/** The part of `chrome.storage.session` used here, structurally typed. */
export type SessionArea = {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};

/** The part of `chrome.runtime` the popup uses to reach the worker. */
export type RuntimeMessenger = {
  sendMessage(message: unknown): Promise<unknown>;
};

/** The part of `chrome.storage` that reports changes, structurally typed. */
export type StorageEvents = {
  onChanged: {
    addListener(cb: (changes: Record<string, unknown>, areaName: string) => void): void;
    removeListener(cb: (changes: Record<string, unknown>, areaName: string) => void): void;
  };
};

const GRANTS_KEY = "phoenix.cip30.grants";

/** Origins the user has said yes to, this browser session, as stored. */
export async function readGrants(area: SessionArea): Promise<Record<string, true>> {
  const got = await area.get(GRANTS_KEY);
  const v = got[GRANTS_KEY];
  return v && typeof v === "object" ? (v as Record<string, true>) : {};
}

/** The granted origins, sorted, for a screen to list. */
export async function listGrants(area: SessionArea): Promise<string[]> {
  const all = await readGrants(area);
  return Object.keys(all)
    .filter((origin) => all[origin] === true)
    .sort();
}

async function writeGrant(area: SessionArea, origin: string): Promise<void> {
  const all = await readGrants(area);
  all[origin] = true;
  await area.set({ [GRANTS_KEY]: all });
}

/** Drop one origin's grant; every other origin keeps its own. */
async function writeRevoke(area: SessionArea, origin: string): Promise<void> {
  const all = await readGrants(area);
  delete all[origin];
  await area.set({ [GRANTS_KEY]: all });
}

/**
 * The worker's handle on the record: every write, and every read it decides a
 * request on, in the order they were asked for. Create ONE per area, in the
 * worker — two stores over the same area are two writers again.
 *
 * A step that throws does not stall the queue: the next step still runs, and
 * the caller of the failed one gets the error.
 */
export function createGrantStore(area: SessionArea) {
  let tail: Promise<unknown> = Promise.resolve();
  const inTurn = <T,>(step: () => Promise<T>): Promise<T> => {
    const next = tail.then(step, step);
    tail = next.catch(() => {});
    return next;
  };
  return {
    grant: (origin: string) => inTurn(() => writeGrant(area, origin)),
    revoke: (origin: string) => inTurn(() => writeRevoke(area, origin)),
    /** The record as it stands after every write asked for before this read. */
    read: () => inTurn(() => readGrants(area)),
  };
}

/** The message the popup sends the worker to revoke one origin. */
export const REVOKE_GRANT = "phoenix.revokeGrant";

export function isRevokeGrant(m: unknown): m is { type: typeof REVOKE_GRANT; origin: string } {
  const r = m as { type?: unknown; origin?: unknown } | null;
  return !!r && typeof r === "object" && r.type === REVOKE_GRANT && typeof r.origin === "string";
}

/**
 * Ask the worker to revoke `origin`, and resolve once it says the record no
 * longer holds it. Any other answer — none, a refusal, a shape this does not
 * know — throws, so the screen says the site is still connected rather than
 * that it is not.
 */
export async function revokeThroughWorker(runtime: RuntimeMessenger, origin: string): Promise<void> {
  const answer = (await runtime.sendMessage({ type: REVOKE_GRANT, origin })) as
    | { ok?: unknown; error?: unknown }
    | undefined;
  if (answer && answer.ok === true) return;
  const why = answer && typeof answer.error === "string" ? answer.error : "no answer";
  throw new Error(`connected sites: the worker did not revoke ${origin} (${why})`);
}

/**
 * Call `onChange` whenever the record changes, from any page — a site the
 * worker granted while Settings was open, or a revoke. Returns the call that
 * stops listening.
 */
export function watchGrants(events: StorageEvents, onChange: () => void): () => void {
  const listener = (changes: Record<string, unknown>, areaName: string) => {
    if (areaName === "session" && GRANTS_KEY in changes) onChange();
  };
  events.onChanged.addListener(listener);
  return () => events.onChanged.removeListener(listener);
}

/**
 * What the popup hands its Settings card: read the record here, revoke through
 * the worker, and hear of changes made elsewhere. It never writes the record.
 */
export function connectedSitesOver(area: SessionArea, runtime: RuntimeMessenger, events?: StorageEvents) {
  return {
    list: () => listGrants(area),
    revoke: (origin: string) => revokeThroughWorker(runtime, origin),
    watch: events ? (onChange: () => void) => watchGrants(events, onChange) : undefined,
  };
}
