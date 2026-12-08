import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { chat, useChatVersion, type ChatPerson } from "../lib/chat";
import { findBadge } from "../lib/badges";
import { nameColor, tokenize } from "../lib/tokenize";
import { historyTime, useUserHistory } from "../lib/userHistory";
import { useT, locale } from "../lib/i18n";
import { Icon } from "./Icon";

interface Roles {
  mods: string[];
  vips: string[];
  chatters: { login: string; name: string; id: string }[] | null;
  total: number | null;
}

type Group = "broadcaster" | "mod" | "vip" | "sub" | "viewer";
const ORDER: Group[] = ["broadcaster", "mod", "vip", "sub", "viewer"];
const TITLES: Record<Group, string> = {
  broadcaster: "Streamer",
  mod: "Moderatoren",
  vip: "VIPs",
  sub: "Abonnenten",
  viewer: "Zuschauer",
};

interface Entry extends ChatPerson {
  group: Group;
  /** hat seit dem Öffnen im Chat geschrieben */
  active: boolean;
}

interface Props {
  channel: string;
  /** Anzeigename des Streamers (steht immer oben, auch wenn er nicht schreibt) */
  channelName?: string;
  onOpen(p: ChatPerson, e: MouseEvent, whisper?: boolean): void;
  onMention(name: string): void;
  onClose(): void;
}

/** Nachricht mit Emotes (kompakt, für den Verlauf in der Liste) */
function MsgText({ channel, text, emotes }: { channel: string; text: string; emotes?: string }) {
  return (
    <>
      {tokenize(channel, text, emotes).map((tk, i) =>
        tk.t === "emote" ? (
          <img key={i} className="cl-emote" src={tk.e.url} srcSet={tk.e.srcset} alt={tk.e.name} title={tk.e.name} />
        ) : tk.t === "mention" ? (
          <b key={i}>{tk.v}</b>
        ) : (
          <span key={i}>{tk.v}</span>
        ),
      )}
    </>
  );
}

/** Aufgeklappter Verlauf eines Nutzers in der Liste */
function RowHistory({ channel, person, onCard }: { channel: string; person: ChatPerson; onCard(e: MouseEvent, whisper?: boolean): void }) {
  const t = useT();
  useChatVersion();
  const { items, logState } = useUserHistory(person.login, channel, channel);
  const shown = items.slice(0, 30);
  return (
    <div className="cl-history" onClick={(e) => e.stopPropagation()}>
      {shown.length === 0 && logState !== "loading" && <div className="hint small">{t("Keine Nachrichten gefunden.")}</div>}
      {shown.map((m) => (
        <div key={m.id} className={`cl-msg ${m.deleted ? "deleted" : ""}`}>
          <span className="ts">{historyTime(m.time, locale())}</span>
          <MsgText channel={channel} text={m.text} emotes={m.emotes} />
        </div>
      ))}
      {logState === "loading" && <div className="hint small">{t("Lade ältere Nachrichten…")}</div>}
      {items.length > shown.length && (
        <button className="link small" onClick={(e) => onCard(e)}>
          {t("Alle {n} Nachrichten anzeigen", { n: items.length })}
        </button>
      )}
    </div>
  );
}

