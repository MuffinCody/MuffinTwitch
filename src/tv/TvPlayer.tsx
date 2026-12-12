import { useCallback, useEffect, useRef, useState } from "react";
import { createPlayer, type PlayerHandle, type PlayerStatus, type QualityOption } from "../lib/player";
import type { HelixStream } from "../lib/api";
import { chat, joinChannel, leaveChannel, useChatVersion } from "../lib/chat";
import { onEmotesChanged } from "../lib/emotes";
import { onCosmeticsChanged } from "../lib/seventv";
import { useSettings, updateSettings } from "../lib/settings";
import { t } from "../lib/i18n";
import { ChatLine } from "../components/ChatLine";
import { viewers } from "./TvCards";
import { focusFirst } from "./focus";

/** So lange bleibt die Leiste nach dem letzten Tastendruck sichtbar */
const BAR_MS = 5000;

interface Props {
  stream: HelixStream;
  /** Registriert „beliebige Taste“: blendet die Leiste ein, gibt true zurück, wenn die Taste dafür verbraucht wurde */
  setAnyKey(fn: (() => boolean) | null): void;
}

export function TvPlayer({ stream, setAnyKey }: Props) {
  const settings = useSettings();
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<PlayerHandle | null>(null);
  const [status, setStatus] = useState<PlayerStatus>({ kind: "loading" });
  const [levels, setLevels] = useState<QualityOption[]>([]);
  const [level, setLevel] = useState(-1);
  const [bar, setBar] = useState(true);
  const barTimer = useRef<number | undefined>(undefined);
  const login = stream.user_login;

  // ---------- Wiedergabe ----------
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    createPlayer(video, login, {
      lowLatency: settings.lowLatency,
      preferSource: true,
      onStatus: (s) => !cancelled && setStatus(s),
      onLevels: (l, cur) => {
        if (cancelled) return;
        setLevels(l);
        setLevel(cur);
      },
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [login]);

  // ---------- Leiste ein-/ausblenden ----------
  const showBar = useCallback(() => {
    window.clearTimeout(barTimer.current);
    barTimer.current = window.setTimeout(() => setBar(false), BAR_MS);
    setBar((was) => {
      if (!was) requestAnimationFrame(() => focusFirst(document.querySelector(".tv-player-bar")!));
      return true;
    });
  }, []);

  useEffect(() => {
    showBar();
    // Erster Tastendruck bei ausgeblendeter Leiste blendet sie nur ein
    setAnyKey(() => {
      const hidden = !document.querySelector(".tv-player-bar.show");
      showBar();
      return hidden;
    });
    return () => {
      setAnyKey(null);
      window.clearTimeout(barTimer.current);
    };
  }, [showBar, setAnyKey]);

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

  const nextQuality = () => {
    if (!levels.length) return;
    const i = levels.findIndex((l) => l.index === level);
    const next = levels[(i + 1) % levels.length];
    playerRef.current?.setQuality(next.index);
    setLevel(next.index);
  };
  const qualityName = levels.find((l) => l.index === level)?.label ?? t("Auto");

  return (
    <div className={`tv-player ${chatOn ? "with-chat" : ""}`}>
      <div className="tv-video-wrap">
        <video ref={videoRef} playsInline autoPlay />
        {status.kind === "loading" && <div className="tv-status">{t("Lädt …")}</div>}
        {status.kind === "offline" && <div className="tv-status">{t("{name} ist offline", { name: stream.user_name })}</div>}
        {status.kind === "error" && <div className="tv-status">{t("Stream konnte nicht geladen werden.")}</div>}

        <div className={`tv-player-bar ${bar ? "show" : ""}`}>
          <div className="tv-player-info">
            <span className="tv-live">{t("LIVE")}</span>
            <span className="tv-player-name">{stream.user_name}</span>
            <span className="tv-player-meta">
              {stream.game_name} · {t("{n} Zuschauer", { n: viewers(stream.viewer_count) })}
            </span>
          </div>
          <div className="tv-player-title">{stream.title}</div>
          <div className="tv-player-buttons">
            <button className="tv-btn" data-tv data-tv-autofocus tabIndex={0} onClick={() => updateSettings({ tvChat: !chatOn })}>
              {chatOn ? t("Chat ausblenden") : t("Chat einblenden")}
            </button>
            <button className="tv-btn" data-tv tabIndex={0} onClick={nextQuality}>
              {t("Qualität: {q}", { q: qualityName })}
            </button>
          </div>
        </div>
      </div>

      {chatOn && (
        <aside className="tv-chat">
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
              />
            ))}
          </div>
          <div className="tv-chat-hint">{t("Nur lesen")}</div>
        </aside>
      )}
    </div>
  );
}
