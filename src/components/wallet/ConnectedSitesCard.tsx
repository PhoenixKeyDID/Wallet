/**
 * "Connected sites" in the popup's Settings: the origins the user has let talk
 * to the wallet, each with a button that takes the permission back.
 *
 * This is a library component, so it never touches `chrome.*`. The host hands
 * it the operations through `ConnectedSites` (read, revoke, and optionally
 * watch) — the extension popup backs them with the worker's grant record — and
 * a host that has no such record passes nothing, and the section is not drawn
 * at all.
 *
 * Disconnecting asks for no confirmation. It is the one action in Settings that
 * is undone by doing nothing special: the site asks to connect again and the
 * user approves it again.
 *
 * A list that could not be read is said so, in its own sentence. Shown as an
 * empty list it would read "no site can reach your wallet" at exactly the
 * moment nobody knows whether that is true.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * What the host supplies: read the granted origins, and revoke one. `watch`, if
 * the host can report changes, calls back whenever the record changes outside
 * this card — a site connected while Settings is open — and returns the call
 * that stops it.
 */
export type ConnectedSites = {
  list(): Promise<string[]>;
  revoke(origin: string): Promise<void>;
  watch?(onChange: () => void): () => void;
};

type Read = { kind: "reading" } | { kind: "read"; origins: string[] } | { kind: "failed" };

/**
 * An origin as its host and port, the scheme dropped only when it is `https:`;
 * anything else as given. The same host over `http:` and over `https:` is two
 * grants to two different sites, and dropping the scheme from both drew two
 * identical rows with the same button name — the user could not tell which one
 * Disconnect would end.
 */
function siteLabel(origin: string): string {
  try {
    const url = new URL(origin);
    if (!url.host) return origin;
    return url.protocol === "https:" ? url.host : `${url.protocol}//${url.host}`;
  } catch {
    return origin;
  }
}

export function ConnectedSitesCard({ sites }: { sites: ConnectedSites }) {
  const { t } = useTranslation("wallet");
  const [read, setRead] = useState<Read>({ kind: "reading" });
  /** The origin being revoked right now; one at a time. */
  const [revoking, setRevoking] = useState<string | null>(null);
  /** The origin whose revoke threw, so the row says it is still connected. */
  const [revokeFailed, setRevokeFailed] = useState<string | null>(null);
  const alive = useRef(true);
  /**
   * The number of the latest read. A read that comes back after a later one
   * started is dropped: landing last, it would put back a list older than the
   * one on screen, and a site connected meanwhile would vanish from it.
   */
  const readSeq = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++readSeq.current;
    const current = () => alive.current && seq === readSeq.current;
    try {
      const origins = await sites.list();
      // Anything but a list of strings is a broken host, not an empty one.
      if (!Array.isArray(origins) || origins.some((o) => typeof o !== "string")) {
        throw new Error("connected sites: list() did not return a list of origins");
      }
      if (current()) setRead({ kind: "read", origins });
    } catch {
      if (current()) setRead({ kind: "failed" });
    }
  }, [sites]);

  useEffect(() => {
    void load();
  }, [load]);

  // Read again whenever the record changes elsewhere; read only on opening,
  // a site connected while Settings was open stayed off the list until the
  // popup was closed and reopened.
  useEffect(() => sites.watch?.(() => void load()), [sites, load]);

  const disconnect = async (origin: string) => {
    if (revoking) return;
    setRevoking(origin);
    setRevokeFailed(null);
    try {
      await sites.revoke(origin);
    } catch {
      if (alive.current) setRevokeFailed(origin);
    }
    // Re-read either way: the list on screen is the record, not a guess at it.
    await load();
    if (alive.current) setRevoking(null);
  };

  return (
    <section className="pw-card">
      <h2 className="pw-section-title">{t("popup_sites_title")}</h2>
      {read.kind === "failed" ? (
        <p className="pw-error-text" role="alert">
          {t("popup_sites_read_failed")}
        </p>
      ) : read.kind === "reading" ? (
        <p className="pw-muted">{t("loading")}</p>
      ) : read.origins.length === 0 ? (
        <p className="pw-muted">{t("popup_sites_empty")}</p>
      ) : (
        <ul className="pw-list">
          {read.origins.map((origin) => (
            <li key={origin} className="pw-list-row">
              <div className="pw-list-main">
                <span className="pw-list-title" title={origin}>
                  {siteLabel(origin)}
                </span>
                {revokeFailed === origin && (
                  <span className="pw-error-text" role="alert">
                    {t("popup_sites_revoke_failed")}
                  </span>
                )}
              </div>
              <button
                className="pw-btn pw-btn-small"
                aria-label={t("popup_sites_disconnect_named", { site: siteLabel(origin) })}
                disabled={revoking !== null}
                onClick={() => void disconnect(origin)}
              >
                {t("popup_sites_disconnect")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="pw-muted">{t("popup_sites_session_note")}</p>
    </section>
  );
}
