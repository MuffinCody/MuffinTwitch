import { useEffect, useRef, useState } from "react";
import { thumb, twitchApi, type HelixGame, type HelixStream } from "../lib/api";
import { createPlayer, type PlayerHandle } from "../lib/player";
import { currentLang, t } from "../lib/i18n";
import { getSettings, useSettings } from "../lib/settings";
import { Icon } from "../components/Icon";
import { GameCard, StreamCard, viewers } from "./TvCards";
import { focusFirst } from "./focus";
import { TvFollowing } from "./TvFollowing";

interface Props {
  /** Liegt die Startseite gerade oben? (sonst Vorschau anhalten) */
  active: boolean;
  onOpen(s: HelixStream, list: HelixStream[]): void;
  onGame(g: HelixGame): void;
  onSearch(): void;
  onSettings(): void;
}

/** Wie lange eine Karte fokussiert sein muss, bis die Live-Vorschau startet */
const PREVIEW_DELAY_MS = 1200;

/** Zuletzt geschaute Kanäle (neueste zuerst), ohne Favoriten */
function recentLogins(): string[] {
  const s = getSettings();
  return Object.entries(s.watchStats)
    .filter(([login]) => !s.favorites.includes(login))
    .sort((a, b) => b[1].last - a[1].last)
    .slice(0, 20)
    .map(([login]) => login);
}

