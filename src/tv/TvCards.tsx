import { boxArt, thumb, type HelixGame, type HelixStream } from "../lib/api";
import { locale, t } from "../lib/i18n";

export function viewers(n: number) {
  return new Intl.NumberFormat(locale(), { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

interface StreamCardProps {
  stream: HelixStream;
  onOpen(s: HelixStream): void;
  onFocus?(s: HelixStream): void;
  autoFocus?: boolean;
  /** Läuft gerade im Player (Kanal-Leiste) */
  current?: boolean;
}

export function StreamCard({ stream: s, onOpen, onFocus, autoFocus, current }: StreamCardProps) {
  return (
    <button
      className={current ? "tv-card current" : "tv-card"}
      data-tv
      data-tv-autofocus={autoFocus ? "" : undefined}
      tabIndex={0}
      onClick={() => onOpen(s)}
      onFocus={() => onFocus?.(s)}
    >
      <div className="tv-card-img">
        <img src={thumb(s.thumbnail_url, 440, 248)} alt="" loading="lazy" />
        <span className="tv-live">{t("LIVE")}</span>
        <span className="tv-viewers">{viewers(s.viewer_count)}</span>
      </div>
      <div className="tv-card-text">
        <div className="tv-card-name">{s.user_name}</div>
        <div className="tv-card-sub">{s.game_name || s.title}</div>
      </div>
    </button>
  );
}

export function GameCard({ game: g, onOpen, autoFocus }: { game: HelixGame; onOpen(g: HelixGame): void; autoFocus?: boolean }) {
  return (
    <button className="tv-game" data-tv data-tv-autofocus={autoFocus ? "" : undefined} tabIndex={0} onClick={() => onOpen(g)}>
      <img src={boxArt(g.box_art_url, 144, 192)} alt="" loading="lazy" />
      <div className="tv-game-name">{g.name}</div>
    </button>
  );
}
