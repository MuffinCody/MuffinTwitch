// Raids: Erkennt, wenn ein geöffneter Kanal einen anderen raidet (wie der
// Raid-Hinweis auf twitch.tv). Fragt dafür alle paar Sekunden die öffentlichen
// Raid-Daten der offenen Kanäle ab – das geht auch ohne Login.
//
// Offiziell „beitreten“ (joinRaid) lässt Twitch nur über die eigene Webseite zu
// (Integritäts-Nachweis). „Mit raiden“ wechselt deshalb einfach den Stream zum Ziel,
// genau wie twitch.tv einen beim Raid weiterleitet.

import { useEffect, useState } from "react";
import { api } from "./api";

export interface Raid {
  id: string;
  /** Kanal, der raidet */
  from: string;
  to: string;
  toName: string;
  toAvatar: string;
  viewers: number;
  /** Twitch hat den Raid gestartet (Countdown vorbei, Stream beendet) */
  started: boolean;
  seenAt: number;
}

const POLL_MS = 10_000;
/** So lange bleibt der Hinweis nach dem Start des Raids noch stehen */
const KEEP_AFTER_START_MS = 5 * 60_000;

const raids = new Map<string, Raid>(); // from-login → Raid
const dismissed = new Set<string>(); // Raid-IDs
const listeners = new Set<() => void>();
const startListeners = new Set<(r: Raid) => void>();
let channels: string[] = [];
let timer: number | undefined;

function notify() {
  listeners.forEach((l) => l());
}

async function poll() {
  const logins = [...new Set(channels)].slice(0, 100);
  if (!logins.length) return;
  try {
    const r = await api.gql<{ users: any[] }>(
      `query NativRaids($logins: [String!]) { users(logins: $logins) { login raid { id viewerCount targetChannel { id login displayName profileImageURL(width: 70) } } } }`,
      { logins },
    );
    let changed = false;
    const now = Date.now();
    for (const u of r.users ?? []) {
      if (!u?.login) continue;
      const from = u.login as string;
      const cur = raids.get(from);
      const raid = u.raid;
      if (raid?.id && raid.targetChannel?.login) {
        if (!cur || cur.id !== raid.id || cur.viewers !== raid.viewerCount) {
          raids.set(from, {
            id: raid.id,
            from,
            to: raid.targetChannel.login,
            toName: raid.targetChannel.displayName ?? raid.targetChannel.login,
            toAvatar: raid.targetChannel.profileImageURL ?? "",
            viewers: raid.viewerCount ?? 0,
            started: false,
            seenAt: cur && cur.id === raid.id ? cur.seenAt : now,
          });
          changed = true;
        }
      } else if (cur && !cur.started) {
        // Raid-Daten sind weg → Twitch hat den Raid ausgeführt (oder er wurde abgebrochen)
        const started = { ...cur, started: true, seenAt: now };
        raids.set(from, started);
        changed = true;
        if (!dismissed.has(cur.id)) startListeners.forEach((l) => l(started));
      } else if (cur && cur.started && now - cur.seenAt > KEEP_AFTER_START_MS) {
        raids.delete(from);
        changed = true;
      }
    }
    // Geschlossene Kanäle vergessen
    for (const from of [...raids.keys()]) {
      if (!channels.includes(from)) {
        raids.delete(from);
        changed = true;
      }
    }
    if (changed) notify();
  } catch {
    /* nächster Versuch */
  }
}

/** Welche Kanäle beobachtet werden (die offenen Streams). */
export function watchRaids(list: string[]) {
  channels = list;
  if (!list.length) {
    window.clearInterval(timer);
    timer = undefined;
    if (raids.size) {
      raids.clear();
      notify();
    }
    return;
  }
  if (timer === undefined) timer = window.setInterval(poll, POLL_MS);
  poll();
}

/** Raid-Hinweis ausblenden („Hierbleiben“). */
export function dismissRaid(r: Raid) {
  dismissed.add(r.id);
  raids.delete(r.from);
  notify();
}

/** Wird aufgerufen, sobald ein Raid tatsächlich startet (für „automatisch mit raiden“). */
export function onRaidStarted(cb: (r: Raid) => void) {
  startListeners.add(cb);
  return () => {
    startListeners.delete(cb);
  };
}

export function useRaid(login: string): Raid | null {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  const r = raids.get(login);
  return r && !dismissed.has(r.id) ? r : null;
}
