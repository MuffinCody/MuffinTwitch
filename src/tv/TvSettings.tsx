import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { t } from "../lib/i18n";
import { useSettings, type Settings } from "../lib/settings";
import { focusFirst } from "./focus";
import { logout, useTvAuth } from "./auth";
import { chatChoices, choiceLabel, cycleChoice, onOff, type Choice } from "./chatOptions";

/** Einstellungen am Fernseher: jede Zeile schaltet mit OK zum nächsten Wert */
export function TvSettings({ onLogin }: { onLogin(): void }) {
  const s = useSettings();
  const auth = useTvAuth();
  const [version, setVersion] = useState("");

  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
    requestAnimationFrame(() => focusFirst());
  }, []);

  const choices: Choice<keyof Settings>[] = [
    {
      key: "language",
      label: t("Sprache"),
      values: [
        { value: "de", label: "Deutsch" },
        { value: "en", label: "English" },
      ],
    },
    {
      key: "defaultQuality",
      label: t("Startqualität"),
      values: [
        { value: "source", label: t("Beste (Source)") },
        { value: "auto", label: t("Automatisch") },
      ],
    },
    { key: "lowLatency", label: t("Niedrige Latenz"), values: onOff() },
    ...chatChoices(s),
  ] as Choice<keyof Settings>[];

  return (
    <div className="tv-page tv-settings">
      <h1 className="tv-page-title">{t("Einstellungen")}</h1>
      <div className="tv-settings-list">
        <button className="tv-setting" data-tv tabIndex={0} onClick={() => (auth?.logged_in ? logout() : onLogin())}>
          <span>{auth?.logged_in ? t("Abmelden ({name})", { name: auth.login ?? "" }) : t("Bei Twitch anmelden")}</span>
          <span className="tv-setting-value">{auth?.logged_in ? t("Angemeldet") : t("Nicht angemeldet")}</span>
        </button>
        {choices.map((c, i) => (
          <button key={c.key} className="tv-setting" data-tv data-tv-autofocus={i === 0 ? "" : undefined} tabIndex={0} onClick={() => cycleChoice(c, s)}>
            <span>{c.label}</span>
            <span className="tv-setting-value">{choiceLabel(c, s)}</span>
          </button>
        ))}
      </div>
      <div className="tv-settings-foot">
        MuffinTwitch {version} · {t("Inoffizielles Fanprojekt, nicht von Twitch")}
      </div>
    </div>
  );
}
