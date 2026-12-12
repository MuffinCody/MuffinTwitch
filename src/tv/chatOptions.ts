import { t } from "../lib/i18n";
import { updateSettings, type Settings } from "../lib/settings";

/** Eine Einstellungszeile: OK oder links/rechts schaltet durch die Werte */
export interface Choice<K extends keyof Settings = keyof Settings> {
  key: K;
  label: string;
  values: { value: Settings[K]; label: string }[];
}

export const onOff = () => [
  { value: true, label: t("An") },
  { value: false, label: t("Aus") },
];

/**
 * Chat-Einstellungen am Fernseher. Dieselbe Liste steht in den Einstellungen
 * und im Chat-Menü des Players. Zeilen, die nur für den Chat im Video gelten
 * (Höhe, Position, Hintergrund), erscheinen nur in dieser Ansicht.
 */
export function chatChoices(s: Settings): Choice[] {
  const overlay = s.tvChatMode === "overlay";
  const list: (Choice | false)[] = [
    { key: "tvChat", label: t("Chat"), values: onOff() },
    {
      key: "tvChatMode",
      label: t("Chat-Ansicht"),
      values: [
        { value: "side", label: t("Neben dem Video") },
        { value: "overlay", label: t("Im Video") },
      ],
    },
    {
      key: "tvChatSide",
      label: t("Chat-Seite"),
      values: [
        { value: "right", label: t("Rechts") },
        { value: "left", label: t("Links") },
      ],
    },
    overlay && {
      key: "tvChatVPos",
      label: t("Chat-Position"),
      values: [
        { value: "bottom", label: t("Unten") },
        { value: "top", label: t("Oben") },
      ],
    },
    {
      key: "tvChatWidth",
      label: t("Chat-Breite"),
      values: [
        { value: "s", label: t("Schmal") },
        { value: "m", label: t("Mittel") },
        { value: "l", label: t("Breit") },
      ],
    },
    overlay && {
      key: "tvChatHeight",
      label: t("Chat-Höhe"),
      values: [
        { value: "s", label: t("Niedrig") },
        { value: "m", label: t("Mittel") },
        { value: "l", label: t("Hoch") },
      ],
    },
    {
      key: "tvChatSize",
      label: t("Chat-Schriftgröße"),
      values: [
        { value: "s", label: t("Klein") },
        { value: "m", label: t("Mittel") },
        { value: "l", label: t("Groß") },
      ],
    },
    overlay && {
      key: "tvChatBg",
      label: t("Chat-Hintergrund"),
      values: [
        { value: "none", label: t("Durchsichtig") },
        { value: "light", label: t("Halbdunkel") },
        { value: "dark", label: t("Dunkel") },
      ],
    },
    { key: "showBadges", label: t("Abzeichen im Chat"), values: onOff() },
    { key: "show7tvPaints", label: t("7TV-Namensfarben"), values: onOff() },
  ];
  return list.filter(Boolean) as Choice[];
}

/** Aktuellen Wert als Text */
export function choiceLabel(c: Choice, s: Settings): string {
  return c.values.find((v) => v.value === s[c.key])?.label ?? String(s[c.key]);
}

/** Zum nächsten (dir 1) oder vorherigen (dir -1) Wert schalten */
export function cycleChoice(c: Choice, s: Settings, dir = 1) {
  const i = c.values.findIndex((v) => v.value === s[c.key]);
  const v = c.values[(i + dir + c.values.length) % c.values.length];
  updateSettings({ [c.key]: v.value } as Partial<Settings>);
}
