import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { api, type AuthInfo } from "../lib/api";
import { irc } from "../lib/irc";
import { switchFavAccount } from "../lib/settings";
import { loadGlobalBadges, resetBadges } from "../lib/badges";
import { setSelfUser } from "../lib/seventv";
import { loadUserTwitchEmotes, resetUserTwitchEmotes } from "../lib/emotes";

/** Anmeldestatus am Fernseher (eine Quelle für alle Bildschirme) */
let auth: AuthInfo | null = null;
const listeners = new Set<() => void>();

export async function reloadAuth() {
  try {
    const a = await api.authGet();
    auth = a;
    if (!a.logged_in || a.user_id) switchFavAccount(a.logged_in ? a.user_id : null);
    irc.setCredentials(a.logged_in ? await api.chatCredentials() : null);
    resetBadges();
    resetUserTwitchEmotes();
    setSelfUser(a.logged_in ? a.user_id : null);
    if (a.logged_in) {
      loadGlobalBadges();
      loadUserTwitchEmotes();
    }
  } catch {
    auth = auth ?? { logged_in: false, login: null, user_id: null, app: false, app_login: null, client_id: "" };
  }
  listeners.forEach((l) => l());
}

export function useTvAuth(): AuthInfo | null {
  useEffect(() => {
    if (!auth) reloadAuth();
    const un = listen("auth-changed", () => reloadAuth());
    return () => {
      un.then((f) => f());
    };
  }, []);
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => auth,
  );
}

export async function logout() {
  await api.authLogout().catch(() => {});
  await reloadAuth();
}

export interface TvCode {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

export const tvLogin = {
  start: () => invoke<TvCode>("tv_login_start"),
  /** "pending" solange der Code noch nicht eingegeben ist, sonst der Login-Name */
  poll: (deviceCode: string) => invoke<string>("tv_login_poll", { deviceCode }),
};
