// Nachrichten-Verlauf eines Nutzers: was er seit dem Öffnen geschrieben hat
// (inkl. geladenem Chatverlauf) plus ältere Nachrichten aus öffentlichen Logs
// (logs.ivr.fi, nur für dort geloggte Kanäle). Für Nutzerkarte und Zuschauerliste.

import { useEffect, useState } from "react";
import { chat, type ChatMsg } from "./chat";
import { getSettings } from "./settings";

export interface HistoryMsg {
  id: string;
  text: string;
  time: number;
  channel: string;
  emotes?: string;
  deleted?: boolean;
}

export type LogState = "idle" | "loading" | "done" | "none";

// Logs pro Kanal/Nutzer einmal pro Sitzung laden
const logCache = new Map<string, Promise<HistoryMsg[]>>();

function loadLogs(channel: string, login: string): Promise<HistoryMsg[]> {
  const key = `${channel}/${login}`;
  let p = logCache.get(key);
  if (!p) {
    p = fetch(`https://logs.ivr.fi/channel/${encodeURIComponent(channel)}/user/${encodeURIComponent(login)}?json=1&reverse=1`)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const d = await r.json();
        return (d?.messages ?? [])
          .filter((m: any) => m.text)
          .slice(0, 150)
          .map((m: any) => ({
            id: m.id,
            text: m.text,
            time: new Date(m.timestamp).getTime(),
            channel,
            emotes: m.tags?.emotes || undefined,
          }));
      })
      .catch(() => {
        logCache.delete(key);
        return [];
      });
    logCache.set(key, p);
  }
  return p;
}

/**
 * Verlauf eines Nutzers, neueste zuerst.
 * `channel`: nur diesen Kanal; ohne Kanal alle offenen Chats (Logs dann aus `logChannel`).
 */
export function useUserHistory(login: string, channel: string | null, logChannel: string) {
  const [logs, setLogs] = useState<{ state: LogState; items: HistoryMsg[] }>({ state: "idle", items: [] });

  useEffect(() => {
    if (!getSettings().loadUserLogs) return;
    let cancelled = false;
    setLogs({ state: "loading", items: [] });
    loadLogs(logChannel, login).then((items) => !cancelled && setLogs({ state: items.length ? "done" : "none", items }));
    return () => {
      cancelled = true;
    };
  }, [logChannel, login]);

  const source = channel ? chat.messages.get(channel) ?? [] : chat.mixed;
  const session: HistoryMsg[] = source
    .filter((m) => m.login === login && m.kind !== "system")
    .map((m: ChatMsg) => ({
      id: m.id,
      text: m.systemText ?? m.text,
      time: m.time,
      channel: m.channel,
      emotes: m.systemText ? undefined : m.emotes,
      deleted: m.deleted,
    }));
  const seen = new Set(session.map((m) => m.id));
  const items = [...session, ...logs.items.filter((m) => !seen.has(m.id))].sort((a, b) => b.time - a.time);
  return { items, logState: logs.state };
}

/** Uhrzeit, bei älteren Tagen mit Datum */
export function historyTime(t: number, loc: string) {
  const d = new Date(t);
  const time = d.toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString(loc, { day: "2-digit", month: "2-digit" })} ${time}`;
}
