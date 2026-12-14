import { useTranslation } from "react-i18next";

/**
 * What Send, Staking and Governance show on mainnet while the host has not
 * turned mainnet spending on (`setMainnetSpending` in `mainnetGate.ts`).
 *
 * It replaces the whole screen rather than disabling one button: every screen
 * past it (review, confirm) exists to ask for a signature, and a form that can
 * be filled in but never sent teaches the person to look for the way around.
 */
export function MainnetBlocked() {
  const { t } = useTranslation("wallet");
  return (
    <div className="rounded-brand border border-border-soft bg-bg1 p-5">
      <p role="alert" data-testid="mainnet-blocked" className="text-sm text-text-dim">
        {t("mainnet_spending_blocked")}
      </p>
    </div>
  );
}
