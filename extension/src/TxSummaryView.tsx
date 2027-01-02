import { useTranslation } from "react-i18next";
import { mintConfirmKey, unconfirmedForeignActions, type TxSummary } from "../../src/lib/cardano/txSummary";
import { swapPriceFromSummary } from "../../src/lib/cardano/swapPrice";
import { assetNameOnly, formatAda, slotTime } from "../../src/lib/cardano/provider";
import type { PhoenixNetwork } from "../../src/lib/cardano/address";

/**
 * One token: amount, name, and the policy id in full. The website chose the
 * name, and a short form of the policy id can be matched by trying scripts: its
 * 12 characters are 48 bits. An empty asset name is a valid Cardano name, and
 * `assetNameOnly` returns it as "", so it is labelled as having no name.
 */
function AssetAmount({
  asset,
  amount,
  plus = false,
}: {
  asset: { policyId: string; assetNameHex: string };
  amount: bigint;
  plus?: boolean;
}) {
  const { t } = useTranslation("wallet");
  const name = asset.assetNameHex === "" ? t("cip30_asset_no_name") : assetNameOnly(asset.assetNameHex);
  return (
    <>
      {`${plus ? " + " : ""}${amount.toString()} ${name} · `}
      <span className="mono approve-addr">{asset.policyId}</span>
    </>
  );
}

/**
 * What a website's transaction does to this wallet, as the approval window
 * shows it.
 *
 * Kept apart from `approve.tsx` for one reason: that file renders itself the
 * moment it is imported, and reaching its decide screen needs an unlocked vault,
 * a `chrome.runtime` port and the network. None of that is what this block
 * promises. What it promises — every token that moves is named together with
 * its policy id, every recipient that is not this wallet is printed in full
 * with its amount — is checked on a rendered screen in
 * `TxSummaryView.test.tsx`. The transaction here was built by the website, so
 * the website also chose every name this block prints; a name with no policy
 * id beside it is whatever the website wanted it to say.
 */
