import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, twitchApi, hasOwnApp, type HelixUser } from "../lib/api";
import { chat } from "../lib/chat";
import { nameColor } from "../lib/tokenize";
import { paintFor } from "../lib/seventv";
import { getSettings } from "../lib/settings";
import { useT, locale } from "../lib/i18n";
import { historyTime, useUserHistory } from "../lib/userHistory";
import { Icon } from "./Icon";

export interface UserCardTarget {
  login: string;
  displayName: string;
  userId?: string;
  color?: string;
  channel: string;
  /** direkt im Flüstern-Tab öffnen */
  whisper?: boolean;
  x: number;
  y: number;
}

interface Props {
  target: UserCardTarget;
  myUserId?: string | null;
  canChat?: boolean;
  onMention(name: string): void;
  onOpenChannel(login: string): void;
  onClose(): void;
}

type Tab = "messages" | "whisper";

/** Popup beim Klick auf einen Namen im Chat. */
export function UserCard({ target, canChat, onMention, onOpenChannel, onClose }: Props) {
  const tr = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [user, setUser] = useState<HelixUser & { created_at?: string } | null>(null);
  const [tab, setTab] = useState<Tab>(target.whisper ? "whisper" : "messages");
  const [whisper, setWhisper] = useState("");
  const [whisperState, setWhisperState] = useState<{ ok?: string; error?: string; sending?: boolean }>({});
  const ownApp = hasOwnApp();
  const [pos, setPos] = useState({ left: target.x, top: target.y });

  // Profil laden
  useEffect(() => {
    let cancelled = false;
    twitchApi
      .usersByLogin([target.login])
      .then((u) => !cancelled && setUser((u[0] as any) ?? null))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [target.login]);

  const clamp = (left: number, top: number) => {
    const r = ref.current?.getBoundingClientRect();
    const w = r?.width ?? 320;
    const h = r?.height ?? 200;
    return {
      left: Math.max(8, Math.min(left, window.innerWidth - w - 8)),
      top: Math.max(8, Math.min(top, window.innerHeight - h - 8)),
    };
  };

  // Neben der Klickposition öffnen, im Fenster halten
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos(clamp(target.x - r.width + 40, Math.max(56, target.y + 12)));
  }, [target.x, target.y]); // eslint-disable-line react-hooks/exhaustive-deps

  // Wächst die Karte (Flüstern-Tab, geladene Nachrichten), wieder ganz ins Fenster holen
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => setPos((p) => {
      const c = clamp(p.left, p.top);
      return c.left === p.left && c.top === p.top ? p : c;
    });
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    window.addEventListener("resize", fit);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Verschieben am Kopf der Karte (nicht an Knöpfen) */
  const startDrag = (e: React.MouseEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, a, input, textarea")) return;
    e.preventDefault();
    const dx = e.clientX - pos.left;
    const dy = e.clientY - pos.top;
    const move = (ev: MouseEvent) => {
      setPos(clamp(ev.clientX - dx, ev.clientY - dy));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("dragging");
    };
    document.body.classList.add("dragging");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const t = window.setTimeout(() => window.addEventListener("mousedown", down), 0);
    window.addEventListener("keydown", key);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);

  // Nachrichten dieser Sitzung (alle offenen Chats) + ältere aus öffentlichen Logs, neueste zuerst
  const { items: recent, logState } = useUserHistory(target.login, null, target.channel);
  const logs = { state: logState };
  const fmt = (t: number) => historyTime(t, locale());

  const sendWhisper = async () => {
    const text = whisper.trim();
    const toId = target.userId ?? user?.id;
    if (!text || !toId) return;
    setWhisperState({ sending: true });
    try {
      await api.sendWhisper(toId, text);
      setWhisper("");
      setWhisperState({ ok: tr("Gesendet.") });
    } catch (e) {
      const msg = String(e);
      setWhisperState({
        error: /401|403/.test(msg)
          ? `${msg} – ${tr("Twitch erlaubt Flüstern nur mit verifizierter Telefonnummer.")}`
          : msg,
      });
    }
  };

  const paint = paintFor(target.userId);
  const color = nameColor(target.login, target.color);
  const created = user?.created_at ? new Date(user.created_at).toLocaleDateString(locale()) : null;

  return (
    <div className="user-card" ref={ref} style={pos}>
      <div className="user-card-head" onMouseDown={startDrag} title={tr("Zum Verschieben ziehen")}>
        {user?.profile_image_url ? (
          <img className="user-card-avatar" src={user.profile_image_url} alt="" />
        ) : (
          <div className="user-card-avatar ph">{target.displayName[0]?.toUpperCase()}</div>
        )}
        <div className="user-card-info">
          <div className="user-card-name" style={paint ? paint : { color }}>
            {target.displayName}
          </div>
          {created && <div className="muted small">{tr("Konto seit {date}", { date: created })}</div>}
        </div>
        <button className="icon-btn" onClick={onClose} title={tr("Schließen")}>
          <Icon name="close" />
        </button>
      </div>

      <div className="user-card-actions">
        <button
          onClick={() => {
            onMention(target.displayName);
            onClose();
          }}
        >
          @ {tr("Erwähnen")}
        </button>
        <button className={tab === "whisper" ? "on" : ""} onClick={() => setTab(tab === "whisper" ? "messages" : "whisper")}>
          ✉ {tr("Flüstern")}
        </button>
        <button onClick={() => onOpenChannel(target.login)} title={tr("Kanal öffnen")}>
          ▶ {tr("Kanal")}
        </button>
        <button onClick={() => openUrl(`https://www.twitch.tv/${target.login}`)} title={tr("Profil auf twitch.tv öffnen")}>
          ↗
        </button>
      </div>

      {tab === "whisper" ? (
        <div className="user-card-whisper">
          {!ownApp ? (
            <div className="hint">
              {tr("Flüstern geht nur mit der eigenen Twitch-App. Verbinden unter Einstellungen → Konto → Erweitert.")}
            </div>
          ) : (
            <>
              <textarea
                autoFocus
                value={whisper}
                maxLength={500}
                placeholder={tr("Flüsternachricht an {name}…", { name: target.displayName })}
                disabled={!canChat || whisperState.sending}
                onChange={(e) => setWhisper(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    sendWhisper();
                  }
                }}
              />
              <div className="row">
                {whisperState.ok && <span className="ok small">{whisperState.ok}</span>}
                <div className="spacer" />
                <button className="primary" disabled={!canChat || !whisper.trim() || whisperState.sending} onClick={sendWhisper}>
                  {tr("Senden")}
                </button>
              </div>
              {whisperState.error && <div className="error small">{whisperState.error}</div>}
            </>
          )}
        </div>
      ) : (
      <div className="user-card-messages">
          <div className="section-title">
            {tr("Nachrichten")} {recent.length > 0 && <span className="muted">({recent.length})</span>}
          </div>
          {recent.length === 0 && logs.state !== "loading" && <div className="hint">{tr("Keine Nachrichten gefunden.")}</div>}
          {recent.map((m) => (
            <div key={`${m.channel}-${m.id}`} className={`uc-msg ${m.deleted ? "deleted" : ""}`}>
              <span className="ts">{fmt(m.time)}</span>
              {chat.messages.size > 1 && <span className="chan-tag">{m.channel}</span>}
              {m.text}
            </div>
          ))}
          {logs.state === "loading" && <div className="hint">{tr("Lade ältere Nachrichten…")}</div>}
          {logs.state === "none" && getSettings().loadUserLogs && (
            <div className="hint small">{tr("Für #{ch} gibt es keine öffentlichen Logs – nur Nachrichten seit dem Öffnen.", { ch: target.channel })}</div>
          )}
        </div>
      )}
    </div>
  );
}
