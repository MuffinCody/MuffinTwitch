import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { chat, useChatVersion, type ChatMsg, type ReplyTarget } from "../lib/chat";
import { UserCard, type UserCardTarget } from "./UserCard";
import { irc } from "../lib/irc";
import { onEmotesChanged, channelEmoteCount } from "../lib/emotes";
import { onCosmeticsChanged } from "../lib/seventv";
import { useSettings } from "../lib/settings";
import { usePoints, formatPoints } from "../lib/points";
import { PointsMenu, pointsIcon } from "./PointsMenu";
import { ChatLine } from "./ChatLine";
import { ChatInput, type ChatInputHandle } from "./ChatInput";
import { EmotePreview } from "./EmotePreview";
import { EmotePicker } from "./EmotePicker";
import { Icon } from "./Icon";
import { ShareBanner } from "./ShareBanner";
import { ChatHeader, type ChatChannelInfo } from "./ChatHeader";
import { ChatterList } from "./ChatterList";
import { mentionKey } from "../lib/mention";
import { t } from "../lib/i18n";
import type { HelixUser } from "../lib/api";

interface Props {
  channels: string[];
  active: string | "*";
  onActive(c: string | "*"): void;
  loggedIn: boolean;
  userId: string | null;
  onLogin(): void;
  onHide(): void;
  /** Profilbilder der Streamer (login → URL) für den gemischten Chat */
  channelAvatars: Record<string, string | undefined>;
  /** Kanal-Infos für den Chat-Kopf (Name, Profilbild, live, Spiel, Zuschauer) */
  channelInfo: Record<string, ChatChannelInfo | undefined>;
  onOpenSettings(): void;
  onOpenChannel(login: string): void;
  /** Twitch-User-ID → Nutzer (Herkunft von Nachrichten im geteilten Chat) */
  roomUsers: Record<string, HelixUser>;
  /** Stream Together: Kanal → Partner */
  together: Record<string, HelixUser[]>;
}

