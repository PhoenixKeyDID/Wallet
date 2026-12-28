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

/**
 * Waiting for the phone: the code to scan, the link for the same phone, and a way
 * out. Turning it on has no link: going to the app would lock this page and end it.
 */
export function PhoneApproval({
  shown,
  onCancel,
  turningOn = false,
}: {
  shown: PhoneRequest | null;
  onCancel: () => void;
  turningOn?: boolean;
}) {
  const { t } = useTranslation("wallet");
  return (
    <div className="space-y-3" role="status" data-testid="phone-approval">
      <p className="text-xs text-text-dim">{t("did_unlock_scan")}</p>
      {turningOn && <p className="text-xs text-text-dim">{t("did_unlock_other_device")}</p>}
      {shown && (
        <div className="flex justify-center rounded-brand-sm bg-white p-3">
          <QRCodeSVG value={shown.qr} size={176} />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {shown?.appLink && !turningOn && (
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
  /** Ask the account whether it still has the copy this device saved. Rejects when it cannot say. */
  copyHeld(): Promise<"held" | "replaced" | "gone">;
  /** Each resolves to `null`, or to the sentence that says why it did not happen. */
  saveBackup(signal: AbortSignal): Promise<string | null>;
  enableDid(
    password: string,
    signal: AbortSignal,
    onRequest: (shown: PhoneRequest) => void,
  ): Promise<string | null>;
  disableDid(): Promise<string | null>;
};

export function PhoenixAccountCard({ backup, didUnlock, copyHeld, saveBackup, enableDid, disableDid }: PhoenixAccountActions) {
  const { t } = useTranslation("wallet");
  // Apart: an account that never answers a save must not hold "Turn off" shut.
  const [saving, setSaving] = useState<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [shown, setShown] = useState<PhoneRequest | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [didError, setDidError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  // Locking unmounts this card. A request still open on the phone ends with it.
  useEffect(() => () => request.current?.abort(), []);

  // This device only remembers saving. The account may have lost the copy since,
  // so the card says it is there only once the account says so.
  const copied = backup === "current" || backup === "stale";
  const [held, setHeld] = useState<"asking" | "held" | "replaced" | "gone" | "unknown">("asking");
  // Set once this card has read a saved copy back. That beats what the list says,
  // which may lag behind, and which was perhaps asked before the save.
  const readBack = useRef(false);
  const latest = useRef(copyHeld);
  latest.current = copyHeld;
  const asked = useRef(0);
  const ask = () => {
    const run = ++asked.current;
    const answer = (now: typeof held) => {
      if (run === asked.current) setHeld(now);
    };
    setHeld("asking");
    latest.current().then(answer, (e) => {
      console.error("[wallet] account copy not checked:", e);
      answer("unknown");
    });
  };
  useEffect(() => {
    if (!copied || readBack.current) return;
    ask();
    return () => void (asked.current += 1);
  }, [copied]);
  const copy = !copied
    ? "none"
    : held === "held"
      ? backup
      : ({ asking: "checking", replaced: "replaced", gone: "missing", unknown: "unchecked" } as const)[held];

  const save = async () => {
    const ctl = new AbortController();
    setSaving(ctl);
    setSaveError(null);
    const text = await saveBackup(ctl.signal);
    setSaving(null);
    if (ctl.signal.aborted || text !== null) {
      if (!ctl.signal.aborted) setSaveError(text);
      // It may have replaced the earlier copy before it failed, so what this
      // card knew about that one no longer holds.
      readBack.current = false;
      if (copied) ask();
      return;
    }
    readBack.current = true;
    asked.current += 1;
    setHeld("held");
  };

  const run = async (work: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(true);
    setDidError(null);
    try {
      setDidError(await work());
    } finally {
      setBusy(false);
    }
  };

  const enable = () =>
    run(async () => {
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

  const alert = (text: string | null) =>
    text && (
      <p className="text-xs text-amber-brand" role="alert">
        {text}
      </p>
    );

  return (
    <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-4" data-testid="phoenix-account">
      <h3 className="text-sm font-medium">{t("phoenix_account_title")}</h3>

      {backup !== null && (
        <div className="space-y-2">
          <p className="text-xs text-text-dim">{t(`account_backup_${copy}`)}</p>
          <p className="text-xs text-text-hint">{t("account_backup_note")}</p>
          <div className="flex flex-wrap gap-2">
            <button className={btnCls} disabled={saving !== null} onClick={() => void save()}>
              {t(copy === "none" ? "account_backup_cta" : "account_backup_again")}
            </button>
            {saving && (
              <button className={btnCls} onClick={() => saving.abort()}>
                {t("local_cancel")}
              </button>
            )}
          </div>
          {alert(saveError)}
        </div>
      )}

      <div className="space-y-2 border-t border-border-soft pt-3">
        <h4 className="text-xs font-medium">{t("did_unlock_title")}</h4>
        {didUnlock !== "off" ? (
          <>
            <p className="text-xs text-text-dim">{t(didUnlock === "on" ? "did_unlock_on" : "did_unlock_other")}</p>
            <button className={btnCls} disabled={busy} onClick={() => void run(disableDid)}>
              {t("did_unlock_disable")}
            </button>
          </>
        ) : waiting ? (
          <PhoneApproval turningOn shown={shown} onCancel={() => request.current?.abort()} />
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
        {alert(didError)}
      </div>
    </div>
  );
}
