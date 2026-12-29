import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { chat, sendMessage, type ReplyTarget } from "../lib/chat";
import { emoteNames, onEmotesChanged, ownEmote, type Emote } from "../lib/emotes";
import { runCommand, suggestCommands } from "../lib/commands";
import { rememberEmote } from "./EmotePicker";
import { Icon } from "./Icon";
import { t } from "../lib/i18n";

export interface ChatInputHandle {
  focus(): void;
  /** Text (Name, Emote) mit Leerzeichen anhängen */
  insert(text: string): void;
}

/** Mittlere Auflösung (2x): scharf bei der kleinen Anzeige im Eingabefeld */
const emoteSrc = (e: Emote) => /(\S+) 2x/.exec(e.srcset)?.[1] ?? e.url;

/**
 * Eingabetext mit Emotes als Bild. Das Bild liegt als Hintergrund hinter dem unsichtbaren Namen
 * und ändert die Textbreite nicht – sonst säße der Cursor im Feld darüber falsch. Das letzte Wort
 * bleibt Text, solange noch kein Leerzeichen folgt (man tippt es vielleicht gerade weiter).
 */
function renderInput(channel: string, text: string): ReactNode[] {
  const parts = text.split(/(\s+)/);
  return parts.map((w, i) => {
    const e = w && i % 2 === 0 && i < parts.length - 1 ? ownEmote(channel, w) : undefined;
    if (!e) return w;
    return (
      <span key={i} className="grow-emote" style={{ backgroundImage: `url(${JSON.stringify(emoteSrc(e))})` }}>
        {w}
      </span>
    );
  });
}

interface Props {
  target: string;
  canSend: boolean;
  /** Gemischter Chat: Kanäle zur Auswahl, an die gesendet wird */
  selectFrom?: string[];
  onSelectTarget(channel: string): void;
  replyTo: (ReplyTarget & { channel: string }) | null;
  onReplyDone(): void;
  /** /user: Benutzerkarte öffnen */
  onOpenUser(login: string, channel: string, x: number, y: number): void;
  onTogglePicker(): void;
  /** Nur für memo: neu zeichnen, wenn die Sprache wechselt */
  lang: string;
}

/**
 * Eingabefeld des Chats mit /-Vorschlägen und Tab-Vervollständigung. Eigene Komponente mit
 * eigenem Text-Zustand: Tippen zeichnet so nicht bei jedem Zeichen die ganze Nachrichtenliste
 * neu – und neue Nachrichten nicht das Eingabefeld (memo).
 */
