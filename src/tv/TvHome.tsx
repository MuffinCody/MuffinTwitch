import { useEffect, useState } from "react";
import { thumb, twitchApi, type HelixGame, type HelixStream } from "../lib/api";
import { currentLang, t } from "../lib/i18n";
import { Icon } from "../components/Icon";
import { GameCard, StreamCard, viewers } from "./TvCards";
import { focusFirst } from "./focus";

interface Props {
  onOpen(s: HelixStream): void;
  onGame(g: HelixGame): void;
  onSearch(): void;
}

export function TvHome({ onOpen, onGame, onSearch }: Props) {
  const [streams, setStreams] = useState<HelixStream[] | null>(null);
  const [games, setGames] = useState<HelixGame[]>([]);
  const [hero, setHero] = useState<HelixStream | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const lang = currentLang() === "en" ? "EN" : "DE";
    Promise.all([twitchApi.topStreams(lang, 20), twitchApi.topGames(20)])
      .then(([s, g]) => {
        setStreams(s);
        setGames(g);
        setHero(s[0] ?? null);
      })
      .catch(() => setError(true));
  }, []);

  // Sobald die Karten da sind: erste Karte fokussieren
  useEffect(() => {
    if (streams?.length) requestAnimationFrame(() => focusFirst());
  }, [streams]);

  return (
    <div className="tv-home">
      <nav className="tv-rail">
        <button className="tv-rail-btn active" data-tv tabIndex={0} aria-label={t("Startseite")}>
          <Icon name="tv" />
        </button>
        <button className="tv-rail-btn" data-tv tabIndex={0} aria-label={t("Suchen")} onClick={onSearch}>
          <Icon name="search" />
        </button>
      </nav>

      <main className="tv-main">
        <section className="tv-hero">
          {hero && (
            <>
              <img className="tv-hero-img" src={thumb(hero.thumbnail_url, 640, 360)} alt="" />
              <div className="tv-hero-text">
                <div className="tv-hero-name">{hero.user_name}</div>
                <div className="tv-hero-meta">
                  {hero.game_name} · {t("{n} Zuschauer", { n: viewers(hero.viewer_count) })}
                </div>
                <div className="tv-hero-title">{hero.title}</div>
              </div>
            </>
          )}
        </section>

        {error && <div className="tv-empty">{t("Twitch ist gerade nicht erreichbar.")}</div>}
        {!streams && !error && <div className="tv-empty">{t("Lädt …")}</div>}

        {!!streams?.length && (
          <section>
            <h2 className="tv-row-title">{t("Beliebt gerade")}</h2>
            <div className="tv-row">
              {streams.map((s, i) => (
                <StreamCard key={s.user_login} stream={s} onOpen={onOpen} onFocus={setHero} autoFocus={i === 0} />
              ))}
            </div>
          </section>
        )}

        {!!games.length && (
          <section>
            <h2 className="tv-row-title">{t("Kategorien")}</h2>
            <div className="tv-row">
              {games.map((g) => (
                <GameCard key={g.id} game={g} onOpen={onGame} />
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
