import { mentionKey } from "../lib/mention";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPlayer, type PlayerHandle, type PlayerStatus, type QualityOption } from "../lib/player";
import { twitchApi, type HelixStream } from "../lib/api";
import { chat, joinChannel, leaveChannel, useChatVersion } from "../lib/chat";
import { onEmotesChanged } from "../lib/emotes";
import { onCosmeticsChanged } from "../lib/seventv";
import { getSettings, recordWatch, useSettings, updateSettings } from "../lib/settings";
import { t } from "../lib/i18n";
import { ChatLine } from "../components/ChatLine";
import { StreamCard, viewers } from "./TvCards";
import { focusFirst, setFocus } from "./focus";
import { useTvAuth } from "./auth";
import { chatChoices, choiceLabel, cycleChoice } from "./chatOptions";

/** So lange bleibt die Leiste nach dem letzten Tastendruck sichtbar */
const BAR_MS = 5000;
/** Gefolgte Live-Kanäle so lange zwischenspeichern, damit „hoch“ sofort etwas zeigt */
const FOLLOWED_TTL_MS = 60_000;
/** Gedrückt gehaltenes links/rechts in der Kanal-Leiste drosseln */
const RAIL_REPEAT_MS = 110;

let followedCache: { at: number; list: HelixStream[] } | null = null;

/** Gefolgte Kanäle, die gerade live sind (meiste Zuschauer zuerst) */
async function loadFollowedLive(): Promise<HelixStream[]> {
  if (followedCache && Date.now() - followedCache.at < FOLLOWED_TTL_MS) return followedCache.list;
  const list = [...((await twitchApi.followedStreams("")) as HelixStream[])].sort(
    (a, b) => b.viewer_count - a.viewer_count,
  );
  followedCache = { at: Date.now(), list };
  return list;
}

/** Inhalt der Kanal-Leiste: null = zu, "loading" = offen, Liste kommt noch */
type Rail = null | "loading" | { title: string; streams: HelixStream[] };

interface Props {
  stream: HelixStream;
  /** Liste, aus der der Stream geöffnet wurde: Kanal-Leiste, wenn nicht angemeldet */
  list: HelixStream[];
  /** Registriert „beliebige Taste“; gibt true zurück, wenn die Taste dafür verbraucht wurde */
  setAnyKey(fn: ((key: string) => boolean) | null): void;
}