export function TxSummaryView({
  summary,
  network,
  confirmed = new Set<string>(),
  onConfirm,
  locks = true,
}: {
  summary: TxSummary;
  /** The account's network: a slot is a different moment on each. */
  network: PhoenixNetwork;
  /**
   * Whether this screen is about to put a signature on the transaction. False
   * for `submitTx`: nothing is signed there, so the per-withdrawal boxes and
   * the "signing stays locked" note would describe a lock that does not exist.
   * The list itself is still shown.
   */
  locks?: boolean;
  /**
   * The entries the person has confirmed: foreign withdrawals by reward account
   * (hex), created tokens by `mintConfirmKey(unit)`.
   */
  confirmed?: ReadonlySet<string>;
  /**
   * Record one confirmation, under the same key as `confirmed`. Absent: the
   * boxes are shown but cannot be ticked, so a screen that forgets to wire this
   * can never unlock signing.
   */
  onConfirm?: (key: string, checked: boolean) => void;
}) {
  const { t, i18n } = useTranslation("wallet");
  const expires = summary.expiresAtSlot === null ? null : slotTime(network, summary.expiresAtSlot);
  const starts = summary.validFromSlot === null ? null : slotTime(network, summary.validFromSlot);
  const when = (d: Date) => d.toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  const awaiting = unconfirmedForeignActions(summary, confirmed);
  const swapPrice = swapPriceFromSummary(summary);
  return (
    <div className="approve-summary">
      <p className="approve-heading">{t("cip30_leaves_wallet")}</p>
      <ul>
        {summary.net.length === 0 && <li>{t("cip30_nothing_leaves")}</li>}
        {summary.net.map((n) => (
          <li key={n.unit || "ada"}>
            {n.unit === "" ? (
              `${formatAda(n.amount < BigInt(0) ? -n.amount : n.amount)} ADA`
            ) : (
              <AssetAmount asset={n} amount={n.amount < BigInt(0) ? -n.amount : n.amount} />
            )}
            {n.amount < BigInt(0) && ` ${t("cip30_incoming")}`}
          </li>
        ))}
      </ul>
      <p className="approve-note">
        {t("cip30_fee")}: {formatAda(summary.fee)} ADA
      </p>
      {/* How long the signed bytes stay usable. Without an expiry the site can
          keep them and send them much later, so that is said too — on a screen
          that signs; one that only sends has nothing left to hold back. */}
      {expires && (
        <p className="approve-note" data-testid="tx-expiry">
          {t("cip30_expires", { time: when(expires) })}
        </p>
      )}
      {!expires && locks && (
        <p className="approve-note" data-testid="tx-no-expiry">
          {t("cip30_no_expiry")}
        </p>
      )}
      {starts && starts.getTime() > Date.now() && (
        <p className="approve-note" data-testid="tx-starts">
          {t("cip30_starts", { time: when(starts) })}
        </p>
      )}
      {/* A trade with a contract: the wallet cannot vouch for the price, and
          silence would read as a pass. */}
      {swapPrice === "unchecked" && (
        <p className="approve-note" data-testid="swap-price-unchecked">
          {t("cip30_swap_unchecked")}
        </p>
      )}
      {summary.withdrawalLovelace > BigInt(0) && (
        <p className="approve-note">
          {t("cip30_withdrawal")}: {formatAda(summary.withdrawalLovelace)} ADA
        </p>
      )}
      {/* The transaction spends inputs that are not this wallet's: a script
          (Plutus or native, possibly supplied by a reference input) may be
          what this signature unlocks, and their value is not in the amount
          above. One block, not two: `ownInputs < totalInputs` and
          `foreignInputs > 0` are the same fact (`foreignInputs` is the count
          of inputs this wallet does not hold), and the old pair printed it
          twice red on every contract swap or claim. Shown, not refused — a
          drip-pot claim is this shape. The short line is the fact; the
          contract explanation rides under it as a grey note. */}
      {summary.foreignInputs > 0 && (
        <>
          <p className="approve-error" data-testid="foreign-inputs">
            {t("cip30_foreign_inputs", { n: summary.foreignInputs })}
          </p>
          <p className="approve-note" data-testid="foreign-inputs-note">
            {t("cip30_foreign_inputs_note")}
          </p>
        </>
      )}
      {/* Each of them by name, and whether a Plutus script runs for it. */}
      {summary.foreignInputList.length > 0 && (
        <>
          <p className="approve-heading">{t("cip30_foreign_inputs_heading")}</p>
          <ul data-testid="foreign-input-list">
            {summary.foreignInputList.map((f) => (
              <li key={`${f.txId}#${f.index}`}>
                <span className="mono approve-addr">{`${f.txId}#${f.index}`}</span>
                <span className="approve-note">
                  {/* The redeemers come from the page, outside what is
                      signed. "No redeemer" is a fact only when the body
                      commits to no script data; otherwise the page can add
                      one after the signature. */}
                  {f.redeemer
                    ? t("cip30_input_redeemer")
                    : summary.scriptDataCommitted
                      ? t("cip30_input_redeemer_unknown")
                      : t("cip30_input_no_redeemer")}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {summary.toOthers.length > 0 && (
        <>
          <p className="approve-heading">{t("cip30_paying")}</p>
          <ul>
            {summary.toOthers.map((r, i) => (
              <li key={i} className="approve-payout">
                {/* Amount first: an address with no number beside it is a
                    line people skim past, and the number is the decision. */}
                <b>{formatAda(r.lovelace)} ADA</b>
                {r.assets.map((a) => (
                  <b key={a.unit}>
                    <AssetAmount asset={a} amount={a.amount} plus />
                  </b>
                ))}
                <span className="mono approve-addr">{r.address}</span>
                {r.datum && <span className="approve-note">{t("cip30_output_datum")}</span>}
                {r.ownKeyNoStake && <span className="approve-error">{t("cip30_output_own_key_no_stake")}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {/* Change under a datum: counted as coming back above, because the
          wallet sees and can spend it, and still listed here so the datum on
          it is not hidden. */}
      {summary.toSelfWithDatum.length > 0 && (
        <>
          <p className="approve-heading">{t("cip30_to_self_with_datum")}</p>
          <ul>
            {summary.toSelfWithDatum.map((r, i) => (
              <li key={i} className="approve-payout">
                <b>{formatAda(r.lovelace)} ADA</b>
                {r.assets.map((a) => (
                  <b key={a.unit}>
                    <AssetAmount asset={a} amount={a.amount} plus />
                  </b>
                ))}
                <span className="mono approve-addr">{r.address}</span>
                <span className="approve-note">{t("cip30_output_datum")}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {summary.burns.length > 0 && (
        <>
          <p className="approve-heading">{t("cip30_burns")}</p>
          <ul>
            {summary.burns.map((b) => (
              <li key={b.unit}>
                <AssetAmount asset={b} amount={b.amount} />
              </li>
            ))}
          </ul>
        </>
      )}
      {summary.collateral && (
        <>
          <p className="approve-error">
            {t("cip30_collateral_risk", { ada: formatAda(summary.collateral.riskLovelace) })}
          </p>
          <p className="approve-note">{t("cip30_collateral_explain")}</p>
        </>
      )}
      {/* "Your staking rewards" only for this wallet's own reward account; a
          withdrawal from another account is someone else's money and says so. */}
      {summary.withdrawals - summary.foreignWithdrawals > 0 && (
        <p className="approve-error">{t("cip30_extra_actions")}</p>
      )}
      {summary.foreignWithdrawals > 0 && <p className="approve-error">{t("cip30_foreign_withdrawal")}</p>}
      {/* Every withdrawal that is not this wallet's, one by one, each with its
          own box. Signing stays locked until every box is ticked: a script
          account runs its script for the withdrawal, and a contract can count
          that run as a vote carried by this signature. */}
      {summary.foreignWithdrawalList.length > 0 && (
        <>
          <p className="approve-heading">{t("cip30_foreign_actions_heading")}</p>
          <ul data-testid="foreign-withdrawal-list">
            {summary.foreignWithdrawalList.map((w) => (
              <li key={w.rewardAccountHex} className="approve-payout">
                <b>{formatAda(w.lovelace)} ADA</b>
                <span className="mono approve-addr">{w.stakeAddress}</span>
                <span className="approve-note">
                  {w.credential === "script" ? t("cip30_withdrawal_script") : t("cip30_withdrawal_key")}
                </span>
                {w.redeemer && <span className="approve-error">{t("cip30_withdrawal_redeemer")}</span>}
                {!w.redeemer && w.credential === "script" && summary.scriptDataCommitted && (
                  <span className="approve-error">{t("cip30_withdrawal_redeemer_unknown")}</span>
                )}
                {locks && (
                <label>
                  <input
                    type="checkbox"
                    data-testid={`confirm-${w.rewardAccountHex}`}
                    checked={confirmed.has(w.rewardAccountHex)}
                    disabled={!onConfirm}
                    onChange={(e) => onConfirm?.(w.rewardAccountHex, e.currentTarget.checked)}
                  />
                  {t("cip30_withdrawal_confirm")}
                </label>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {/* Every token the transaction creates, one by one — by unit, not by
          policy — each with its own box. The policy counts this signature as
          its yes; this wallet cannot read what the policy checks or what the
          token stands for, so the person decides each unit. */}
      {summary.foreignMintList.length > 0 && (
        <>
          <p className="approve-heading">{t("cip30_mints_heading")}</p>
          <p className="approve-note">{t("cip30_mints_note")}</p>
          <ul data-testid="foreign-mint-list">
            {summary.foreignMintList.map((m) => (
              <li key={m.unit} className="approve-payout">
                <b>
                  <AssetAmount asset={m} amount={m.quantity} />
                </b>
                {m.script && <span className="approve-error">{t("cip30_mint_script")}</span>}
                {/* No mint redeemer in this request, but the body commits to
                    script data: the page can attach one after signing, as for
                    a withdrawal above. */}
                {!m.script && summary.scriptDataCommitted && (
                  <span className="approve-error">{t("cip30_mint_redeemer_unknown")}</span>
                )}
                {locks && (
                <label>
                  <input
                    type="checkbox"
                    data-testid={`confirm-mint-${m.unit}`}
                    checked={confirmed.has(mintConfirmKey(m.unit))}
                    disabled={!onConfirm}
                    onChange={(e) => onConfirm?.(mintConfirmKey(m.unit), e.currentTarget.checked)}
                  />
                  {t("cip30_mint_confirm")}
                </label>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {/* What goes on chain beside the payment, in a box of its own: it can be
          16 KB of the site's words and must not push the rest off the screen. */}
      {summary.attachedData && !summary.attachedData.readable && (
        <p className="approve-error" data-testid="attached-unreadable">
          {t("cip30_attached_unreadable")}
        </p>
      )}
      {summary.attachedData?.readable && (
        <>
          <p className="approve-heading">{t("cip30_attached_heading", { n: summary.attachedData.bytes })}</p>
          {summary.attachedData.entries.length > 0 && (
            <pre className="mono approve-sign-data approve-sign-data-scroll" data-testid="attached-data">
              {summary.attachedData.entries.map((e) => `${e.label}: ${e.value}`).join("\n")}
            </pre>
          )}
          {summary.attachedData.scripts && <p className="approve-note">{t("cip30_attached_scripts")}</p>}
        </>
      )}
      {locks && awaiting.length > 0 && (
        <p className="approve-error" role="alert" data-testid="sign-locked">
          {t("cip30_sign_locked")}
        </p>
      )}
    </div>
  );
}
