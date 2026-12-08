import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { twitchApi } from "../lib/api";
import { useT, locale } from "../lib/i18n";
import { Icon } from "./Icon";

export interface ChatChannelInfo {
  name: string;
  avatar?: string;
  live: boolean;
  game?: string;
  viewers?: number;
}

interface Props {
  channels: string[];
  active: string | "*";
  /** Kanal, an den gesendet wird (im gemischten Chat der ausgewählte) */
  target: string;
  mixed: boolean;
  info: Record<string, ChatChannelInfo | undefined>;
  connected: boolean;
  modes: string[];
  emoteCount: number;
  onActive(c: string | "*"): void;
  onHide(): void;
  /** Zuschauerliste ein-/ausblenden */
  usersOpen: boolean;
  onUsers(): void;
}

// Kanalfarben einmal pro Sitzung laden
const colorCache: Record<string, string> = {};
const requested = new Set<string>();

function useChannelColors(channels: string[]) {
  const [, tick] = useState(0);
  useEffect(() => {
    const need = channels.filter((c) => !requested.has(c));
    if (!need.length) return;
    need.forEach((c) => requested.add(c));
    twitchApi
      .channelColors(need)
      .then((cols) => {
        Object.assign(colorCache, cols);
        tick((n) => n + 1);
      })
      .catch(() => need.forEach((c) => requested.delete(c)));
  }, [channels.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  return colorCache;
}

function Avatar({ src, name, size, className }: { src?: string; name: string; size: number; className?: string }) {
  return src ? (
    <img className={className} src={src} alt="" style={{ width: size, height: size }} />
  ) : (
    <span className={`${className ?? ""} ch-avatar-ph`} style={{ width: size, height: size, fontSize: size * 0.45 }}>
      {name[0]?.toUpperCase()}
    </span>
  );
}

/**
 * Kopf über dem Chat.
 * Ein Stream: Kanal-Karte (Profilbild mit Live-Ring, Spiel, Zuschauer).
 * Multiview: Tabs mit Profilbild, aktiver Tab in der Kanalfarbe unterstrichen.
 */
export function ChatHeader(p: Props) {
  const t = useT();
  const colors = useChannelColors(p.channels);
  const single = p.channels.length <= 1;

  // Passen die Tabs mit Namen nicht mehr hinein, zeigen nur noch Profilbilder (der aktive Tab behält seinen Namen)
  const tabsRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const fitWidth = useRef(0);
  useLayoutEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const check = () => {
      if (!compact && el.scrollWidth > el.clientWidth + 1) {
        fitWidth.current = el.scrollWidth;
        setCompact(true);
      } else if (compact && el.clientWidth >= fitWidth.current + 8) {
        setCompact(false);
      }
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [compact, p.channels.length, single]);
  useEffect(() => {
    fitWidth.current = 0;
    setCompact(false);
  }, [p.channels.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const meta = (c: string) => {
    const i = p.info[c];
    if (!i?.live) return t("Offline");
    const parts = [i.game, i.viewers !== undefined ? t("{n} Zuschauer", { n: i.viewers.toLocaleString(locale()) }) : null];
    return parts.filter(Boolean).join(" · ") || t("Live");
  };

  const chips = (
    <>
      {p.modes.map((m) => (
        <span key={m} className="ch-chip">
          {m}
        </span>
      ))}
      {p.emoteCount > 0 && (
        <span className="ch-chip" title={t("{n} Kanal-Emotes", { n: p.emoteCount })}>
          {t("{n} Emotes", { n: p.emoteCount })}
        </span>
      )}
    </>
  );

  const controls = (
    <>
      <button className={`ch-users-btn ${p.usersOpen ? "on" : ""}`} title={t("Wer ist im Chat?")} onClick={p.onUsers}>
        <Icon name="users" size={16} />
      </button>
      <span className={p.connected ? "conn ok" : "conn"} title={p.connected ? t("Chat verbunden") : t("Verbinde…")} />
      <button className="collapse pinned" title={t("Chat ausblenden (Strg+J)")} onClick={p.onHide}>
        <Icon name="panel-right" />
      </button>
    </>
  );

  // ---------- Ein Stream: Kanal-Karte ----------
  if (single) {
    const c = p.channels[0];
    const i = c ? p.info[c] : undefined;
    return (
      <div className="chat-header">
        <div className="ch-card">
          {c ? (
            <>
              <div className={`ch-card-avatar ${i?.live ? "live" : ""}`}>
                <Avatar src={i?.avatar} name={i?.name ?? c} size={36} />
                {i?.live && <span className="ch-live">LIVE</span>}
              </div>
              <div className="ch-card-text">
                <div className="ch-card-name">{i?.name ?? c}</div>
                <div className="ch-card-meta">{meta(c)}</div>
              </div>
            </>
          ) : (
            <div className="ch-card-text">
              <div className="ch-card-name">{t("Chat")}</div>
            </div>
          )}
          {controls}
        </div>
        {(p.modes.length > 0 || p.emoteCount > 0) && <div className="ch-chips">{chips}</div>}
      </div>
    );
  }

  // ---------- Multiview: Tabs mit Profilbild ----------
  const activeColor = !p.mixed && colors[p.active as string];
  return (
    <div className="chat-header">
      <div className="ch-tabs-row">
      <div className="ch-tabs" ref={tabsRef}>
        <button
          className={`ch-tab ${p.mixed ? "active" : ""}`}
          onClick={() => p.onActive("*")}
          title={t("Alle Chats gemischt")}
        >
          <span className="ch-stack">
            {p.channels.slice(0, 3).map((c) => (
              <Avatar key={c} src={p.info[c]?.avatar} name={p.info[c]?.name ?? c} size={18} />
            ))}
          </span>
          {t("Alle")}
        </button>
        {p.channels.map((c) => {
          const i = p.info[c];
          const isActive = p.active === c;
          const style = isActive && activeColor ? ({ "--ch-color": activeColor } as CSSProperties) : undefined;
          return (
            <button
              key={c}
              className={`ch-tab ${isActive ? "active" : ""} ${i?.live ? "" : "off"}`}
              style={style}
              onClick={() => p.onActive(c)}
              title={`${i?.name ?? c} – ${meta(c)}`}
            >
              <Avatar src={i?.avatar} name={i?.name ?? c} size={20} />
              {(!compact || isActive) && <span className="ch-tab-name">{i?.name ?? c}</span>}
              {i?.live && <span className="ch-live-dot" />}
            </button>
          );
        })}
      </div>
        {controls}
      </div>
      <div className="ch-info">
        {p.mixed ? (
          <span className="ch-info-text">{t("Alle Chats gemischt")}</span>
        ) : (
          <span className="ch-info-text">
            <b>{p.info[p.target]?.name ?? p.target}</b> · {meta(p.target)}
          </span>
        )}
        {!p.mixed && chips}
      </div>
    </div>
  );
}
