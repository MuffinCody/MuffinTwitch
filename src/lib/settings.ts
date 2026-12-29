import { useSyncExternalStore } from "react";

export interface FavGame {
  id: string;
  name: string;
  box_art_url: string;
}

export interface Settings {
  /** Sprache der Oberfläche */
  language: "de" | "en";
  chatFontSize: number;
  showTimestamps: boolean;
  chatWidth: number;
  sidebarOpen: boolean;
  /** Im Multiview nur den ausgewählten Stream hörbar machen */
  audioFocus: boolean;
  /** Niedrige Latenz (aggressiveres Aufholen) */
  lowLatency: boolean;
  defaultQuality: "auto" | "source";
  /** Zurückspulen in Live-Streams an/aus */
  rewindEnabled: boolean;
  /** Zurückspulen: im lokalen Puffer oder über das laufende VOD (rewind.ts) */
  rewindMode: "buffer" | "vod";
  /** Lokaler Puffer: so viele Minuten bleiben zum Zurückspulen im Speicher */
  rewindMinutes: number;
  /** Lokaler Puffer: höchstens so viel Arbeitsspeicher (MB) pro Stream */
  rewindMaxMB: number;
  /** Lieblingskanäle des Accounts `favAccount` (mit favGames beim Wechsel ausgetauscht) */
  favorites: string[];
  /** Zu wem favorites/favGames gerade gehören: Twitch-ID, "" = abgemeldet, null = noch niemand */
  favAccount: string | null;
  /** Favoriten der anderen Accounts (Twitch-ID → Listen) */
  accountFavs: Record<string, { favorites: string[]; favGames: FavGame[] }>;
  volume: number;
  emoteScale: number;
  chatOpen: boolean;
  /** Chat im Vollbild als Overlay anzeigen */
  fsChat: boolean;
  /** Gefolgte Live-Kanäle automatisch aktualisieren (Minuten) */
  followRefreshMin: number;
  /** Zuletzt geöffnete Kanäle (werden beim Start wiederhergestellt) */
  lastChannels: string[];

  // Chat-Darstellung
  chatFontFamily: string;
  chatLineSpacing: number;
  chatAltRows: boolean;
  showBadges: boolean;
  show7tvPaints: boolean;
  /** Fernseher: Chat neben dem Video anzeigen */
  tvChat: boolean;
  /** Fernseher: Schriftgröße des Chats */
  tvChatSize: "s" | "m" | "l";
  /** Fernseher: Chat links oder rechts vom Video */
  tvChatSide: "left" | "right";
  /** Fernseher: Chat neben dem Video oder als Fenster im Video */
  tvChatMode: "side" | "overlay";
  /** Fernseher: Breite des Chats */
  tvChatWidth: "s" | "m" | "l";
  /** Fernseher, Chat im Video: Höhe, oben/unten, Hintergrund */
  tvChatHeight: "s" | "m" | "l";
  tvChatVPos: "top" | "bottom";
  tvChatBg: "none" | "light" | "dark";
  // Chat-Verhalten
  mentionSound: boolean;
  mentionVolume: number;
  /** Ton bei Erwähnungen: ID aus MENTION_SOUNDS oder ownSounds (sound.ts) */
  mentionSoundId: string;
  /** Eigene Sounddateien (Inhalt liegt in IndexedDB) */
  ownSounds: { id: string; name: string }[];
  /** Zusätzliche Wörter, die wie eine Erwähnung markiert werden (kommagetrennt) */
  highlightWords: string;
  /** Nachrichten um X Sekunden verzögern (z. B. passend zur Stream-Verzögerung) */
  chatDelay: number;
  /** Max. neue Nachrichten pro Sekunde (0 = unbegrenzt) */
  chatMaxRate: number;
  pauseOnHover: boolean;
  /** Beim Öffnen die letzten Nachrichten laden (recent-messages.robotty.de) */
  loadChatHistory: boolean;
  /** Im Nutzer-Fenster ältere Nachrichten aus öffentlichen Logs laden (logs.ivr.fi) */
  loadUserLogs: boolean;

  autoClaimPoints: boolean;
  /** Fertige Drops automatisch einsammeln */
  autoClaimDrops: boolean;
  browseLanguage: string;

