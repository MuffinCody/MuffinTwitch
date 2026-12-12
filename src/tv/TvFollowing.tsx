import { useEffect, useState } from "react";
import { twitchApi, type HelixStream, type HelixUser } from "../lib/api";
import { t } from "../lib/i18n";
import { StreamCard } from "./TvCards";
import { TvLogin } from "./TvLogin";
import { useTvAuth } from "./auth";

interface Props {
  /** Reiter gerade sichtbar? Dann beim Öffnen frisch laden */
  active: boolean;
  onOpen(s: HelixStream, list: HelixStream[]): void;
}

/** Offline-Kanal als „Stream“, damit der Player ihn öffnen kann (zeigt dann „offline“ + Chat) */
function offlineStream(u: HelixUser): HelixStream {
  return {
    id: "",
    user_id: u.id,
    user_login: u.login,
    user_name: u.display_name,
    game_id: "",
    game_name: "",
    title: "",
    viewer_count: 0,
    started_at: "",
    thumbnail_url: "",
    type: "",
    language: "",
    tags: [],
  } as unknown as HelixStream;
}

/** Gefolgte Kanäle: oben wer live ist, darunter alle anderen */
export function TvFollowing({ active, onOpen }: Props) {
  const auth = useTvAuth();
  const [live, setLive] = useState<HelixStream[] | null>(null);
  const [all, setAll] = useState<HelixUser[]>([]);
  const [error, setError] = useState(false);
  const loggedIn = !!auth?.logged_in;

  useEffect(() => {
    if (!active || !loggedIn) return;
    setError(false);
    twitchApi
      .followedStreams("")
      .then((s) => setLive([...s].sort((a, b) => b.viewer_count - a.viewer_count)))
      .catch(() => {
        setError(true);
        setLive([]);
      });
    twitchApi
      .followedChannels()
      .then(setAll)
      .catch(() => {});
  }, [active, loggedIn]);

  if (!auth) return <div className="tv-empty">{t("Lädt …")}</div>;
  if (!loggedIn) {
    return (
      <div className="tv-following">
        <h1 className="tv-page-title">{t("Gefolgt")}</h1>
        <p className="tv-following-intro">{t("Melde dich an, um hier deine gefolgten Kanäle zu sehen.")}</p>
        <TvLogin />
      </div>
    );
  }

  const liveLogins = new Set((live ?? []).map((s) => s.user_login.toLowerCase()));
  const offline = all.filter((u) => !liveLogins.has(u.login.toLowerCase()));
  const offlineList = offline.map(offlineStream);

  return (
    <div className="tv-following">
      <h1 className="tv-page-title">{t("Gefolgt")}</h1>
      {error && <div className="tv-empty">{t("Liste konnte nicht geladen werden.")}</div>}

      <h2 className="tv-row-title">{live ? t("Live ({n})", { n: live.length }) : t("Live")}</h2>
      {!live && <div className="tv-empty">{t("Lädt …")}</div>}
      {live?.length === 0 && !error && <div className="tv-empty">{t("Gerade ist niemand live, dem du folgst.")}</div>}
      <div className="tv-grid tv-grid-flat">
        {live?.map((s) => (
          <StreamCard key={s.user_login} stream={s} onOpen={(x) => onOpen(x, live)} />
        ))}
      </div>

      {!!offline.length && (
        <>
          <h2 className="tv-row-title">{t("Offline ({n})", { n: offline.length })}</h2>
          <div className="tv-channels">
            {offline.map((u, i) => (
              <button key={u.id} className="tv-channel" data-tv tabIndex={0} onClick={() => onOpen(offlineList[i], offlineList)}>
                {u.profile_image_url ? <img src={u.profile_image_url} alt="" loading="lazy" /> : <span className="tv-channel-ph" />}
                <span className="tv-channel-name">{u.display_name}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
