// Kanal- und Kategoriesuche. Twitch gibt die große Suchabfrage der Webseite (`searchFor`) seit
// Dezember 2026 nur noch mit Integritäts-Nachweis heraus. Die einzelnen Abfragen dahinter sind
// frei: Vorschläge (live Kanäle, bekannte Namen), Kanalsuche und Kategoriesuche.
// Fällt eine davon aus, liefern die anderen weiter Ergebnisse.

type Gql = (query: string, variables: Record<string, unknown>) => Promise<any>;

const CHANNEL_FIELDS =
  "id login displayName profileImageURL(width: 70) stream { id } broadcastSettings { title game { name } }";
const GAME_FIELDS = "id name displayName boxArtURL(width: 52, height: 72)";

/** Rohdaten (Twitch-Nutzer und -Kategorien), beste Treffer zuerst. Fehler nur, wenn alles ausfällt. */
export async function searchTwitch(gql: Gql, q: string, channels: number, categories: number): Promise<{ users: any[]; games: any[] }> {
  const [sugg, users, games] = await Promise.allSettled([
    gql(
      `query NativSuggest($q: String!) { searchSuggestions(queryFragment: $q) { edges { node { text content {
        __typename ... on SearchSuggestionChannel { login } ... on SearchSuggestionCategory { game { ${GAME_FIELDS} } }
      } } } } }`,
      { q },
    ),
    channels > 0
      ? gql(`query NativSearchUsers($q: String!, $n: Int) { searchUsers(userQuery: $q, first: $n) { edges { node { ${CHANNEL_FIELDS} } } } }`, { q, n: channels })
      : null,
    categories > 0
      ? gql(`query NativSearchCategories($q: String!, $n: Int) { searchCategories(query: $q, first: $n) { edges { node { ${GAME_FIELDS} } } } }`, { q, n: categories })
      : null,
  ]);
  const failed = [sugg, users, games].filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  const wanted = 1 + Number(channels > 0) + Number(categories > 0);
  if (failed.length === wanted) throw failed[0].reason;

  const nodes = (r: PromiseSettledResult<any>, field: string): any[] =>
    r.status === "fulfilled" ? (r.value?.[field]?.edges ?? []).map((e: any) => e?.node).filter(Boolean) : [];
  const hints = nodes(sugg, "searchSuggestions");

  // Kanäle: erst die Vorschläge, dann die Kanalsuche. Offline-Kanäle stehen in den Vorschlägen
  // nur als Text („Papaplatte“) – sieht er wie ein Kanalname aus, wird er nachgeschlagen.
  let outUsers: any[] = [];
  if (channels > 0) {
    const found = nodes(users, "searchUsers").filter((u) => u.login);
    const known = new Map<string, any>(found.map((u) => [u.login, u]));
    const order: string[] = [];
    for (const h of hints) {
      const login = h.content?.login ?? (h.content ? null : String(h.text ?? "").toLowerCase());
      if (login && /^\w{2,25}$/.test(login)) order.push(login);
    }
    // Twitchs Vorschläge sind unscharf („shy“ → jynxzi): Namen mit dem Suchtext zuerst
    const needle = q.toLowerCase().replace(/\W/g, "");
    const all = [...new Set([...order, ...known.keys()])];
    const hit = (l: string) => needle !== "" && l.includes(needle);
    const logins = [...all.filter(hit), ...all.filter((l) => !hit(l))].slice(0, channels);
    const missing = logins.filter((l) => !known.has(l));
    if (missing.length) {
      const r = await gql(`query NativSearchDetails($logins: [String!]) { users(logins: $logins) { ${CHANNEL_FIELDS} } }`, { logins: missing }).catch(() => null);
      for (const u of r?.users ?? []) if (u?.login) known.set(u.login, u);
    }
    outUsers = logins.map((l) => known.get(l)).filter(Boolean);
  }

  const byId = new Map<string, any>();
  for (const g of [...hints.map((h) => h.content?.game), ...nodes(games, "searchCategories")]) {
    if (g?.id && !byId.has(g.id)) byId.set(g.id, g);
  }
  return { users: outUsers, games: [...byId.values()].slice(0, categories) };
}