/** Wer ist im Chat? Unterteilt in Streamer > Mods > VIPs > Abonnenten > Zuschauer. */
export function ChatterList({ channel, channelName, onOpen, onMention, onClose }: Props) {
  const t = useT();
  const chatVersion = useChatVersion();
  const [roles, setRoles] = useState<Roles | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  /** Login, dessen Verlauf aufgeklappt ist */
  const [open, setOpen] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    invoke<Roles>("channel_roles", { channel })
      .then(setRoles)
      .catch(() => setRoles({ mods: [], vips: [], chatters: null, total: null }))
      .finally(() => setLoading(false));
  };
  useEffect(load, [channel]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const people = chat.people.get(channel);
  const roomId = chat.rooms.get(channel)?.roomId;

  const groups = useMemo(() => {
    const mods = new Set(roles?.mods ?? []);
    const vips = new Set(roles?.vips ?? []);
    const all = new Map<string, Entry>();
    const classify = (login: string, badges: [string, string][]): Group => {
      const has = (b: string) => badges.some(([s]) => s === b);
      if (login === channel || has("broadcaster")) return "broadcaster";
      if (has("moderator") || has("lead_moderator") || mods.has(login)) return "mod";
      if (has("vip") || vips.has(login)) return "vip";
      if (has("subscriber") || has("founder")) return "sub";
      return "viewer";
    };
    people?.forEach((p) => all.set(p.login, { ...p, group: classify(p.login, p.badges), active: true }));
    // Der Streamer gehört immer dazu – auch wenn er gerade nicht im Chat schreibt
    if (!all.has(channel)) {
      all.set(channel, {
        login: channel,
        displayName: channelName ?? channel,
        badges: [["broadcaster", "1"]],
        lastSeen: 0,
        group: "broadcaster",
        active: false,
      });
    }
    // Vollständige Liste (nur als Mod mit eigener App): auch stille Zuschauer
    for (const c of roles?.chatters ?? []) {
      if (all.has(c.login)) continue;
      all.set(c.login, {
        login: c.login,
        displayName: c.name || c.login,
        userId: c.id,
        badges: [],
        lastSeen: 0,
        group: classify(c.login, []),
        active: false,
      });
    }
    const q = search.trim().toLowerCase();
    const out = new Map<Group, Entry[]>();
    for (const e of all.values()) {
      if (q && !e.login.includes(q) && !e.displayName.toLowerCase().includes(q)) continue;
      const list = out.get(e.group) ?? [];
      list.push(e);
      out.set(e.group, list);
    }
    out.forEach((list) => list.sort((a, b) => a.displayName.localeCompare(b.displayName, locale(), { sensitivity: "base" })));
    return { out, count: all.size };
  }, [people, roles, channel, channelName, search, chatVersion]);

  const full = !!roles?.chatters;
  const badgeFor = (e: Entry) => {
    for (const [set, ver] of e.badges) {
      if (["broadcaster", "moderator", "lead_moderator", "vip", "subscriber", "founder"].includes(set)) {
        const b = findBadge(roomId, set, ver);
        if (b) return b;
      }
    }
    return undefined;
  };

  return (
    <div className="chatter-list">
      <div className="cl-head">
        <Icon name="users" size={16} />
        <b>{t("Im Chat")}</b>
        <span className="muted small">{(roles?.total ?? groups.count).toLocaleString(locale())}</span>
        <div className="spacer" />
        <button className="icon-btn" title={t("Aktualisieren")} disabled={loading} onClick={load}>
          <Icon name="refresh" size={15} />
        </button>
        <button className="icon-btn" title={t("Schließen (Esc)")} onClick={onClose}>
          <Icon name="close" size={15} />
        </button>
      </div>
      <input className="cl-search" autoFocus placeholder={t("Nutzer suchen…")} value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="cl-body">
        {ORDER.map((g) => {
          const list = groups.out.get(g);
          if (!list?.length) return null;
          return (
            <div key={g} className="cl-group">
              <div className="cl-group-title">
                {t(TITLES[g])} <span className="muted">({list.length.toLocaleString(locale())})</span>
              </div>
              {list.slice(0, 500).map((e) => {
                const b = badgeFor(e);
                const isOpen = open === e.login;
                return (
                  <div key={e.login} className={`cl-entry ${isOpen ? "open" : ""}`}>
                  <div
                    className={`cl-row ${e.active ? "" : "silent"}`}
                    title={t("Klicken für den Verlauf")}
                    onClick={() => setOpen(isOpen ? null : e.login)}
                  >
                    <span className={`cl-caret ${isOpen ? "open" : ""}`}>▸</span>
                    {b ? <img className="cl-badge" src={b.url} srcSet={b.srcset} alt="" title={b.title} /> : <span className="cl-badge" />}
                    <span className="cl-name" style={{ color: nameColor(e.login, e.color) }}>
                      {e.displayName}
                    </span>
                    <span className="cl-actions">
                      <button
                        title={t("Erwähnen")}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          onMention(e.displayName);
                        }}
                      >
                        @
                      </button>
                      <button
                        title={t("Flüstern")}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          onOpen(e, ev, true);
                        }}
                      >
                        ✉
                      </button>
                      <button
                        title={t("Nutzerkarte öffnen")}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          onOpen(e, ev);
                        }}
                      >
                        ⋯
                      </button>
                    </span>
                  </div>
                  {isOpen && <RowHistory channel={channel} person={e} onCard={(ev, w) => onOpen(e, ev, w)} />}
                  </div>
                );
              })}
              {list.length > 500 && <div className="hint small">{t("… und {n} weitere – nutze die Suche.", { n: list.length - 500 })}</div>}
            </div>
          );
        })}
        {groups.count === 0 && <div className="hint">{loading ? t("Lade…") : t("Noch niemand hat geschrieben.")}</div>}
      </div>
      <div className="cl-foot muted small">
        {full
          ? t("Vollständige Liste über die offizielle Twitch-Schnittstelle (du bist hier Moderator).")
          : t(
              "Zeigt alle, die seit dem Öffnen im Chat geschrieben haben. Die vollständige Liste mit stillen Zuschauern gibt Twitch nur Moderatoren – mit eigener Twitch-App siehst du sie in Kanälen, in denen du Mod bist.",
            )}
      </div>
    </div>
  );
}