export function TvHome({ active, onOpen, onGame, onSearch, onSettings }: Props) {
  const settings = useSettings();
  /** Reiter der Seitenleiste: Startseite oder gefolgte Kanäle */
  const [tab, setTab] = useState<"home" | "following">("home");
  const [popular, setPopular] = useState<HelixStream[] | null>(null);
  const [favs, setFavs] = useState<HelixStream[]>([]);
  const [recent, setRecent] = useState<HelixStream[]>([]);
  const [games, setGames] = useState<HelixGame[]>([]);
  const [hero, setHero] = useState<HelixStream | null>(null);
  const [error, setError] = useState(false);
  /** Favoriten/Verlauf abgefragt (oder nichts abzufragen) */
  const [personalDone, setPersonalDone] = useState(false);
  const focused = useRef(false);

  // Beliebte Streams und Kategorien (in der Sprache der Oberfläche)
  useEffect(() => {
    const lang = settings.language === "en" ? "EN" : "DE";
    Promise.all([twitchApi.topStreams(lang, 20), twitchApi.topGames(20)])
      .then(([s, g]) => {
        setPopular(s);
        setGames(g);
      })
      .catch(() => setError(true));
  }, [settings.language]);

  // Favoriten und Verlauf: wer davon ist gerade live? Beim Zurückkehren neu laden
  useEffect(() => {
    if (!active) return;
    const fav = getSettings().favorites;
    const rec = recentLogins();
    const all = [...new Set([...fav, ...rec])];
    if (!all.length) {
      setPersonalDone(true);
      return;
    }
    twitchApi
      .streamsByLogin(all)
      .then((live) => {
        const by = new Map(live.map((s) => [s.user_login.toLowerCase(), s]));
        setFavs(fav.map((l) => by.get(l.toLowerCase())).filter(Boolean) as HelixStream[]);
        setRecent(rec.map((l) => by.get(l.toLowerCase())).filter(Boolean) as HelixStream[]);
      })
      .catch(() => {})
      .finally(() => setPersonalDone(true));
  }, [active, settings.favorites.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const personalRows = [
    { title: t("Favoriten live"), list: favs },
    { title: t("Zuletzt gesehen"), list: recent },
  ].filter((r) => r.list.length > 0);
  const popularTitle = currentLang() === "en" ? t("Beliebt gerade") : t("Beliebt in Deutschland");
  const rows = [...personalRows, { title: popularTitle, list: popular ?? [] }].filter((r) => r.list.length > 0);
  /** Startfokus: erste Karte der ersten Reihe (ohne Favoriten/Verlauf sind das die Kategorien) */
  const gamesFirst = personalRows.length === 0;

  const streamRow = (r: { title: string; list: HelixStream[] }, first: boolean) => (
    <section key={r.title}>
      <h2 className="tv-row-title">{r.title}</h2>
      <div className="tv-row">
        {r.list.map((s, i) => (
          <StreamCard
            key={s.user_login}
            stream={s}
            onOpen={(x) => onOpen(x, r.list)}
            onFocus={setHero}
            autoFocus={first && i === 0}
          />
        ))}
      </div>
    </section>
  );

  // Erst wenn alle Reihen da sind einmal fokussieren, sonst springt der Startfokus.
  // Vorschau direkt setzen: Ohne Fokus im WebView (Fire TV beim Start) kommt kein focus-Ereignis.
  useEffect(() => {
    if (focused.current || !popular?.length || !personalDone) return;
    focused.current = true;
    setHero(rows[0]?.list[0] ?? null);
    requestAnimationFrame(() => focusFirst());
  }, [popular, personalDone]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="tv-home">
      <nav className="tv-rail">
        <button
          className={`tv-rail-btn ${tab === "home" ? "active" : ""}`}
          data-tv
          tabIndex={0}
          aria-label={t("Startseite")}
          onClick={() => setTab("home")}
        >
          <Icon name="tv" />
        </button>
        <button
          className={`tv-rail-btn ${tab === "following" ? "active" : ""}`}
          data-tv
          tabIndex={0}
          aria-label={t("Gefolgt")}
          onClick={() => setTab("following")}
        >
          <Icon name="heart" />
        </button>
        <button className="tv-rail-btn" data-tv tabIndex={0} aria-label={t("Suchen")} onClick={onSearch}>
          <Icon name="search" />
        </button>
        <button className="tv-rail-btn" data-tv tabIndex={0} aria-label={t("Einstellungen")} onClick={onSettings}>
          <Icon name="settings" />
        </button>
      </nav>

      {tab === "following" ? (
        <main className="tv-main">
          <TvFollowing active={active} onOpen={onOpen} />
        </main>
      ) : (
        <main className="tv-main">
          <section className="tv-hero">
            {hero && (
              <>
                <HeroPreview stream={hero} active={active} />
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
          {!popular && !error && <div className="tv-empty">{t("Lädt …")}</div>}

          <div className="tv-rows">
            {personalRows.map((r, i) => streamRow(r, i === 0))}

            {!!games.length && (
              <section>
                <h2 className="tv-row-title">{t("Kategorien")}</h2>
                <div className="tv-row">
                  {games.map((g, i) => (
                    <GameCard key={g.id} game={g} onOpen={onGame} autoFocus={gamesFirst && i === 0} />
                  ))}
                </div>
              </section>
            )}

            {!!popular?.length && streamRow({ title: popularTitle, list: popular }, false)}
          </div>
        </main>
      )}
    </div>
  );
}

/**
 * Großes Vorschaubild oben. Bleibt der Fokus kurz auf einer Karte, läuft dort
 * der Stream stumm in niedriger Qualität (schont den Fire TV Stick).
 */
function HeroPreview({ stream, active }: { stream: HelixStream; active: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const login = stream.user_login;

  useEffect(() => {
    setPlaying(false);
    const video = videoRef.current;
    if (!active || !video) return;
    let handle: PlayerHandle | null = null;
    let cancelled = false;
    let chosen = "";
    // Niedrigste echte Videoqualität (Stufen sind absteigend sortiert, „Nur Audio“ hat keine Höhe).
    // Nach Werbung kommt eine neue Stufenliste: dann neu wählen, sonst nicht
    // (setQuality meldet die Stufen erneut über onLevels).
    const lower = () => {
      if (!handle) return;
      const list = handle.levels().filter((l) => l.index >= 0 && parseInt(l.label) > 0);
      const lowest = list[list.length - 1];
      const key = lowest && `${lowest.index}:${lowest.label}:${list.length}`;
      if (!lowest || key === chosen) return;
      chosen = key;
      handle.setQuality(lowest.index);
    };
    const timer = window.setTimeout(() => {
      video.muted = true;
      createPlayer(video, login, {
        lowLatency: true,
        preferSource: false,
        onStatus: (s) => !cancelled && setPlaying(s.kind === "playing"),
        onLevels: () => lower(),
        cancelled: () => cancelled,
      })
        .then((h) => {
          if (cancelled) h.destroy();
          else {
            handle = h;
            lower();
          }
        })
        .catch(() => {});
    }, PREVIEW_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      handle?.destroy();
    };
  }, [login, active]);

  return (
    <div className="tv-hero-media">
      <img className="tv-hero-img" src={thumb(stream.thumbnail_url, 640, 360)} alt="" />
      <video ref={videoRef} className={playing ? "tv-hero-video show" : "tv-hero-video"} muted playsInline autoPlay />
    </div>
  );
}
