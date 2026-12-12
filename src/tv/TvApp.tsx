import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { exit } from "@tauri-apps/api/app";
import type { HelixGame, HelixStream } from "../lib/api";
import { startChat } from "../lib/chat";
import { TvHome } from "./TvHome";
import { TvGame, TvSearch } from "./TvBrowse";
import { TvPlayer } from "./TvPlayer";
import { TvSettings } from "./TvSettings";
import { TvLogin } from "./TvLogin";
import { useTvAuth } from "./auth";
import { setFocus, useTvKeys } from "./focus";

type Screen =
  | { kind: "home" }
  | { kind: "game"; game: HelixGame }
  | { kind: "search" }
  | { kind: "settings" }
  | { kind: "login" }
  | { kind: "player"; stream: HelixStream; list: HelixStream[] }


/**
 * Oberfläche für Fernseher und Fire TV.
 * Bildschirme liegen auf einem Stapel: Öffnen legt einen drauf, Zurück nimmt ihn
 * wieder weg. Die unteren bleiben erhalten (nur versteckt), damit Liste und
 * Fokus beim Zurückkehren genau wie vorher sind.
 */
export function TvApp() {
  const [stack, setStack] = useState<Screen[]>([{ kind: "home" }]);
  /** Fokus je Stapelebene, um ihn nach „Zurück“ wiederherzustellen */
  const focusMemory = useRef<(HTMLElement | null)[]>([]);
  const anyKey = useRef<((key: string) => boolean) | null>(null);
  /** Nach „Zurück“ zu fokussieren, sobald das DOM umgebaut ist */
  const pendingRestore = useRef<HTMLElement | null>(null);

  useEffect(() => {
    startChat();
  }, []);
  // Anmeldestatus laden (setzt auch die Chat-Zugangsdaten)
  useTvAuth();

  const push = useCallback((s: Screen) => {
    setStack((st) => {
      focusMemory.current[st.length - 1] = document.activeElement as HTMLElement | null;
      return [...st, s];
    });
  }, []);

  const back = useCallback(() => {
    setStack((st) => {
      if (st.length <= 1) {
        exit(0).catch(() => {});
        return st;
      }
      // Nicht hier fokussieren: React kann diese Funktion schon vor dem Rendern
      // aufrufen, dann ist die Ebene darunter noch versteckt und focus() wirkungslos
      pendingRestore.current = focusMemory.current[st.length - 2] ?? null;
      return st.slice(0, -1);
    });
  }, []);

  useLayoutEffect(() => {
    const el = pendingRestore.current;
    if (!el) return;
    pendingRestore.current = null;
    setFocus(el);
  }, [stack]);

  const setAnyKey = useCallback((fn: ((key: string) => boolean) | null) => {
    anyKey.current = fn;
  }, []);

  // Zurück zuerst dem Bildschirm anbieten (z. B. Kanal-Leiste im Player schließen)
  useTvKeys(
    () => {
      if (anyKey.current?.("Back")) return;
      back();
    },
    (key) => anyKey.current?.(key) ?? false,
  );

  const openStream = (stream: HelixStream, list: HelixStream[]) => push({ kind: "player", stream, list });


  return (
    <div className="tv-root">
      {stack.map((s, i) => {
        const top = i === stack.length - 1;
        return (
          <div key={i} className={top ? "tv-screen" : "tv-screen tv-hidden"}>
            {s.kind === "home" && (
              <TvHome
                active={top}
                onOpen={openStream}
                onGame={(game) => push({ kind: "game", game })}
                onSearch={() => push({ kind: "search" })}
                onSettings={() => push({ kind: "settings" })}
              />
            )}
            {s.kind === "game" && <TvGame game={s.game} onOpen={openStream} />}
            {s.kind === "search" && <TvSearch onOpen={openStream} />}
            {s.kind === "settings" && <TvSettings onLogin={() => push({ kind: "login" })} />}
            {s.kind === "login" && (
              <div className="tv-page">
                <TvLogin onDone={back} />
              </div>
            )}
            {s.kind === "player" && top && (
              <TvPlayer
                stream={s.stream}
                list={s.list}
                setAnyKey={setAnyKey}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
