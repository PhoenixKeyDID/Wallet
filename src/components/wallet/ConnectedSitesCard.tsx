/**
 * "Connected sites" in the popup's Settings: the origins the user has let talk
 * to the wallet, each with a button that takes the permission back.
 *
 * This is a library component, so it never touches `chrome.*`. The host hands
 * it the two operations through `ConnectedSites` — the extension popup backs
 * them with the worker's grant record — and a host that has no such record
 * passes nothing, and the section is not drawn at all.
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

/** What the host supplies: read the granted origins, and revoke one. */
export type ConnectedSites = {
  list(): Promise<string[]>;
  revoke(origin: string): Promise<void>;
};

type Read = { kind: "reading" } | { kind: "read"; origins: string[] } | { kind: "failed" };

/** An origin as its host and port, the scheme dropped; anything else as given. */
function hostOf(origin: string): string {
  try {
    return new URL(origin).host || origin;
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
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const origins = await sites.list();
      // Anything but a list of strings is a broken host, not an empty one.
      if (!Array.isArray(origins) || origins.some((o) => typeof o !== "string")) {
        throw new Error("connected sites: list() did not return a list of origins");
      }
      if (alive.current) setRead({ kind: "read", origins });
    } catch {
      if (alive.current) setRead({ kind: "failed" });
    }
  }, [sites]);

  useEffect(() => {
    void load();
  }, [load]);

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
                  {hostOf(origin)}
                </span>
                {revokeFailed === origin && (
                  <span className="pw-error-text" role="alert">
                    {t("popup_sites_revoke_failed")}
                  </span>
                )}
              </div>
              <button
                className="pw-btn pw-btn-small"
                aria-label={t("popup_sites_disconnect_named", { site: hostOf(origin) })}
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
