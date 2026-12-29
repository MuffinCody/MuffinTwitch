import type { Partner } from "../lib/api";
import { locale, t } from "../lib/i18n";
import { Icon } from "./Icon";

export interface TogetherActions {
  /** Offene Kanäle (Partner darunter brauchen kein ＋) */
  open: string[];
  /** Wie viele Streams passen noch in den Multiview */
  free: number;
  /** Zu diesem Kanal wechseln */
  onGo(login: string): void;
  /** Kanäle zum Multiview hinzufügen */
  onAdd(logins: string[]): void;
}

interface Props extends TogetherActions {
  partners: Partner[];
  sharedChat?: boolean;
  /** Nur Profilbilder (kleine Kacheln) */
  compact?: boolean;
  className?: string;
}

function describe(p: Partner, isOpen: boolean) {
  if (!p.live) return t("{name} ist offline", { name: p.display_name });
  const about = [p.display_name, p.game, t("{n} Zuschauer", { n: p.viewers.toLocaleString(locale()) })].filter(Boolean).join(" · ");
  return `${about}\n${isOpen ? t("Schon offen – Klick wählt den Stream aus") : t("Klick: zu diesem Kanal wechseln")}`;
}

/** Stream Together: alle Partner mit Wechseln, Hinzufügen und „alle im Multiview“. */
export function TogetherBar({ partners, sharedChat, compact, className, open, free, onGo, onAdd }: Props) {
  const addable = partners.filter((p) => p.live && !open.includes(p.login)).map((p) => p.login);
  return (
    <div className={`together ${compact ? "compact" : ""} ${className ?? ""}`}>
      <span
        className="together-label"
        title={sharedChat ? t("Der Chat ist geteilt: Nachrichten aus den Partnerkanälen erscheinen hier mit deren Profilbild") : undefined}
      >
        {sharedChat ? t("Gemeinsam mit (Chat geteilt)") : t("Gemeinsam mit")}
      </span>
      {partners.map((p) => {
        const isOpen = open.includes(p.login);
        return (
          <span key={p.id} className={`together-chip ${p.live ? "" : "offline"} ${isOpen ? "open" : ""}`}>
            <button className="together-go" title={describe(p, isOpen)} onClick={() => onGo(p.login)}>
              <img src={p.profile_image_url} alt={p.display_name} />
              <span className="together-name">{p.display_name}</span>
            </button>
            {p.live && !isOpen && (
              <button
                className="together-add"
                disabled={free < 1}
                title={free < 1 ? t("Der Multiview ist voll") : t("{name} zum Multiview hinzufügen", { name: p.display_name })}
                onClick={() => onAdd([p.login])}
              >
                +
              </button>
            )}
          </span>
        );
      })}
      {addable.length > 0 && (
        <button
          className="together-all"
          disabled={free < 1}
          title={free < 1 ? t("Der Multiview ist voll") : t("Alle laufenden Streams der Gruppe nebeneinander ansehen")}
          onClick={() => onAdd(addable)}
        >
          <Icon name="multiview" size={13} />
          {t("Multiview")}
        </button>
      )}
    </div>
  );
}
