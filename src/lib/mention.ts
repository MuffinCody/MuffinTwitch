// Erwähnungen: der Name des angemeldeten Kontos und die Highlight-Wörter aus den Einstellungen.
import { irc } from "./irc";
import { getSettings } from "./settings";

let cache = { key: "", re: null as RegExp | null };

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Wonach gerade gesucht wird – ändert sich bei Account-Wechsel und neuen Highlight-Wörtern */
export const mentionKey = () => `${irc.login ?? ""}|${getSettings().highlightWords}`;

/** Gruppe 1 = Zeichen davor, Gruppe 2 = Treffer (mit @, falls vorhanden). Nur ganze Wörter. */
function mentionRe(): RegExp | null {
  const key = mentionKey();
  if (cache.key !== key) {
    const [me, ...words] = [irc.login ?? "", ...getSettings().highlightWords.split(",")];
    const terms = [me, ...words].map((w) => w.trim()).filter(Boolean);
    cache = { key, re: terms.length ? new RegExp(`(^|\\W)(@?(?:${terms.map(escapeRe).join("|")}))(?!\\w)`, "gi") : null };
  }
  if (cache.re) cache.re.lastIndex = 0;
  return cache.re;
}

/** Kommt der eigene Name oder ein Highlight-Wort vor? */
export function isMention(text: string): boolean {
  return mentionRe()?.test(text) ?? false;
}

/** Kommt der eigene Name vor? Für eigene Nachrichten – dort sollen Highlight-Wörter nicht klingeln. */
export function hasOwnName(text: string): boolean {
  const me = irc.login?.toLowerCase();
  return !!me && splitMentions(text).some((p) => p.hit && p.v.replace(/^@/, "").toLowerCase() === me);
}

/** Text in normale und hervorzuhebende Stücke zerlegen */
export function splitMentions(text: string): { v: string; hit: boolean }[] {
  const re = mentionRe();
  if (!re) return [{ v: text, hit: false }];
  const out: { v: string; hit: boolean }[] = [];
  let pos = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index + m[1].length;
    if (start > pos) out.push({ v: text.slice(pos, start), hit: false });
    out.push({ v: m[2], hit: true });
    pos = start + m[2].length;
    // Das Trennzeichen danach darf zugleich vor dem nächsten Treffer stehen
    re.lastIndex = pos;
  }
  if (pos < text.length || !out.length) out.push({ v: text.slice(pos), hit: false });
  return out;
}
