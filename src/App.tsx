import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import logo from "./assets/logo.svg";
import { listen } from "@tauri-apps/api/event";
import { api, twitchApi, setOwnApp, type AuthInfo, type HelixGame, type HelixStream, type HelixUser, type Partner } from "./lib/api";
import { irc } from "./lib/irc";
import { joinChannel, leaveChannel, startChat } from "./lib/chat";
import { loadGlobalBadges, resetBadges } from "./lib/badges";
import { setSelfUser } from "./lib/seventv";
import { points } from "./lib/points";
import { getSettings, recordWatch, switchFavAccount, updateSettings, useSettings } from "./lib/settings";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useT } from "./lib/i18n";
import { actionForKey, isTyping, keyName, playerBus } from "./lib/shortcuts";
import { setFollowUser } from "./lib/follows";
import { MultiView, type Layout } from "./components/MultiView";
import type { TogetherActions } from "./components/TogetherBar";
import { loadTogether } from "./lib/together";
import { PlayerTile } from "./components/PlayerTile";
import { ChatPanel } from "./components/ChatPanel";
import { Sidebar } from "./components/Sidebar";
import { SettingsDialog, type SettingsTab } from "./components/SettingsDialog";
import { SearchBox } from "./components/SearchBox";
import { UserMenu } from "./components/UserMenu";
import { DropsButton } from "./components/DropsButton";
import { checkForUpdates, useUpdate } from "./lib/updates";
import { onRaidStarted, watchRaids } from "./lib/raids";
import { loadUserTwitchEmotes, resetUserTwitchEmotes } from "./lib/emotes";
import { BrowseView, type BrowseTarget } from "./components/BrowseView";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Icon } from "./components/Icon";

const MAX_STREAMS = 9;

