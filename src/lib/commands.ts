// Chat-Befehle (/w, /ban, /raid …). Twitch nimmt außer /me keine Befehle mehr über den Chat an –
// ausgeführt wird über die offizielle API der eigenen Twitch-App (chat_commands.rs).
import { invoke } from "@tauri-apps/api/core";
import { chat } from "./chat";

export type CommandGroup = "user" | "mod" | "broadcaster";

export interface ChatCommand {
  name: string;
  /** Weitere Namen, z. B. /so für /shoutout */
  aliases?: string[];
  /** Argumente zum Anzeigen, z. B. "<Name> [Sekunden] [Grund]" */
  args: string;
  /** Beschreibung (deutsch, Übersetzungsschlüssel) */
  desc: string;
  group: CommandGroup;
}

export const COMMANDS: ChatCommand[] = [
  { name: "help", args: "", desc: "Alle Befehle anzeigen", group: "user" },
  { name: "me", args: "<Text>", desc: "Nachricht als Aktion (kursiv in Namensfarbe)", group: "user" },
  { name: "w", aliases: ["whisper"], args: "<Name> <Nachricht>", desc: "Flüstern", group: "user" },
  { name: "user", args: "<Name>", desc: "Benutzerkarte öffnen", group: "user" },
  { name: "color", args: "<Farbe>", desc: "Namensfarbe ändern (Name oder #RRGGBB mit Turbo/Prime)", group: "user" },
  { name: "clip", args: "[Titel]", desc: "Clip der letzten 30 Sekunden erstellen", group: "user" },
  { name: "block", args: "<Name>", desc: "Benutzer blockieren", group: "user" },
  { name: "unblock", args: "<Name>", desc: "Blockierung aufheben", group: "user" },
  { name: "timeout", args: "<Name> [Dauer] [Grund]", desc: "Stummschalten (Standard 10 min; z. B. 30, 5m, 1h, 1d)", group: "mod" },
  { name: "untimeout", args: "<Name>", desc: "Stummschaltung aufheben", group: "mod" },
  { name: "ban", args: "<Name> [Grund]", desc: "Bannen", group: "mod" },
  { name: "unban", args: "<Name>", desc: "Bann aufheben", group: "mod" },
  { name: "warn", args: "<Name> <Grund>", desc: "Verwarnen", group: "mod" },
  { name: "clear", args: "", desc: "Chat für alle leeren", group: "mod" },
  { name: "slow", args: "[Sekunden]", desc: "Slow-Mode an (Standard 30 s)", group: "mod" },
  { name: "slowoff", args: "", desc: "Slow-Mode aus", group: "mod" },
  { name: "followers", args: "[Dauer]", desc: "Nur Follower (z. B. 10m, 1d)", group: "mod" },
  { name: "followersoff", args: "", desc: "Follower-Modus aus", group: "mod" },
  { name: "subscribers", args: "", desc: "Nur Abonnenten", group: "mod" },
  { name: "subscribersoff", args: "", desc: "Abonnenten-Modus aus", group: "mod" },
  { name: "emoteonly", args: "", desc: "Nur Emotes", group: "mod" },
  { name: "emoteonlyoff", args: "", desc: "Nur-Emotes aus", group: "mod" },
  { name: "uniquechat", args: "", desc: "Keine doppelten Nachrichten", group: "mod" },
  { name: "uniquechatoff", args: "", desc: "Unique-Chat aus", group: "mod" },
  { name: "announce", args: "<Nachricht>", desc: "Ankündigung (auch announceblue/green/orange/purple)", group: "mod" },
  { name: "announceblue", args: "<Nachricht>", desc: "Ankündigung in Blau", group: "mod" },
  { name: "announcegreen", args: "<Nachricht>", desc: "Ankündigung in Grün", group: "mod" },
  { name: "announceorange", args: "<Nachricht>", desc: "Ankündigung in Orange", group: "mod" },
  { name: "announcepurple", args: "<Nachricht>", desc: "Ankündigung in Lila", group: "mod" },
  { name: "shoutout", aliases: ["so"], args: "<Kanal>", desc: "Shoutout für einen Kanal", group: "mod" },
  { name: "shield", args: "", desc: "Schutzmodus an", group: "mod" },
  { name: "shieldoff", args: "", desc: "Schutzmodus aus", group: "mod" },
  { name: "raid", args: "<Kanal>", desc: "Raid starten", group: "broadcaster" },
  { name: "unraid", args: "", desc: "Raid abbrechen", group: "broadcaster" },
  { name: "vip", args: "<Name>", desc: "VIP vergeben", group: "broadcaster" },
  { name: "unvip", args: "<Name>", desc: "VIP entziehen", group: "broadcaster" },
  { name: "mod", args: "<Name>", desc: "Zum Moderator machen", group: "broadcaster" },
  { name: "unmod", args: "<Name>", desc: "Moderator entziehen", group: "broadcaster" },
  { name: "marker", args: "[Beschreibung]", desc: "Stream-Marker setzen", group: "broadcaster" },
];

const BY_NAME = new Map<string, ChatCommand>();
for (const c of COMMANDS) for (const n of [c.name, ...(c.aliases ?? [])]) BY_NAME.set(n, c);

/** Befehle, deren Name mit dem Getippten beginnt (für die Vorschläge beim Tippen von "/") */
export function suggestCommands(input: string): ChatCommand[] {
  const m = /^\/(\w*)$/.exec(input);
  if (!m) return [];
  const p = m[1].toLowerCase();
  return COMMANDS.filter((c) => c.name.startsWith(p) || c.aliases?.some((a) => a.startsWith(p)));
}

export type CommandResult = { handled: false } | { handled: true; openUser?: string };

/**
 * Chat-Eingabe als Befehl ausführen. `handled: false` → normal als Nachricht senden
 * (kein Befehl, oder /me, das Twitch weiterhin über den Chat annimmt).
 */
export function runCommand(channel: string, input: string): CommandResult {
  const text = input.trim();
  if (!text.startsWith("/") || text.startsWith("/me ")) return { handled: false };
  const [head, ...args] = text.slice(1).split(/\s+/);
  const name = head.toLowerCase();
  const cmd = BY_NAME.get(name);
  if (!cmd) {
    chat.system(channel, "Unbekannter Befehl /{name} – /help zeigt alle", { name });
    return { handled: true };
  }
  if (cmd.name === "help") {
    chat.system(channel, "Befehle: {list}", { list: COMMANDS.map((c) => `/${c.name}`).join(" ") });
    return { handled: true };
  }
  if (cmd.name === "user") {
    if (!args[0]) chat.system(channel, "Fehlt: Benutzername");
    return { handled: true, openUser: args[0]?.replace(/^@/, "").toLowerCase() };
  }
  const roomId = chat.rooms.get(channel)?.roomId;
  if (!roomId) {
    chat.system(channel, "Kanal noch nicht verbunden – kurz warten und erneut versuchen");
    return { handled: true };
  }
  invoke<string>("chat_command", { channelId: roomId, command: name, args })
    .then((ok) => chat.system(channel, "✓ {msg}", { msg: ok }))
    .catch((e) => chat.system(channel, "✗ /{name}: {msg}", { name, msg: String(e) }));
  return { handled: true };
}
