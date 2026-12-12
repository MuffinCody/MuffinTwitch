import { useEffect, useRef, useState } from "react";
import { twitchApi, type HelixGame, type HelixStream } from "../lib/api";
import { currentLang, t } from "../lib/i18n";
import { StreamCard } from "./TvCards";
import { focusFirst } from "./focus";

/** Streams einer Kategorie als Raster */
export function TvGame({ game, onOpen }: { game: HelixGame; onOpen(s: HelixStream, list: HelixStream[]): void }) {
  const [streams, setStreams] = useState<HelixStream[] | null>(null);

  useEffect(() => {
    const lang = currentLang() === "en" ? "en" : "de";
    twitchApi
      .streamsByGame(game.id, lang, 40)
      .then(setStreams)
      .catch(() => setStreams([]));
  }, [game.id]);

  useEffect(() => {
    if (streams?.length) requestAnimationFrame(() => focusFirst());
  }, [streams]);

  return (
    <div className="tv-page">
      <h1 className="tv-page-title">{game.name}</h1>
      {!streams && <div className="tv-empty">{t("Lädt …")}</div>}
      {streams?.length === 0 && <div className="tv-empty">{t("Gerade niemand live.")}</div>}
      <div className="tv-grid">
        {streams?.map((s, i) => (
          <StreamCard key={s.user_login} stream={s} onOpen={(x) => onOpen(x, streams)} autoFocus={i === 0} />
        ))}
      </div>
    </div>
  );
}

/** Kanalsuche: Eingabefeld (öffnet die Bildschirmtastatur) und Treffer */
export function TvSearch({ onOpen }: { onOpen(s: HelixStream, list: HelixStream[]): void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<HelixStream[]>([]);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const found = await twitchApi.searchChannels(query, 12);
        const live = found.filter((c) => c.is_live).map((c) => c.broadcaster_login);
        // Für Vorschaubild und Zuschauerzahl die Live-Daten nachladen
        const streams = live.length ? await twitchApi.streamsByLogin(live) : [];
        setResults(streams.sort((a, b) => b.viewer_count - a.viewer_count));
      } catch {
        setResults([]);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [q]);

  return (
    <div className="tv-page">
      <input
        ref={input}
        className="tv-search"
        data-tv
        tabIndex={0}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t("Kanal suchen")}
        enterKeyHint="search"
      />
      {q.trim().length >= 2 && results.length === 0 && <div className="tv-empty">{t("Kein Kanal live gefunden.")}</div>}
      <div className="tv-grid">
        {results.map((s) => (
          <StreamCard key={s.user_login} stream={s} onOpen={(x) => onOpen(x, results)} />
        ))}
      </div>
    </div>
  );
}