export const ChatInput = memo(
  forwardRef<ChatInputHandle, Props>(function ChatInput(
    { target, canSend, selectFrom, onSelectTarget, replyTo, onReplyDone, onOpenUser, onTogglePicker },
    ref,
  ) {
  const [input, setInput] = useState("");
  const completion = useRef<{ prefix: string; matches: string[]; idx: number; start: number } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Sichtbarer Text samt Emotes; scrollt bei langen Nachrichten mit dem Feld mit
  const textRef = useRef<HTMLDivElement>(null);
  const syncScroll = () => {
    if (textRef.current && inputRef.current) textRef.current.scrollTop = inputRef.current.scrollTop;
  };
  useLayoutEffect(syncScroll, [input]);
  // Emotes nachgeladen → Bilder zeigen
  const [, bump] = useState(0);
  useEffect(() => onEmotesChanged(() => bump((v) => v + 1)), []);
  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
    insert: (text) => {
      setInput((v) => `${v}${v && !v.endsWith(" ") ? " " : ""}${text} `);
      inputRef.current?.focus();
    },
  }), []);

  // Vorschläge beim Tippen von "/" (nur solange noch kein Leerzeichen getippt wurde)
  const cmdSuggestions = input.startsWith("/") ? suggestCommands(input) : [];
  const [cmdIdx, setCmdIdx] = useState(0);
  const pickCommand = (name: string) => {
    setInput(`/${name} `);
    setCmdIdx(0);
    inputRef.current?.focus();
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Twitch-Nachrichten haben keine Zeilenumbrüche: Enter sendet immer (auch mit Umschalt)
    if (e.key === "Enter") e.preventDefault();
    if (cmdSuggestions.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const n = cmdSuggestions.length;
      setCmdIdx((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
      return;
    }
    if (cmdSuggestions.length && e.key === "Tab") {
      e.preventDefault();
      pickCommand(cmdSuggestions[Math.min(cmdIdx, cmdSuggestions.length - 1)].name);
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const el = e.currentTarget;
      const caret = el.selectionStart ?? input.length;
      let c = completion.current;
      if (!c) {
        const before = input.slice(0, caret);
        const start = before.search(/\S+$/);
        if (start === -1) return;
        const prefix = before.slice(start);
        const lower = prefix.replace(/^@/, "").toLowerCase();
        const users = [...(chat.chatters.get(target) ?? [])].map((u) => (prefix.startsWith("@") ? `@${u}` : u));
        const pool = prefix.startsWith("@") ? users : [...emoteNames(target), ...users];
        const matches = [...new Set(pool)]
          .filter((n) => n.replace(/^@/, "").toLowerCase().startsWith(lower))
          .sort((a, b) => a.length - b.length || a.localeCompare(b))
          .slice(0, 50);
        if (!matches.length) return;
        c = { prefix, matches, idx: -1, start };
        completion.current = c;
      }
      c.idx = (c.idx + (e.shiftKey ? -1 : 1) + c.matches.length) % c.matches.length;
      const word = c.matches[c.idx];
      const rest = input.slice(c.start).replace(/^\S*/, "");
      const next = `${input.slice(0, c.start)}${word}${rest.startsWith(" ") ? rest : ` ${rest}`}`;
      setInput(next);
      requestAnimationFrame(() => {
        const pos = c!.start + word.length + 1;
        el.setSelectionRange(pos, pos);
      });
      return;
    }
    completion.current = null;
    if (e.key === "Escape" && replyTo) {
      e.preventDefault();
      e.stopPropagation();
      onReplyDone();
      return;
    }
    if (e.key === "Enter" && target && input.trim().startsWith("/")) {
      // Unvollständig getippter Befehl ohne Leerzeichen ("/ti") → Vorschlag übernehmen
      const exact = cmdSuggestions.some((c) => `/${c.name}` === input.trim());
      if (cmdSuggestions.length && !exact) {
        e.preventDefault();
        pickCommand(cmdSuggestions[Math.min(cmdIdx, cmdSuggestions.length - 1)].name);
        return;
      }
      const res = runCommand(target, input);
      if (res.handled) {
        setInput("");
        onReplyDone();
        if (res.openUser) {
          const r = inputRef.current?.getBoundingClientRect();
          onOpenUser(res.openUser, target, r?.left ?? 100, (r?.top ?? 400) - 10);
        }
        return;
      }
    }
    if (e.key === "Enter") {
      const reply = replyTo && replyTo.channel === target ? replyTo : undefined;
      if (target && sendMessage(target, input, reply)) {
        for (const w of input.split(/\s+/)) if (emoteNames(target).includes(w)) rememberEmote(w);
        setInput("");
        onReplyDone();
      }
    }
  };

  const placeholder = replyTo
    ? t("Antwort an @{name}…", { name: replyTo.name })
    : target
      ? t("Nachricht an #{ch}", { ch: target })
      : t("Kein Kanal");

  return (
    <>
      {cmdSuggestions.length > 0 && (
        <div className="cmd-suggest">
          {cmdSuggestions.map((c, i) => (
            <button
              key={c.name}
              className={i === Math.min(cmdIdx, cmdSuggestions.length - 1) ? "active" : ""}
              onMouseDown={(e) => {
                e.preventDefault();
                pickCommand(c.name);
              }}
            >
              <b>/{c.name}</b>
              {c.args && <span className="cmd-args">{c.args}</span>}
              <small>{t(c.desc)}</small>
              {c.group !== "user" && <em>{c.group === "mod" ? "Mod" : t("Streamer")}</em>}
            </button>
          ))}
        </div>
      )}

      <div className="chat-input">
        {selectFrom && (
          <select value={target} onChange={(e) => onSelectTarget(e.target.value)} title={t("Senden an")}>
            {selectFrom.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        )}
        <div className="input-wrap">
          {/* Der Zwilling (grow-text) zeigt den Text mit Emotes und gibt die Höhe vor, das Textfeld
              liegt mit durchsichtigem Text darüber. Die Höhe nicht per JavaScript messen (height: auto →
              scrollHeight) – dabei klappt das Feld bei jedem Tastendruck kurz zusammen und die
              Chatliste darüber springt. */}
          <div className="grow">
            <div ref={textRef} className={input ? "grow-text" : "grow-text empty"} aria-hidden="true">
              {input ? renderInput(target, input) : placeholder}
              {"\u200b"}
            </div>
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              disabled={!target || !canSend}
              onChange={(e) => {
                completion.current = null;
                setCmdIdx(0);
                // Eingefügte Zeilenumbrüche zu Leerzeichen
                setInput(e.target.value.replace(/\r?\n/g, " "));
              }}
              onKeyDown={onKey}
              onScroll={syncScroll}
              placeholder={placeholder}
              maxLength={500}
            />
          </div>
          <button
            className="emote-btn"
            title="Emotes"
            disabled={!target}
            onClick={onTogglePicker}
          >
            <Icon name="smile" />
          </button>
        </div>
      </div>
    </>
  );
  }),
);