/** Akzeptiert "name", "twitch.tv/name" oder komplette URLs. */
function normalizeLogin(input: string): string | null {
  let s = input.trim().toLowerCase();
  const m = /twitch\.tv\/([a-z0-9_]+)/.exec(s);
  if (m) s = m[1];
  s = s.replace(/^[@#]/, "");
  return /^[a-z0-9_]{1,25}$/.test(s) ? s : null;
}

export default function App() {
  const settings = useSettings();
  const t = useT();
  const [auth, setAuth] = useState<AuthInfo | null>(null);
  const [me, setMe] = useState<HelixUser | null>(null);
  const [channels, setChannels] = useState<string[]>(() =>
    getSettings().restoreChannels ? getSettings().lastChannels.slice(0, MAX_STREAMS) : [],
  );
  const [layout, setLayout] = useState<Layout>("grid");
  const [focused, setFocused] = useState<string | null>(null);
  const [audio, setAudio] = useState<string | null>(() => getSettings().lastChannels[0] ?? null);
  const [activeChat, setActiveChat] = useState<string | "*">(() => getSettings().lastChannels[0] ?? "*");
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
  const [fullscreen, setFullscreen] = useState<string | null>(null);
  const [multiMode, setMultiMode] = useState(false);
  /** Stream Together: Kanal → Partner */
  const [together, setTogether] = useState<Record<string, Partner[]>>({});
  /** Kanäle, die sich gerade den Chat mit den Partnern teilen */
  const [sharedChat, setSharedChat] = useState<Set<string>>(new Set());
  /** Twitch-User-ID → Nutzer (für Herkunft im geteilten Chat) */
  const [roomUsers, setRoomUsers] = useState<Record<string, HelixUser>>({});
  const [browse, setBrowse] = useState<BrowseTarget | null>(null);
  const [followed, setFollowed] = useState<HelixStream[]>([]);
  const [games, setGames] = useState<HelixGame[]>([]);
  const [streamInfo, setStreamInfo] = useState<Record<string, HelixStream>>({});
  const [avatars, setAvatars] = useState<Record<string, HelixUser>>({});
  const joined = useRef(new Set<string>());

  // ---------- Login ----------
  const loadAuth = useCallback(async () => {
    try {
      const a = await api.authGet();
      setOwnApp(a.app);
      setAuth(a);
      // Angemeldet, aber ohne bekannte ID: Favoriten lieber unverändert lassen
      if (!a.logged_in || a.user_id) switchFavAccount(a.logged_in ? a.user_id : null);
      irc.setCredentials(a.logged_in ? await api.chatCredentials() : null);
      resetBadges();
      resetUserTwitchEmotes();
      if (a.logged_in) loadUserTwitchEmotes();
      setSelfUser(a.logged_in ? a.user_id : null);
      if (a.logged_in) {
        loadGlobalBadges();
        if (a.user_id) twitchApi.usersById([a.user_id]).then((u) => setMe(u[0] ?? null)).catch(() => {});
        twitchApi.topGames(12).then(setGames).catch(() => {});
      } else {
        setMe(null);
        setFollowed([]);
        setGames([]);
      }
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    loadAuth().finally(() => startChat());
  }, [loadAuth]);

  // Login-Fenster meldet Erfolg
  useEffect(() => {
    const un = listen("auth-changed", () => {
      loadAuth();
      setShowSettings(false);
    });
    return () => {
      un.then((f) => f());
    };
  }, [loadAuth]);

  const login = () => api.authWebLogin().catch(() => setShowSettings(true));
  const logout = async () => {
    await api.authLogout();
    loadAuth();
  };

  // ---------- Fehler protokollieren ----------
  useEffect(() => {
    const onErr = (e: ErrorEvent) => api.logError(`window.onerror: ${e.message} @ ${e.filename}:${e.lineno}`).catch(() => {});
    const onRej = (e: PromiseRejectionEvent) => api.logError(`unhandledrejection: ${String(e.reason)}`).catch(() => {});
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, []);

  // ---------- Chat-Kanäle synchron halten ----------
  useEffect(() => {
    for (const c of channels)
      if (!joined.current.has(c)) {
        joined.current.add(c);
        joinChannel(c);
      }
    for (const c of [...joined.current])
      if (!channels.includes(c)) {
        joined.current.delete(c);
        leaveChannel(c);
      }
    updateSettings({ lastChannels: channels });
    if (activeChat !== "*" && !channels.includes(activeChat)) setActiveChat(channels[0] ?? "*");
    if (activeChat === "*" && channels.length === 1) setActiveChat(channels[0]);
    if (audio && !channels.includes(audio)) setAudio(channels[0] ?? null);
    if (focused && !channels.includes(focused)) setFocused(null);
  }, [channels]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- Kanalpunkte ----------
  useEffect(() => {
    points.setChannels(channels, !!auth?.logged_in);
  }, [channels.join(","), auth?.logged_in]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- Gefolgte Live-Kanäle (eigener Takt + Aktualisieren-Knopf) ----------
  const followedRef = useRef<HelixStream[]>([]);
  const [followLoading, setFollowLoading] = useState(false);
  const [followUpdated, setFollowUpdated] = useState<number | null>(null);
  const refreshFollowed = useCallback(async () => {
    if (!auth?.logged_in || !auth.user_id) return;
    setFollowLoading(true);
    try {
      const fol = await twitchApi.followedStreams(auth.user_id);
      followedRef.current = fol;
      setFollowed(fol);
      setFollowUpdated(Date.now());
      const known = fol.filter((f) => f.profile_image_url && !avatarsRef.current[f.user_login]);
      if (known.length) {
        setAvatars((prev) => {
          const next = { ...prev };
          for (const f of known)
            next[f.user_login] = { id: f.user_id, login: f.user_login, display_name: f.user_name, profile_image_url: f.profile_image_url! };
          return next;
        });
      }
      const need = fol.filter((f) => !f.profile_image_url).map((f) => f.user_login).filter((l) => !avatarsRef.current[l]);
      if (need.length) {
        const users = await twitchApi.usersByLogin(need);
        setAvatars((prev) => {
          const next = { ...prev };
          for (const u of users) next[u.login] = u;
          return next;
        });
      }
    } catch (e) {
      console.warn("Helix (gefolgt)", e);
    } finally {
      setFollowLoading(false);
    }
  }, [auth]);

  // Folgen-Knopf: nur mit twitch.tv-Login (Twitch-Webseiten-Token)
  useEffect(() => {
    setFollowUser(auth?.logged_in && auth.user_id ? auth.user_id : null, refreshFollowed);
  }, [auth, refreshFollowed]);

  useEffect(() => {
    refreshFollowed();
    const t = window.setInterval(refreshFollowed, Math.max(1, settings.followRefreshMin) * 60_000);
    return () => window.clearInterval(t);
  }, [refreshFollowed, settings.followRefreshMin]);

  const avatarsRef = useRef(avatars);
  avatarsRef.current = avatars;

  // ---------- Stream-Infos der offenen Kanäle/Favoriten (Helix, nur mit Login) ----------
  const refreshInfo = useCallback(async () => {
    if (!auth?.logged_in || !auth.user_id) return;
    try {
      const s = getSettings();
      const logins = [...new Set([...channels, ...s.favorites])];
      const info = await twitchApi.streamsByLogin(logins);
      const fol = followedRef.current;
      const map: Record<string, HelixStream> = {};
      for (const x of [...fol, ...info]) map[x.user_login] = x;
      setStreamInfo(map);

      const need = logins.filter((l) => !avatars[l]);
      if (need.length) {
        const users = await twitchApi.usersByLogin(need);
        setAvatars((prev) => {
          const next = { ...prev };
          for (const u of users) next[u.login] = u;
          return next;
        });
      }
    } catch (e) {
      console.warn("Helix", e);
    }
  }, [auth, channels, avatars]);

  const refreshRef = useRef(refreshInfo);
  refreshRef.current = refreshInfo;
  useEffect(() => {
    refreshRef.current();
    const t = window.setInterval(() => refreshRef.current(), 60000);
    return () => window.clearInterval(t);
  }, [auth, channels.join(","), settings.favorites.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- Stream Together: wer streamt mit wem? ----------
  useEffect(() => {
    if (!channels.length) return;
    let stale = false;
    const load = () =>
      loadTogether(channels, !!auth?.logged_in)
        .then((info) => {
          if (stale) return;
          setTogether(info.partners);
          setSharedChat(info.sharedChat);
          if (info.users.length) setRoomUsers((prev) => ({ ...prev, ...Object.fromEntries(info.users.map((u) => [u.id, u])) }));
        })
        .catch((e) => console.warn("Stream Together", e));
    load();
    const iv = window.setInterval(load, 60_000);
    return () => {
      stale = true;
      window.clearInterval(iv);
    };
  }, [auth?.logged_in, channels.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- Vollbild (eigener Modus statt Browser-Vollbild → kein Ruckeln) ----------
  useEffect(() => {
    getCurrentWindow().setFullscreen(!!fullscreen).catch(() => {});
    if (!fullscreen) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setFullscreen(null);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [fullscreen]);

  useEffect(() => {
    if (fullscreen && !channels.includes(fullscreen)) setFullscreen(null);
  }, [channels, fullscreen]);

  // ---------- Zuschau-Statistik (für "Zuletzt gesehen" / "Empfohlen") ----------
  useEffect(() => {
    channels.forEach((c) => recordWatch(c));
    const t = window.setInterval(() => {
      if (document.hidden) return;
      for (const c of channels) recordWatch(c, 1);
    }, 60_000);
    return () => window.clearInterval(t);
  }, [channels.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  // Beim Start (verzögert) still nach Updates suchen
  const update = useUpdate();
  useEffect(() => {
    if (!settings.autoUpdateCheck) return;
    const tm = window.setTimeout(() => checkForUpdates(true), 8000);
    return () => window.clearTimeout(tm);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const openSettings = (tab?: SettingsTab) => {
    setSettingsTab(tab);
    setShowSettings(true);
  };

  // ---------- Panels ein-/ausblenden ----------
  const toggleSidebar = () => updateSettings({ sidebarOpen: !getSettings().sidebarOpen });
  const toggleChat = () => updateSettings({ chatOpen: !getSettings().chatOpen });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === "b") {
        e.preventDefault();
        toggleSidebar();
      } else if (k === "j") {
        e.preventDefault();
        toggleChat();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---------- Player-Tastenkürzel (in den Einstellungen änderbar) ----------
  const shortcutRef = useRef<(e: KeyboardEvent) => void>(() => {});
  shortcutRef.current = (e) => {
    if (!settings.shortcutsEnabled || showSettings || e.ctrlKey || e.altKey || e.metaKey) return;
    if (isTyping(e) || channels.length === 0) return;
    const action = actionForKey(keyName(e));
    if (!action) return;
    e.preventDefault();
    // Fokus auf einem Knopf würde z. B. bei der Leertaste zusätzlich klicken
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
    const target =
      fullscreen ?? (audio && channels.includes(audio) ? audio : layout === "focus" && focused ? focused : channels[0]);
    switch (action) {
      case "fullscreen":
        setFullscreen((f) => (f ? null : target));
        setAudio(target);
        setActiveChat(target);
        break;
      case "chat":
        if (fullscreen) updateSettings({ fsChat: !settings.fsChat });
        else toggleChat();
        break;
      case "nextStream": {
        if (channels.length < 2) break;
        const next = channels[(channels.indexOf(target) + 1) % channels.length];
        setAudio(next);
        setActiveChat(next);
        if (fullscreen) setFullscreen(next);
        else if (layout === "focus") setFocused(next);
        break;
      }
      default:
        playerBus.emit(target, action);
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => shortcutRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---------- Aktionen ----------
  const openChannel = (raw: string, addRequested: boolean) => {
    const login = normalizeLogin(raw);
    if (!login) return;
    const add = addRequested || multiMode;
    setBrowse(null);
    setChannels((prev) => {
      if (!add) return [login];
      if (prev.includes(login)) return prev;
      return prev.length >= MAX_STREAMS ? prev : [...prev, login];
    });
    if (!add || channels.length === 0) {
      setAudio(login);
      setActiveChat(login);
    } else if (!channels.includes(login)) {
      setActiveChat("*");
    }
  };

  const closeChannel = (login: string) => setChannels((prev) => prev.filter((c) => c !== login));

  /** Multiview: zwei Streams tauschen die Plätze (per Maus gezogen). */
  // ---------- Raids ----------
  useEffect(() => {
    watchRaids(channels);
  }, [channels.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Mit raiden: Stream an derselben Stelle durch den Ziel-Kanal ersetzen (Layout, Ton und Chat gehen mit). */
  const raidAlong = (from: string, to: string) => {
    setChannels((prev) => {
      const i = prev.indexOf(from);
      if (i < 0) return prev;
      if (prev.includes(to)) return prev.filter((c) => c !== from);
      const next = [...prev];
      next[i] = to;
      return next;
    });
    setFocused((f) => (f === from ? to : f));
    setAudio((a) => (a === from ? to : a));
    setActiveChat((c) => (c === from ? to : c));
    setFullscreen((fs) => (fs === from ? to : fs));
  };
  /** Zu einem Partner wechseln: ist er schon offen, auswählen, sonst den Stream an seiner Stelle ersetzen. */
  const goToPartner = (from: string, to: string) => {
    if (!channels.includes(to)) return raidAlong(from, to);
    setAudio(to);
    setActiveChat(to);
    if (layout === "focus") setFocused(to);
    if (fullscreen) setFullscreen(to);
  };
  /** Partner neben die offenen Streams holen (so viele, wie noch passen). */
  const addPartners = (logins: string[]) => {
    setChannels((prev) => [...prev, ...logins.filter((l) => !prev.includes(l))].slice(0, MAX_STREAMS));
    setFullscreen(null);
  };
  const togetherActions = (from: string): TogetherActions => ({
    open: channels,
    free: MAX_STREAMS - channels.length,
    onGo: (to) => goToPartner(from, to),
    onAdd: addPartners,
  });

  const raidAlongRef = useRef(raidAlong);
  raidAlongRef.current = raidAlong;
  useEffect(
    () =>
      onRaidStarted((r) => {
        if (getSettings().autoRaid) raidAlongRef.current(r.from, r.to);
      }),
    [],
  );

  const moveChannel = (from: string, to: string) => {
    setChannels((prev) => {
      const i = prev.indexOf(from);
      const j = prev.indexOf(to);
      if (i < 0 || j < 0 || i === j) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
    // Fokus-Ansicht: Wer auf den großen Platz gezogen wird, wird groß
    if (layout === "focus") {
      const big = focused && channels.includes(focused) ? focused : channels[0];
      if (to === big) setFocused(from);
      else if (from === big) setFocused(to);
    }
  };

  const toggleFavorite = (login: string) => {
    const fav = getSettings().favorites;
    updateSettings({ favorites: fav.includes(login) ? fav.filter((f) => f !== login) : [...fav, login] });
  };

  // ---------- Chat-Breite per Ziehen ----------
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = getSettings().chatWidth;
    const move = (ev: MouseEvent) =>
      updateSettings({ chatWidth: Math.max(240, Math.min(700, startW + (startX - ev.clientX))) });
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const multi = channels.length > 1;
  const canAdd = channels.length < MAX_STREAMS;
  const favInfo: Record<string, HelixStream | undefined> = {};
  for (const f of settings.favorites) favInfo[f] = streamInfo[f];

  const renderTile = (login: string, style: CSSProperties) => (
    <ErrorBoundary name={`tile:${login}`} compact style={{ position: "absolute", ...style }}>
      <PlayerTile
        login={login}
        style={style}
        multi={multi}
        audible={!settings.audioFocus || !multi || audio === login}
        focused={layout === "focus" && (focused ?? channels[0]) === login && multi}
        info={streamInfo[login]}
        isFavorite={settings.favorites.includes(login)}
        authKey={auth?.logged_in ? `web:${auth.login}` : "anon"}
        together={settings.showTogether ? together[login] : undefined}
        togetherActions={togetherActions(login)}
        channelId={streamInfo[login]?.user_id ?? avatars[login]?.id}
        onRaidAlong={(to) => raidAlong(login, to)}
        fullscreen={fullscreen === login}
        onFullscreen={() => {
          setFullscreen((f) => (f === login ? null : login));
          setAudio(login);
          setActiveChat(login);
        }}
        onAudio={() => setAudio(login)}
        onClose={() => closeChannel(login)}
        onFocus={() => {
          setFocused(login);
          setLayout("focus");
          setAudio(login);
        }}
        onChat={() => {
          setActiveChat(login);
          // Im Vollbild: Chat-Overlay ein-/ausblenden
          if (fullscreen === login) updateSettings({ fsChat: !settings.fsChat });
          else if (!settings.chatOpen) updateSettings({ chatOpen: true });
        }}
        onToggleFavorite={() => toggleFavorite(login)}
      />
    </ErrorBoundary>
  );

  const chatPanel = (onHide: () => void) => (
    <ChatPanel
      channels={channels}
      active={activeChat}
      onActive={setActiveChat}
      loggedIn={!!auth?.logged_in}
      userId={auth?.user_id ?? null}
      onLogin={login}
      onHide={onHide}
      channelAvatars={Object.fromEntries(channels.map((c) => [c, avatars[c]?.profile_image_url]))}
      channelInfo={Object.fromEntries(
        channels.map((c) => {
          const st = streamInfo[c];
          return [
            c,
            {
              name: st?.user_name ?? avatars[c]?.display_name ?? c,
              avatar: avatars[c]?.profile_image_url,
              live: !!st,
              game: st?.game_name || undefined,
              viewers: st?.viewer_count,
            },
          ];
        }),
      )}
      onOpenSettings={() => openSettings("chat")}
      roomUsers={roomUsers}
      together={settings.showTogether ? together : {}}
      sharedChat={sharedChat}
      togetherActions={togetherActions}
      onOpenChannel={(l) => openChannel(l, false)}
    />
  );

  return (
    <div className={fullscreen ? "app fs" : "app"}>
      {!fullscreen && <header className="topbar">
        <button
          className="brand"
          title={settings.sidebarOpen ? t("Kanalliste ausblenden (Strg+B)") : t("Kanalliste einblenden (Strg+B)")}
          onClick={toggleSidebar}
        >
          <img src={logo} width={28} height={26} alt="Peekaro" draggable={false} />
        </button>
        <SearchBox
          loggedIn={!!auth?.logged_in}
          canAdd={canAdd}
          multiMode={multiMode}
          onOpen={openChannel}
          onGame={(g) => setBrowse({ kind: "game", game: g })}
          normalize={normalizeLogin}
        />
        <button
          className={`multi-btn ${multiMode ? "on" : ""}`}
          title={
            multiMode
              ? t("Multiview-Modus an: Kanäle werden hinzugefügt statt ersetzt (klicken zum Ausschalten)")
              : t("Multiview-Modus: Kanäle hinzufügen statt ersetzen")
          }
          onClick={() => setMultiMode((m) => !m)}
        >
          <Icon name="multiview" size={16} />
          <span>Multiview</span>
          {channels.length > 0 && <span className="multi-count">{channels.length}/{MAX_STREAMS}</span>}
        </button>
        <div className="spacer" />
        {multi && (
          <div className="seg">
            <button className={layout === "grid" ? "on" : ""} onClick={() => setLayout("grid")} title={t("Raster")}>
              <Icon name="grid" size={14} />
            </button>
            <button
              className={layout === "focus" ? "on" : ""}
              onClick={() => {
                setLayout("focus");
                if (!focused) setFocused(audio ?? channels[0]);
              }}
              title={t("Fokus (ein großer Stream)")}
            >
              <Icon name="focus" size={14} />
            </button>
          </div>
        )}
        {(update.kind === "available" || update.kind === "downloading" || update.kind === "installing") && (
          <button className="update-pill" onClick={() => openSettings("general")} title={t("Update ansehen und installieren")}>
            <Icon name="refresh" size={14} />
            {update.kind === "available" ? t("Update {v}", { v: update.version }) : t("Update läuft…")}
          </button>
        )}
        {auth?.logged_in && <DropsButton />}
        <UserMenu auth={auth} me={me} onLogin={login} onLogout={logout} onSettings={() => openSettings()} />
      </header>}

      <div className="main">
        {settings.sidebarOpen && !fullscreen && (
          <ErrorBoundary name="sidebar">
            <Sidebar
              followed={followed}
              followLoading={followLoading}
              followUpdated={followUpdated}
              onRefreshFollowed={refreshFollowed}
              favorites={settings.favorites}
              favInfo={favInfo}
              avatars={avatars}
              loggedIn={!!auth?.logged_in}
              openChannels={channels}
              onOpen={openChannel}
              onRemoveFavorite={toggleFavorite}
              onHide={toggleSidebar}
              games={games}
              onGame={(g) => setBrowse({ kind: "game", game: g })}
              onAllCategories={() => setBrowse({ kind: "categories" })}
            />
          </ErrorBoundary>
        )}

        <div className="center">
          <MultiView
            channels={channels}
            layout={layout}
            focused={focused}
            fullscreen={fullscreen}
            renderTile={renderTile}
            onMove={moveChannel}
            empty={
              <div className="empty">
                <h1>{t("Willkommen bei Peekaro")}</h1>
                <p>{t("Suche oben nach einem Kanal oder wähle links einen Favoriten bzw. eine Kategorie.")}</p>
                <p className="muted">
                  {t("Mit")} <b>＋</b> {t("oder")} <kbd>{t("Strg")}</kbd>{t("+Klick schaust du bis zu {n} Streams gleichzeitig.", { n: MAX_STREAMS })}
                </p>
              </div>
            }
          />
          {!fullscreen && !settings.sidebarOpen && (
            <button className="edge-handle left" title={t("Kanalliste einblenden (Strg+B)")} onClick={toggleSidebar}>
              <Icon name="panel-left" />
            </button>
          )}
          {!fullscreen && !settings.chatOpen && (
            <button className="edge-handle right" title={t("Chat einblenden (Strg+J)")} onClick={toggleChat}>
              <Icon name="panel-right" />
            </button>
          )}
          {browse && !fullscreen && (
            <ErrorBoundary name="browse">
              <BrowseView
                target={browse}
                canAdd={canAdd}
                onNavigate={setBrowse}
                onOpen={openChannel}
                onClose={() => setBrowse(null)}
              />
            </ErrorBoundary>
          )}
        </div>

        {settings.chatOpen && !fullscreen && (
          <>
            <div className="resizer" onMouseDown={startResize} />
            <ErrorBoundary name="chat">{chatPanel(toggleChat)}</ErrorBoundary>
          </>
        )}

        {/* Chat im Vollbild: halbtransparent über dem Video */}
        {fullscreen && settings.fsChat && (
          <div className="fs-chat">
            <ErrorBoundary name="fs-chat">{chatPanel(() => updateSettings({ fsChat: false }))}</ErrorBoundary>
          </div>
        )}
      </div>

      {showSettings && (
        <SettingsDialog auth={auth} initialTab={settingsTab} onClose={() => setShowSettings(false)} onAuthChanged={loadAuth} />
      )}
    </div>
  );
}
