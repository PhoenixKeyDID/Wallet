"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";

export type AppearanceChoice = "light" | "dark" | "system";

/** The host's record of the chosen look, and the call that changes it. */
export type Appearance = { read: () => AppearanceChoice; choose: (next: AppearanceChoice) => void };

const CHOICES: readonly AppearanceChoice[] = ["light", "dark", "system"];

/** Settings › Appearance: three choices, applied the moment one is picked. */
export function AppearanceCard({ appearance }: { appearance: Appearance }) {
  const { t } = useTranslation("wallet");
  const [choice, setChoice] = useState(appearance.read);
  const names: Record<AppearanceChoice, string> = {
    light: t("popup_appearance_light"),
    dark: t("popup_appearance_dark"),
    system: t("popup_appearance_system"),
  };
  return (
    <section className="pw-card">
      <h2 className="pw-section-title">{t("popup_appearance")}</h2>
      <div className="pw-segments" role="group" aria-label={t("popup_appearance")}>
        {CHOICES.map((c) => (
          <button
            key={c}
            type="button"
            className="pw-segment"
            aria-pressed={c === choice}
            onClick={() => {
              appearance.choose(c);
              setChoice(c);
            }}
          >
            {names[c]}
          </button>
        ))}
      </div>
    </section>
  );
}
