"use client";

import { useRef, useState } from "react";
import { Buffer } from "buffer";
import { useTranslation } from "react-i18next";
import { toastApiError } from "@/lib/toast";
import { anchorAssetNameHex, formatAda, type PhoenixNetwork } from "@/lib/cardano";
import { ApiError } from "@/lib/api";
import {
  getAllWallets,
  readCustodyEntry,
  readWakemeVault,
  type CustodyView,
  type WakemeVaultRead,
} from "@/lib/wallet";
import { BalanceView } from "./BalanceView";
import { ImportedWalletsPanel } from "./ImportedWalletsPanel";
import { CopyBtn } from "@/components/CopyBtn";

/**
 * Phoenix custody wallet = a script address bound to a DID
 * (`did + anchor_nft_policy`), invariant across key rotation/recovery.
 * View-only in v1: the address + balances come from the backend; spending needs
 * the controller key (mobile / air-gap), which is phase 2.
 *
 * The DID is a PROP, not a text field. The backend serves only the caller's own
 * wallet (`caller_did == path_did`, PhoenixKey-Database#116), so a box inviting
 * you to type any DID could only ever produce a 401. The host passes the DID its
 * session already holds; signed out, there is nothing to resolve.
 */
type Props = {
  /** DID of the signed-in user, supplied by the host session. */
  did?: string | null;
};

