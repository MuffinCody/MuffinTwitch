// Stream Together: Wer streamt gerade gemeinsam?
// Twitch kennt dafür zwei getrennte Dinge, die oft, aber nicht immer zusammen auftreten:
//  * collaboration: die eigentliche Stream-Together-Gruppe (geht ohne Login)
//  * sharedChatSession: geteilter Chat (nur mit Login)
// Mitglieder einer Gruppe können auch offline sein.

import { twitchApi, type HelixUser, type Partner } from "./api";

export interface TogetherInfo {
  /** Kanal → alle anderen in der Gruppe, laufende Streams zuerst */
  partners: Record<string, Partner[]>;
  /** Kanäle, die sich gerade den Chat teilen */
  sharedChat: Set<string>;
  /** Alle bekannten Nutzer (Herkunft von Nachrichten im geteilten Chat) */
  users: HelixUser[];
}

/** Gruppe und geteilten Chat zusammenführen: ohne den Kanal selbst, ohne Doppelte, live zuerst */
export function mergePartners(selfId: string, group: Partner[], chat: Partner[]): Partner[] {
  const byId = new Map<string, Partner>();
  for (const p of [...group, ...chat]) if (p.id !== selfId && !byId.has(p.id)) byId.set(p.id, p);
  return [...byId.values()].sort((a, b) => Number(b.live) - Number(a.live) || b.viewers - a.viewers);
}

export async function loadTogether(logins: string[], loggedIn: boolean): Promise<TogetherInfo> {
  const groups = await twitchApi.collaborations(logins);
  const chats = await Promise.all(
    groups.map((g) => (loggedIn ? twitchApi.sharedChatParticipants(g.id).catch(() => null) : null)),
  );

  const known = new Map<string, Partner>();
  for (const g of groups) for (const p of g.members) known.set(p.id, p);
  const missing = [...new Set(chats.flatMap((c) => c ?? []))].filter((id) => !known.has(id));
  if (missing.length) for (const p of await twitchApi.partnersById(missing).catch(() => [])) known.set(p.id, p);

  const partners: Record<string, Partner[]> = {};
  const sharedChat = new Set<string>();
  groups.forEach((g, i) => {
    const chat = (chats[i] ?? []).map((id) => known.get(id)).filter((p): p is Partner => !!p);
    if (chat.length > 1) sharedChat.add(g.login);
    const list = mergePartners(g.id, g.members, chat);
    if (list.length) partners[g.login] = list;
  });
  return { partners, sharedChat, users: [...known.values()] };
}