function uptime(startedAt: string): string {
  const ms = Date.now() - new Date(startedAt).getTime();
  if (!startedAt || !(ms > 0)) return "";
  const m = Math.floor(ms / 60000);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

export function TvPlayer({ stream: initial, list, setAnyKey }: Props) {
  const settings = useSettings();
  const [stream, setStream] = useState(initial);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<PlayerHandle | null>(null);
  const [status, setStatus] = useState<PlayerStatus>({ kind: "loading" });
  const [levels, setLevels] = useState<QualityOption[]>([]);
  const [level, setLevel] = useState(-1);
  const [avatar, setAvatar] = useState("");
  // Startet ausgeblendet: Das erste showBar() blendet ein und fokussiert den ersten Knopf
  const [bar, setBar] = useState(false);
  const barTimer = useRef<number | undefined>(undefined);
  const login = stream.user_login;
  const isFav = settings.favorites.includes(login);
  const auth = useTvAuth();
  const loggedIn = !!auth?.logged_in;
  const [rail, setRail] = useState<Rail>(null);
  const railOpen = useRef(false);
  railOpen.current = rail !== null;
  /** Fokus in der Leiste schon gesetzt? (nur einmal beim Öffnen) */
  const railFocused = useRef(false);
  const lastRailMove = useRef(0);
  /** Chat-Menü über dem Video offen? */
  const [panel, setPanel] = useState(false);
  const panelOpen = useRef(false);
  panelOpen.current = panel;

  // ---------- Wiedergabe ----------
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    setStatus({ kind: "loading" });
    createPlayer(video, login, {
      lowLatency: getSettings().lowLatency,
      preferSource: getSettings().defaultQuality === "source",
      onStatus: (s) => !cancelled && setStatus(s),
      onLevels: (l, cur) => {
        if (cancelled) return;
        setLevels(l);
        setLevel(cur);
      },
      cancelled: () => cancelled,
    })
      .then((h) => {
        if (cancelled) h.destroy();
        else playerRef.current = h;
      })
      .catch((e) => !cancelled && setStatus({ kind: "error", message: String(e) }));
    return () => {
      cancelled = true;
      playerRef.current?.destroy();
      playerRef.current = null;
    };
  }, [login]);

  // Profilbild und „zuletzt gesehen“ (jede Minute +1 Minute)
  useEffect(() => {
    setAvatar("");
    twitchApi
      .usersByLogin([login])
      .then((u) => setAvatar(u[0]?.profile_image_url ?? ""))
      .catch(() => {});
    recordWatch(login);
    const timer = window.setInterval(() => recordWatch(login, 1), 60000);
    return () => window.clearInterval(timer);
  }, [login]);

  // ---------- Leiste ein-/ausblenden ----------
  const showBar = useCallback(() => {
    window.clearTimeout(barTimer.current);
    barTimer.current = window.setTimeout(() => setBar(false), BAR_MS);
    setBar(true);
  }, []);

  // Leiste eben eingeblendet: ersten Knopf fokussieren (erst nach dem Rendern,
  // vorher sind die Knöpfe noch unsichtbar und nicht fokussierbar)
  useLayoutEffect(() => {
    if (bar) focusFirst(document.querySelector<HTMLElement>(".tv-player-bar")!);
  }, [bar]);

  // ---------- Kanal-Leiste (hoch): gefolgte Kanäle, die live sind ----------
  const openRail = useCallback(() => {
    window.clearTimeout(barTimer.current);
    setBar(false);
    railFocused.current = false;
    const fallback = { title: t("Weitere Streams"), streams: list.length ? list : [stream] };
    if (!loggedIn) {
      setRail(fallback);
      return;
    }
    setRail("loading");
    loadFollowedLive()
      .then((streams) => {
        // Inzwischen wieder geschlossen? Dann nicht erneut öffnen
        if (!railOpen.current) return;
        setRail(streams.length ? { title: t("Gefolgt · live"), streams } : fallback);
      })
      .catch(() => railOpen.current && setRail(fallback));
  }, [list, stream, loggedIn]);

  const closeRail = useCallback(() => setRail(null), []);

  // Leiste hat Inhalt: aktuellen Kanal fokussieren (sonst den ersten)
  useLayoutEffect(() => {
    if (!rail || rail === "loading" || railFocused.current) return;
    railFocused.current = true;
    const cards = [...document.querySelectorAll<HTMLElement>(".tv-player-rail .tv-card")];
    const i = rail.streams.findIndex((s) => s.user_login === login);
    setFocus(cards[Math.max(0, i)], true);
  }, [rail, login]);

  const moveRail = (step: number) => {
    const now = performance.now();
    if (now - lastRailMove.current < RAIL_REPEAT_MS) return;
    lastRailMove.current = now;
    const cards = [...document.querySelectorAll<HTMLElement>(".tv-player-rail .tv-card")];
    if (!cards.length) return;
    const i = cards.indexOf(document.activeElement as HTMLElement);
    setFocus(cards[Math.min(cards.length - 1, Math.max(0, i + step))], true);
  };
  const moveRailRef = useRef(moveRail);
  moveRailRef.current = moveRail;

  const pickFromRail = (s: HelixStream) => {
    closeRail();
    setStream(s);
    showBar();
  };

  // ---------- Chat-Menü ----------
  const openPanel = useCallback(() => {
    window.clearTimeout(barTimer.current);
    setBar(false);
    setPanel(true);
  }, []);
  useLayoutEffect(() => {
    if (panel) setFocus(document.querySelector<HTMLElement>(".tv-chat-panel .tv-setting"), true);
  }, [panel]);

  /** Hoch/runter wählt die Zeile, links/rechts ändert den Wert */
  const panelKey = (key: string) => {
    const rows = [...document.querySelectorAll<HTMLElement>(".tv-chat-panel .tv-setting")];
    const cur = document.activeElement as HTMLElement;
    const i = rows.indexOf(cur);
    if (key === "ArrowUp" || key === "ArrowDown") {
      setFocus(rows[Math.min(rows.length - 1, Math.max(0, i + (key === "ArrowDown" ? 1 : -1)))], true);
    } else if (key === "ArrowLeft" || key === "ArrowRight") {
      const s = getSettings();
      const c = chatChoices(s).find((c) => c.key === cur?.dataset.key);
      if (c) cycleChoice(c, s, key === "ArrowRight" ? 1 : -1);
    }
  };
  const panelKeyRef = useRef(panelKey);
  panelKeyRef.current = panelKey;

  useEffect(() => {
    showBar();
    setAnyKey((key) => {
      const isBack = key === "Escape" || key === "Backspace" || key === "Back";
      if (panelOpen.current) {
        if (isBack) {
          setPanel(false);
          return true;
        }
        if (key.startsWith("Arrow")) {
          panelKeyRef.current(key);
          return true;
        }
        // OK schaltet die fokussierte Zeile weiter
        return false;
      }
      if (railOpen.current) {
        if (isBack || key === "ArrowDown") {
          closeRail();
          return true;
        }
        if (key === "ArrowLeft" || key === "ArrowRight") {
          moveRailRef.current(key === "ArrowRight" ? 1 : -1);
          return true;
        }
        // Hoch nichts tun, OK löst die fokussierte Karte aus
        return key === "ArrowUp";
      }
      if (key === "ArrowUp") {
        openRail();
        return true;
      }
      if (key === "ArrowDown") {
        updateSettings({ tvChat: !getSettings().tvChat });
        return true;
      }
      if (key === "Back") return false;
      // Erster Tastendruck bei ausgeblendeter Leiste blendet sie nur ein
      const hidden = !document.querySelector(".tv-player-bar.show");
      showBar();
      return hidden && !isBack;
    });
    return () => {
      setAnyKey(null);
      window.clearTimeout(barTimer.current);
    };
  }, [showBar, setAnyKey, openRail, closeRail]);

  // ---------- Chat ----------
  useChatVersion();
  const [renderVersion, setRenderVersion] = useState(0);
  useEffect(() => {
    joinChannel(login);
    const bump = () => setRenderVersion((v) => v + 1);
    const a = onEmotesChanged(bump);
    const b = onCosmeticsChanged(bump);
    return () => {
      a();
      b();
      leaveChannel(login);
    };
  }, [login]);
  const messages = chat.list(login).slice(-40);
  const chatOn = settings.tvChat;
  const overlay = settings.tvChatMode === "overlay";

  const nextQuality = () => {
    if (!levels.length) return;
    const i = levels.findIndex((l) => l.index === level);
    const next = levels[(i + 1) % levels.length];
    playerRef.current?.setQuality(next.index);
    setLevel(next.index);
  };
  const qualityName = levels.find((l) => l.index === level)?.label ?? t("Auto");
  const toggleFav = () => {
    const fav = getSettings().favorites;
    updateSettings({ favorites: isFav ? fav.filter((f) => f !== login) : [...fav, login] });
  };
  const up = uptime(stream.started_at);

  const chatBox = chatOn && (
    <aside
      className={[
        "tv-chat",
        overlay ? "overlay" : "side",
        `size-${settings.tvChatSize}`,
        `w-${settings.tvChatWidth}`,
        overlay && `h-${settings.tvChatHeight} v-${settings.tvChatVPos} bg-${settings.tvChatBg} at-${settings.tvChatSide}`,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="tv-chat-list">
        {messages.map((m) => (
          <ChatLine
            key={m.id}
            msg={m}
            showChannel={false}
            showTimestamp={false}
            showBadges={settings.showBadges}
            showPaints={settings.show7tvPaints}
            renderVersion={renderVersion}
            lang={settings.language}
            marks={mentionKey()}
          />
        ))}
      </div>
      {!overlay && <div className="tv-chat-hint">{t("Nur lesen")}</div>}
    </aside>
  );

  return (
    <div className={`tv-player ${chatOn && !overlay ? "with-chat" : ""} chat-${settings.tvChatSide}`}>
      <div className="tv-video-wrap">
        <video ref={videoRef} playsInline autoPlay />
        {overlay && chatBox}
        {status.kind === "loading" && <div className="tv-status">{t("Lädt …")}</div>}
        {status.kind === "offline" && <div className="tv-status">{t("{name} ist offline", { name: stream.user_name })}</div>}
        {status.kind === "error" && <div className="tv-status">{t("Stream konnte nicht geladen werden.")}</div>}

        <div className={`tv-player-bar ${bar ? "show" : ""}`}>
          <div className="tv-player-info">
            {avatar ? <img className="tv-player-avatar" src={avatar} alt="" /> : <span className="tv-player-avatar" />}
            <div className="tv-player-head">
              <div className="tv-player-line">
                <span className="tv-live">{t("LIVE")}</span>
                <span className="tv-player-name">{stream.user_name}</span>
                {isFav && <span className="tv-player-star">★</span>}
              </div>
              <div className="tv-player-meta">
                {[stream.game_name, t("{n} Zuschauer", { n: viewers(stream.viewer_count) }), up && t("seit {t}", { t: up })]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
          </div>
          <div className="tv-player-title">{stream.title}</div>
          <div className="tv-player-buttons">
            <button className="tv-btn" data-tv data-tv-autofocus tabIndex={0} onClick={() => updateSettings({ tvChat: !chatOn })}>
              {chatOn ? t("Chat ausblenden") : t("Chat einblenden")}
            </button>
            <button className="tv-btn" data-tv tabIndex={0} onClick={openPanel}>
              {t("Chat-Einstellungen")}
            </button>
            <button className="tv-btn" data-tv tabIndex={0} onClick={nextQuality}>
              {t("Qualität: {q}", { q: qualityName })}
            </button>
            <button className="tv-btn" data-tv tabIndex={0} onClick={toggleFav}>
              {isFav ? t("★ Favorit") : t("☆ Favorit")}
            </button>
          </div>
          <div className="tv-player-hint">{t("▲ Live-Kanäle · ▼ Chat an/aus")}</div>
        </div>

        {panel && (
          <div className="tv-chat-panel">
            <div className="tv-chat-panel-title">{t("Chat-Einstellungen")}</div>
            {chatChoices(settings).map((c) => (
              <button
                key={c.key}
                className="tv-setting"
                data-tv
                data-key={c.key}
                tabIndex={0}
                onClick={() => cycleChoice(c, getSettings())}
              >
                <span>{c.label}</span>
                <span className="tv-setting-value">◀ {choiceLabel(c, settings)} ▶</span>
              </button>
            ))}
            <div className="tv-chat-panel-hint">{t("◀ ▶ ändern · Zurück schließt")}</div>
          </div>
        )}

        {rail && (
          <div className="tv-player-rail">
            <div className="tv-player-rail-title">{rail === "loading" ? t("Lädt …") : rail.title}</div>
            {rail !== "loading" && (
              <div className="tv-row">
                {rail.streams.map((s) => (
                  <StreamCard key={s.user_login} stream={s} current={s.user_login === login} onOpen={pickFromRail} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {!overlay && chatBox}
    </div>
  );
}