export function PhoenixCustodyPanel({ did }: Props) {
  const { t } = useTranslation("wallet");
  const sessionDid = did?.trim() ?? "";
  const [custody, setCustody] = useState<CustodyView | null>(null);
  const [anchorName, setAnchorName] = useState<string | null>(null);
  const [vault, setVault] = useState<WakemeVaultRead | null>(null);
  const vaultRun = useRef(0);
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState(false);

  const resolve = async () => {
    if (!sessionDid) return;
    setBusy(true);
    setCustody(null);
    setVault(null);
    setDenied(false);
    try {
      setAnchorName(anchorAssetNameHex(sessionDid));
      // Not awaited: a slow vault must not hold the wallet back. It never rejects,
      // and an answer to an earlier press is dropped.
      const run = ++vaultRun.current;
      void readWakemeVault(sessionDid).then((read) => {
        if (run === vaultRun.current) setVault(read);
      });
      const all = await getAllWallets(sessionDid);
      const p = all.wallets.find((w) => w.kind === "phoenix") ?? null;
      setCustody(p && readCustodyEntry(p, all.token_status));
    } catch (err) {
      // 401 here means the session expired or belongs to a different DID. Say so
      // in the panel — a toast alone is easy to miss and reads as a generic fault.
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setDenied(true);
      }
      toastApiError(err);
    } finally {
      setBusy(false);
    }
  };

  // `fixed` is the only address a phoenix entry carries — no active/stake.
  // Normally the custody script, but it comes from the backend's per-user
  // address field and is shown as-is, not checked (Feat §3). When `fixed` is
  // the custody address the backend derives for the DID, the entry's balance
  // is NOT this address alone: the backend also counts the enterprise address
  // with the same payment part, so an explorer lookup of `fixed` can show less
  // than the panel.
  // The old `addresses.custody ?? addresses.fixed` fallback read a field the
  // backend never sends; only the fallback kept it working.
  const custodyAddress = custody?.address ?? null;
  /**
   * Which network this custody address is on, read off the address itself.
   *
   * Nothing else on this screen knows: the address arrives from the backend and
   * this panel takes no network prop. The bech32 prefix is the answer and it is
   * carried by the value itself — `addr_test1…` cannot be a mainnet address — so
   * reading it here needs no new plumbing and cannot drift from the address it
   * describes. The balance card needs it because a testnet balance must not be
   * priced in real money; before this, a custody wallet on preprod had its test
   * ADA converted at the mainnet rate.
   *
   * Unresolved reads as testnet, which is the side that declines to price.
   */
  const custodyNetwork: PhoenixNetwork = custodyAddress?.startsWith("addr1") ? 1 : 0;
  const assets = (custody?.balance?.assets ?? []).map(({ unit, quantity }) => ({
    unit,
    policyId: unit,
    assetNameHex: Buffer.from(unit.toUpperCase()).toString("hex"),
    quantity,
    // Known by the backend's own field, not by a name on chain:
    // 10^6 OILDROP = 1 LAMP, 10^9 ringdrop = 1 RING.
    decimals: unit === "lamp" ? (6 as const) : (9 as const),
  }));

  return (
    <div className="space-y-4">
      <div className="rounded-brand border border-border-soft bg-bg1 p-5 space-y-3">
        <p className="text-sm text-text-dim">{t("phoenix_intro")}</p>

        {sessionDid ? (
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs text-text-hint">{t("phoenix_session_did")}</span>
              <CopyBtn value={sessionDid} />
            </div>
            <p className="mono text-xs text-text-dim break-all">{sessionDid}</p>
          </div>
        ) : (
          <p className="text-xs text-amber-brand">{t("phoenix_needs_session")}</p>
        )}

        <details className="text-xs text-text-hint">
          <summary className="cursor-pointer hover:text-text-dim">{t("did_help")}</summary>
          <p className="mt-1 text-text-dim">{t("did_help_body")}</p>
        </details>
        <button
          type="button"
          disabled={busy || !sessionDid}
          onClick={resolve}
          className="w-full p-2.5 rounded-brand border border-border-soft bg-bg1 hover:bg-bg2 text-sm disabled:opacity-50"
        >
          {busy ? t("loading") : t("resolve_custody")}
        </button>
      </div>

      {denied && (
        <p className="text-xs text-amber-brand px-1">{t("phoenix_unauthorized")}</p>
      )}

      {anchorName && (
        <div className="rounded-brand border border-border-soft bg-bg1 p-4">
          <div className="flex items-center justify-between mb-1">
            <p className="mono text-xs uppercase tracking-wider text-text-hint">
              {t("anchor_name")}
            </p>
            <CopyBtn value={anchorName} />
          </div>
          <p className="mono text-xs text-text-dim break-all">{anchorName}</p>
        </div>
      )}

      {custody ? (
        <>
          {custodyAddress && (
            <p className="text-xs text-amber-brand px-1">{t("custody_verify_note")}</p>
          )}
          {/* Without the address the network is unknown, so a balance would be
              labelled as test money whether it is or not: nothing is shown. */}
          {custodyAddress && custody.balance ? (
            <BalanceView
              lovelace={custody.balance.lovelace}
              assets={assets}
              network={custodyNetwork}
              address={custodyAddress}
              showReceive
            />
          ) : (
            <p role="alert" className="text-xs text-amber-brand px-1">
              {custodyAddress ? t("custody_balance_unread") : t("custody_address_unread")}
            </p>
          )}
          {custodyAddress && custody.balance && custody.balance.unread.length > 0 && (
            <p role="alert" className="text-xs text-amber-brand px-1">
              {t("custody_tokens_unread", { tokens: custody.balance.unread.join(", ").toUpperCase() })}
            </p>
          )}
          {custodyAddress && custody.balance && custody.balance.notMinted.length > 0 && (
            <p className="text-xs text-text-hint px-1">
              {t("custody_tokens_not_minted", { tokens: custody.balance.notMinted.join(", ").toUpperCase() })}
            </p>
          )}
          {custodyAddress && !custody.balance && (
            <div className="flex items-center justify-between gap-2 px-1">
              <p className="mono text-xs text-text-dim break-all">{custodyAddress}</p>
              <CopyBtn value={custodyAddress} />
            </div>
          )}
        </>
      ) : (
        anchorName && (
          <p className="text-xs text-text-hint px-1">{t("phoenix_no_backend")}</p>
        )
      )}

      {!denied && vault?.kind === "ready" && (
        <div className="rounded-brand border border-border-soft bg-bg1 p-4 space-y-2">
          <p className="mono text-xs uppercase tracking-wider text-text-hint">{t("vault_title")}</p>
          <dl className="space-y-1 text-sm">
            <div className="flex items-center justify-between">
              <dt className="text-text-dim">{t("vault_locked")}</dt>
              <dd className="mono">{formatAda(vault.locked)} LAMP</dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-text-dim">{t("vault_owned")}</dt>
              <dd className="mono">{formatAda(vault.owned)} LAMP</dd>
            </div>
          </dl>
          {vault.estimated && (
            <p role="alert" className="text-xs text-amber-brand">{t("vault_estimated")}</p>
          )}
          <p className="text-xs text-text-hint">{t("vault_note")}</p>
        </div>
      )}
      {!denied && vault?.kind === "unread" && (
        <p role="alert" className="text-xs text-amber-brand px-1">
          {t("vault_unread")}
        </p>
      )}

      {sessionDid && <ImportedWalletsPanel did={sessionDid} />}
    </div>
  );
}