function PointsBadge({ channel }: { channel: string }) {
  const st = usePoints(channel);
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [channel]);
  if (!st || st.balance === undefined) return null;
  const icon = pointsIcon(channel);
  return (
    <>
      <button
        className={`points ${st.claimId ? "claimable" : ""} ${open ? "open" : ""}`}
        title={st.claimId ? t("Bonus verfügbar – Kanalpunkte öffnen") : t("Kanalpunkte")}
        onClick={() => setOpen((o) => !o)}
      >
        {icon ? <img className="points-ico" src={icon} alt="" /> : <Icon name="points" />}
        {formatPoints(st.balance)}
        {st.claimId && <span className="claim-dot" />}
      </button>
      {open && <PointsMenu channel={channel} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ChatPanel({ channels, active, onActive, loggedIn, userId, onLogin, onHide, channelAvatars, channelInfo, onOpenSettings, onOpenChannel, roomUsers, together }: Props) {
  const [card, setCard] = useState<UserCardTarget | null>(null);
  const [showUsers, setShowUsers] = useState(false);
  useChatVersion();
  const settings = useSettings();
  const [renderVersion, setRenderVersion] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [hoverPaused, setHoverPaused] = useState(false);
  const [sendTarget, setSendTarget] = useState<string>("");
  const [pickerOpen, setPickerOpen] = useState(false);
  /** Antwort auf eine Nachricht (Twitch-Antworten) */
  const [replyTo, setReplyTo] = useState<(ReplyTarget & { channel: string }) | null>(null);
  const inputRef = useRef<ChatInputHandle>(null);

  useEffect(() => {
    const bump = () => setRenderVersion((v) => v + 1);
    const a = onEmotesChanged(bump);
    const b = onCosmeticsChanged(bump);
    return () => {
      a();
      b();
    };
  }, []);

  const mixed = active === "*";
  const messages = chat.list(active);
  const target = mixed ? sendTarget || channels[0] : active;
  const room = target ? chat.rooms.get(target) : undefined;
  const frozen = paused || hoverPaused;
  const marks = mentionKey();

  // Am unteren Rand "kleben", solange nicht pausiert
  const frozenRef = useRef(frozen);
  frozenRef.current = frozen;
  const stickToBottom = () => {
    const el = listRef.current;
    if (el && !frozenRef.current) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(stickToBottom);

  // Inhalt wird nachträglich höher (mehrzeilige Nachrichten, nachladende Emotes) → unten bleiben
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const c = contentRef.current;
    if (!c) return;
    const ro = new ResizeObserver(() => stickToBottom());
    ro.observe(c);
    // … ebenso, wenn die Liste selbst niedriger wird (Eingabefeld wächst)
    if (listRef.current) ro.observe(listRef.current);
    return () => ro.disconnect();
  }, []);

  useEffect(() => setPaused(false), [active]);
  useEffect(() => {
    if (replyTo && target !== replyTo.channel) setReplyTo(null);
  }, [target, replyTo]);

  /**
   * Pausieren nur durch echtes Hochscrollen des Nutzers (Mausrad / Scrollleiste),
   * nicht durch Inhalt, der nachträglich höher wird.
   */
  const userScrolling = useRef(false);
  /** Letzte Mausrad-Richtung war "hoch" → nicht sofort wieder fortsetzen */
  const userScrollingUp = useRef(false);
  const onWheel = (e: React.WheelEvent) => {
    userScrollingUp.current = e.deltaY < 0;
    if (e.deltaY < 0) {
      userScrolling.current = true;
      if (!paused) setPaused(true);
    }
  };
  /** Letzte Scroll-Position, um die Richtung zu erkennen */
  const lastTop = useRef(0);
  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Weiches Scrollen: Das erste Scroll-Ereignis nach dem Mausrad liegt nur wenige Pixel über
    // dem Boden. Wer gerade hochscrollt, ist nicht "unten angekommen" → Pause nicht aufheben.
    const movedUp = el.scrollTop < lastTop.current - 1;
    lastTop.current = el.scrollTop;
    // Beim Zurückscrollen etwas Spielraum: Zeilen werden beim Sichtbarwerden noch neu vermessen
    const atBottom = !movedUp && (dist < 40 || (paused && dist < 150 && !userScrollingUp.current));
    if (atBottom) {
      userScrolling.current = false;
      if (paused) {
        frozenRef.current = hoverPaused;
        setPaused(false);
        stickToBottom();
      }
    } else if (userScrolling.current && !paused) {
      setPaused(true);
    } else if (!paused) {
      // Nicht vom Nutzer verursacht → wieder nach unten
      stickToBottom();
    }
  };

  const resume = () => {
    userScrolling.current = false;
    setPaused(false);
    setHoverPaused(false);
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const insertText = useCallback((text: string) => inputRef.current?.insert(text), []);
  const endReply = useCallback(() => setReplyTo(null), []);
  const togglePicker = useCallback(() => setPickerOpen((v) => !v), []);
  const openUser = useCallback(
    (login: string, channel: string, x: number, y: number) => setCard({ login, displayName: login, channel, x, y }),
    [],
  );

  const insertName = useCallback((name: string) => insertText(`@${name}`), [insertText]);
  const startReply = useCallback((m: ChatMsg) => {
    const login = m.login ?? "";
    const name = m.displayName && m.displayName.toLowerCase() === login ? m.displayName : login;
    setSendTarget(m.channel);
    setReplyTo({ id: m.id, name, text: m.text, channel: m.channel });
    inputRef.current?.focus();
  }, []);
  const openCard = useCallback((m: ChatMsg, x: number, y: number) => {
    if (!m.login) return;
    setCard({ login: m.login, displayName: m.displayName ?? m.login, userId: m.userId, color: m.color, channel: m.channel, x, y });
  }, []);

  const modes: string[] = [];
  if (room?.emoteOnly) modes.push(t("Nur Emotes"));
  if (room?.subsOnly) modes.push(t("Nur Subs"));
  if (room?.followersOnly !== undefined && room.followersOnly >= 0)
    modes.push(`Follower ${room.followersOnly ? `${room.followersOnly} min` : ""}`.trim());
  if (room?.slow) modes.push(`Slow ${room.slow}s`);
  if (settings.chatDelay > 0) modes.push(t("Verzögert {s}s", { s: settings.chatDelay }));
  if (settings.chatMaxRate > 0) modes.push(`max. ${settings.chatMaxRate}/s`);

  const listStyle = {
    fontSize: settings.chatFontSize,
    fontFamily: `"${settings.chatFontFamily}", "Segoe UI", sans-serif`,
    lineHeight: settings.chatLineSpacing,
    ["--emote-h" as any]: `${Math.round(28 * settings.emoteScale)}px`,
  };

  return (
    <aside className="chat-panel" style={{ width: settings.chatWidth }}>
      <ChatHeader
        channels={channels}
        active={active}
        target={target}
        mixed={mixed}
        info={channelInfo}
        connected={chat.connected}
        modes={modes}
        emoteCount={target ? channelEmoteCount(target) : 0}
        onActive={onActive}
        onHide={onHide}
        usersOpen={showUsers}
        onUsers={() => setShowUsers((v) => !v)}
      />

      {!mixed && target && together[target]?.length > 0 && (
        <div className="shared-info" title={t("Nachrichten aus den Partnerkanälen erscheinen hier mit deren Profilbild")}>
          <span>{t("Geteilter Chat mit")}</span>
          {together[target].map((u) => (
            <button key={u.id} className="together-chip small" onClick={() => onOpenChannel(u.login)}>
              <img src={u.profile_image_url} alt="" />
              {u.display_name}
            </button>
          ))}
        </div>
      )}

      <div className="chat-list-wrap">
      <EmotePreview container={listRef} />
      {showUsers && target && (
        <ChatterList
          channel={target}
          channelName={channelInfo[target]?.name}
          onClose={() => setShowUsers(false)}
          onMention={(name) => {
            insertName(name);
            setShowUsers(false);
          }}
          onOpen={(p, e, whisper) =>
            setCard({
              login: p.login,
              displayName: p.displayName,
              userId: p.userId,
              color: p.color,
              channel: target,
              whisper,
              x: e.clientX,
              y: e.clientY,
            })
          }
        />
      )}
      <div
        ref={listRef}
        className={`chat-list ${settings.chatAltRows ? "alt-rows" : ""}`}
        onScroll={onScroll}
        onWheel={onWheel}
        onMouseDown={(e) => {
          // Klick auf die Scrollleiste (Ziel ist die Liste selbst, nicht eine Nachricht)
          if (e.target === e.currentTarget) userScrolling.current = true;
        }}
        onMouseUp={() => {
          const el = listRef.current;
          if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 40) userScrolling.current = false;
        }}
        onMouseEnter={() => settings.pauseOnHover && setHoverPaused(true)}
        onMouseLeave={() => hoverPaused && resume()}
        style={listStyle}
      >
        <div ref={contentRef}>
        {channels.length === 0 && <div className="chat-empty">{t("Öffne einen Kanal, um den Chat zu sehen.")}</div>}
        {messages.map((m) => (
          <ChatLine
            key={`${m.channel}-${m.id}`}
            msg={m}
            showChannel={mixed}
            showTimestamp={settings.showTimestamps}
            showBadges={settings.showBadges}
            showPaints={settings.show7tvPaints}
            renderVersion={renderVersion}
            lang={settings.language}
            marks={marks}
            chanAvatar={channelAvatars[m.channel]}
            sourceUser={m.sourceRoomId && m.sourceRoomId !== m.roomId ? roomUsers[m.sourceRoomId] : undefined}
            onName={openCard}
            onReply={loggedIn && irc.canSend ? startReply : undefined}
          />
        ))}
        </div>
      </div>
      {frozen && (
        <button className="resume" onClick={resume}>
          {hoverPaused && !paused ? t("Chat pausiert (Maus über Chat)") : t("↓ Chat pausiert – nach unten springen")}
        </button>
      )}
      </div>

      {pickerOpen && target && (
        <EmotePicker channel={target} userId={userId} onPick={insertText} onClose={() => setPickerOpen(false)} />
      )}

      {loggedIn && target && <ShareBanner channel={target} />}

      {replyTo && (
        <div className="reply-bar">
          <Icon name="reply" size={14} />
          <span className="reply-bar-text">
            {t("Antwort an")} <b>@{replyTo.name}</b>: {replyTo.text}
          </span>
          <button title={t("Antwort abbrechen (Esc)")} onClick={() => setReplyTo(null)}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      {loggedIn ? (
        <ChatInput
          ref={inputRef}
          target={target}
          canSend={irc.canSend}
          selectFrom={mixed && channels.length > 1 ? channels : undefined}
          onSelectTarget={setSendTarget}
          replyTo={replyTo}
          onReplyDone={endReply}
          onOpenUser={openUser}
          onTogglePicker={togglePicker}
          lang={settings.language}
        />
      ) : (
        <div className="chat-input">
          <button className="login-hint" onClick={onLogin}>
            {t("Anmelden, um zu chatten")}
          </button>
        </div>
      )}
      {card && (
        <UserCard
          key={`${card.login}-${card.whisper ? "w" : "m"}`}
          target={card}
          myUserId={userId}
          canChat={loggedIn}
          onMention={insertName}
          onOpenChannel={(l) => {
            setCard(null);
            onOpenChannel(l);
          }}
          onClose={() => setCard(null)}
        />
      )}

      {(loggedIn || channels.length > 0) && (
        <div className="chat-foot">
          {loggedIn && target && <PointsBadge channel={target} />}
          <span className="spacer" />
          <button className="icon-btn small" title={t("Chat-Einstellungen")} onClick={onOpenSettings}>
            <Icon name="settings" size={18} />
          </button>
        </div>
      )}
    </aside>
  );
}
