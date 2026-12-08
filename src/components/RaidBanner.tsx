import { dismissRaid, useRaid } from "../lib/raids";
import { useT, locale } from "../lib/i18n";

/** Hinweis im Player, wenn dieser Kanal gerade jemanden raidet – mit „Mit raiden“. */
export function RaidBanner({ login, name, onRaidAlong }: { login: string; name: string; onRaidAlong(to: string): void }) {
  const t = useT();
  const raid = useRaid(login);
  if (!raid) return null;
  return (
    <div className="raid-banner" onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      {raid.toAvatar && <img src={raid.toAvatar} alt="" />}
      <div className="raid-text">
        <b>
          {raid.started
            ? t("{from} hat {to} geraidet", { from: name, to: raid.toName })
            : t("{from} raidet {to}", { from: name, to: raid.toName })}
        </b>
        <span className="muted small">{t("mit {n} Zuschauern", { n: raid.viewers.toLocaleString(locale()) })}</span>
      </div>
      <button className="primary" onClick={() => onRaidAlong(raid.to)}>
        🚀 {t("Mit raiden")}
      </button>
      <button onClick={() => dismissRaid(raid)}>{t("Hierbleiben")}</button>
    </div>
  );
}
