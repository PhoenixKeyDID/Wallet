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
 * Revoking takes effect at the next request: the worker reads the record on
 * every one (`handle()` in `worker.ts`), so a site that loses its entry is
 * refused until it calls `enable` again and the user approves it again.
 *
 * The record lives in `chrome.storage.session`, so closing the browser still
 * revokes every grant; see the worker's docstring for why.
 */

/** The part of `chrome.storage.session` used here, structurally typed. */
export type SessionArea = {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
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

export async function grantOrigin(area: SessionArea, origin: string): Promise<void> {
  const all = await readGrants(area);
  all[origin] = true;
  await area.set({ [GRANTS_KEY]: all });
}

/** Drop one origin's grant; every other origin keeps its own. */
export async function revokeOrigin(area: SessionArea, origin: string): Promise<void> {
  const all = await readGrants(area);
  delete all[origin];
  await area.set({ [GRANTS_KEY]: all });
}