  /** Sortierung der gefolgten Live-Kanäle */
  followSort: "viewers" | "recent" | "recommended";
  /** Lokale Zuschau-Statistik pro Kanal (für "Zuletzt gesehen" / "Empfohlen") */
  watchStats: Record<string, { last: number; minutes: number }>;
  /** Lieblingskategorien */
  favGames: FavGame[];
  /** Kategorien in der Seitenleiste: Top oder nur Favoriten */
  categoryFilter: "top" | "fav";
  /** Tastenkürzel für den Player (Aktion → Taste, "" = aus) */
  shortcuts: Record<string, string>;
  shortcutsEnabled: boolean;
  /** Beim Start die zuletzt geöffneten Kanäle wieder öffnen */
  restoreChannels: boolean;
  /** beim Start nach Updates suchen */
  autoUpdateCheck: boolean;
  /** Stream Together: Partner im Player und über dem Chat anzeigen */
  showTogether: boolean;
  /** Bei Raids automatisch zum Ziel-Kanal wechseln (wie auf twitch.tv) */
  autoRaid: boolean;
}

const DEFAULTS: Settings = {
  // Beim ersten Start: Sprache von Windows übernehmen
  language: (typeof navigator !== "undefined" && (navigator.language || "de").toLowerCase().startsWith("de")) ? "de" : "en",
  chatFontSize: 14,
  showTimestamps: false,
  chatWidth: 340,
  sidebarOpen: true,
  audioFocus: true,
  lowLatency: true,
  defaultQuality: "auto",
  rewindEnabled: true,
  rewindMode: "buffer",
  rewindMinutes: 2,
  rewindMaxMB: 300,
  favorites: [],
  favAccount: null,
  accountFavs: {},
  volume: 0.6,
  emoteScale: 1,
  chatOpen: true,
  fsChat: true,
  followRefreshMin: 10,
  lastChannels: [],
  chatFontFamily: "Segoe UI",
  chatLineSpacing: 1.6,
  chatAltRows: false,
  showBadges: true,
  show7tvPaints: true,
  tvChat: true,
  tvChatSize: "m",
  tvChatSide: "right",
  tvChatMode: "side",
  tvChatWidth: "m",
  tvChatHeight: "m",
  tvChatVPos: "bottom",
  tvChatBg: "light",
  mentionSound: true,
  mentionVolume: 0.5,
  mentionSoundId: "ding",
  ownSounds: [],
  highlightWords: "",
  chatDelay: 0,
  chatMaxRate: 0,
  pauseOnHover: false,
  loadChatHistory: true,
  loadUserLogs: true,
  autoClaimPoints: true,
  autoClaimDrops: true,
  browseLanguage: "",
  followSort: "viewers",
  watchStats: {},
  favGames: [],
  categoryFilter: "top",
  shortcuts: {},
  shortcutsEnabled: true,
  restoreChannels: true,
  autoUpdateCheck: true,
  showTogether: true,
  autoRaid: false,
};

/** Merkt, dass ein Kanal gerade geschaut wird (+ Minuten). */
export function recordWatch(login: string, minutes = 0) {
  const prev = current.watchStats[login] ?? { last: 0, minutes: 0 };
  updateSettings({
    watchStats: { ...current.watchStats, [login]: { last: Date.now(), minutes: prev.minutes + minutes } },
  });
}

/**
 * Favoriten auf den angemeldeten Account umstellen (null = abgemeldet). Die bisherigen Listen
 * werden für ihren Account aufgehoben. Favoriten, die noch niemandem gehören (aus Versionen vor
 * 0.4.15 oder vor der ersten Anmeldung), bekommt der erste Account, der sich anmeldet.
 */
export function switchFavAccount(userId: string | null) {
  const from = current.favAccount;
  const to = userId ?? "";
  if (from === to) return;
  if (from === null) {
    if (to) updateSettings({ favAccount: to });
    return;
  }
  const accountFavs = { ...current.accountFavs, [from]: { favorites: current.favorites, favGames: current.favGames } };
  const next = accountFavs[to];
  delete accountFavs[to];
  updateSettings({ favAccount: to, accountFavs, favorites: next?.favorites ?? [], favGames: next?.favGames ?? [] });
}

export function toggleFavGame(g: FavGame) {
  const has = current.favGames.some((x) => x.id === g.id);
  updateSettings({
    favGames: has
      ? current.favGames.filter((x) => x.id !== g.id)
      : [...current.favGames, { id: g.id, name: g.name, box_art_url: g.box_art_url }],
  });
}

export const CHAT_FONTS = [
  "Segoe UI",
  "Inter",
  "Roboto",
  "Arial",
  "Verdana",
  "Tahoma",
  "Trebuchet MS",
  "Calibri",
  "Consolas",
  "Comic Sans MS",
];

const KEY = "nativ.settings.v1";

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return { ...DEFAULTS };
}

let current = load();
const listeners = new Set<() => void>();

export function subscribeSettings(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function getSettings() {
  return current;
}

export function updateSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}
