/**
 * The open wallet's two ties to the owner's Phoenix account: a copy kept there,
 * and opening with the phone instead of the password.
 *
 * Draws and asks; it never touches a key. The panel that owns the keystore does
 * the work and hands the results in (`scripts/check-keystore-boundary.mjs`).
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import type { PhoneRequest } from "./phoenixAccount";

const btnCls =
  "rounded-brand-sm border border-border-soft px-3 py-2 text-sm hover:border-border-amber disabled:opacity-50";
const inputCls =
  "w-full rounded-brand-sm border border-border-soft bg-bg0 px-3 py-2 text-sm focus:border-border-amber outline-none";

/** Waiting for the phone: the code to scan, the link for the same phone, and a way out. */
export function PhoneApproval({ shown, onCancel }: { shown: PhoneRequest | null; onCancel: () => void }) {
  const { t } = useTranslation("wallet");
  return (
    <div className="space-y-3" role="status" data-testid="phone-approval">
      <p className="text-xs text-text-dim">{t("did_unlock_scan")}</p>
      {shown && (
        <div className="flex justify-center rounded-brand-sm bg-white p-3">
          <QRCodeSVG value={shown.qr} size={176} />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {shown?.appLink && (
          <a className={btnCls} href={shown.appLink}>
            {t("did_unlock_same_phone")}
          </a>
        )}
        <button className={btnCls} onClick={onCancel}>
          {t("local_cancel")}
        </button>
      </div>
    </div>
  );
}

export type PhoenixAccountActions = {
  /** `null` when this host keeps no copies. */
  backup: "none" | "stale" | "current" | null;
  /** `other`: turned on by a DID that is not the one signed in. */
  didUnlock: "on" | "other" | "off";
  /** Ask the account whether it still has the copy. Rejects when it cannot say. */
  copyHeld(): Promise<boolean>;
  /** Each resolves to `null`, or to the sentence that says why it did not happen. */
  saveBackup(): Promise<string | null>;
  enableDid(
    password: string,
    signal: AbortSignal,
    onRequest: (shown: PhoneRequest) => void,
  ): Promise<string | null>;
  disableDid(): Promise<string | null>;
};

export function PhoenixAccountCard({ backup, didUnlock, copyHeld, saveBackup, enableDid, disableDid }: PhoenixAccountActions) {
  const { t } = useTranslation("wallet");
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [shown, setShown] = useState<PhoneRequest | null>(null);
  const [error, setError] = useState<{ at: "backup" | "did"; text: string } | null>(null);
  const request = useRef<AbortController | null>(null);

  // Locking unmounts this card. A request still open on the phone ends with it.
  useEffect(() => () => request.current?.abort(), []);

  // This device only remembers saving. The account may have lost the copy since,
  // so the card says it is there only once the account says so.
  const copied = backup === "current" || backup === "stale";
  const [held, setHeld] = useState<"asking" | "yes" | "no" | "unknown">("asking");
  const latest = useRef(copyHeld);
  latest.current = copyHeld;
  useEffect(() => {
    if (!copied) return;
    let gone = false;
    setHeld("asking");
    latest.current().then(
      (yes) => !gone && setHeld(yes ? "yes" : "no"),
      (e) => {
        console.error("[wallet] account copy not checked:", e);
        if (!gone) setHeld("unknown");
      },
    );
    return () => {
      gone = true;
    };
  }, [copied]);
  const copy = !copied
    ? "none"
    : held === "yes"
      ? backup
      : ({ asking: "checking", no: "missing", unknown: "unchecked" } as const)[held];

  const save = () =>
    run("backup", async () => {
      const text = await saveBackup();
      // Read back a moment ago, which is a better answer than the list's.
      if (text === null) setHeld("yes");
      return text;
    });

  const run = async (at: "backup" | "did", work: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const text = await work();
      if (text) setError({ at, text });
    } finally {
      setBusy(false);
    }
  };

  const enable = () =>
    run("did", async () => {
      const ctl = new AbortController();
      request.current = ctl;
      setWaiting(true);
      try {
        const text = await enableDid(pw, ctl.signal, setShown);
        return ctl.signal.aborted ? null : text;
      } finally {
        setPw("");
        setShown(null);
        setWaiting(false);
      }
    });

  const errorAt = (at: "backup" | "did") =>
    error?.at === at && (
      <p className="text-xs text-amber-brand" role="alert">
        {error.text}
      </p>
    );

  return (
    <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-4" data-testid="phoenix-account">
      <h3 className="text-sm font-medium">{t("phoenix_account_title")}</h3>

      {backup !== null && (
        <div className="space-y-2">
          <p className="text-xs text-text-dim">{t(`account_backup_${copy}`)}</p>
          <p className="text-xs text-text-hint">{t("account_backup_note")}</p>
          <button className={btnCls} disabled={busy} onClick={() => void save()}>
            {t(copy === "none" ? "account_backup_cta" : "account_backup_again")}
          </button>
          {errorAt("backup")}
        </div>
      )}

      <div className="space-y-2 border-t border-border-soft pt-3">
        <h4 className="text-xs font-medium">{t("did_unlock_title")}</h4>
        {didUnlock !== "off" ? (
          <>
            <p className="text-xs text-text-dim">{t(didUnlock === "on" ? "did_unlock_on" : "did_unlock_other")}</p>
            <button className={btnCls} disabled={busy} onClick={() => void run("did", disableDid)}>
              {t("did_unlock_disable")}
            </button>
          </>
        ) : waiting ? (
          <PhoneApproval shown={shown} onCancel={() => request.current?.abort()} />
        ) : (
          <>
            <p className="text-xs text-text-dim">{t("did_unlock_intro")}</p>
            <input
              className={inputCls}
              type="password"
              aria-label={t("local_password")}
              placeholder={t("local_password")}
              autoComplete="current-password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
            />
            <button className={btnCls} disabled={busy || !pw} onClick={() => void enable()}>
              {t("did_unlock_enable")}
            </button>
          </>
        )}
        {errorAt("did")}
      </div>
    </div>
  );
}
