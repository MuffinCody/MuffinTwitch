import { useCallback, useEffect, useRef, useState } from "react";
import { exit } from "@tauri-apps/api/app";
import type { HelixGame, HelixStream } from "../lib/api";
import { startChat } from "../lib/chat";
import { TvHome } from "./TvHome";
import { TvGame, TvSearch } from "./TvBrowse";
import { TvPlayer } from "./TvPlayer";
import { useTvKeys } from "./focus";

type Screen =
  | { kind: "home" }
  | { kind: "game"; game: HelixGame }
  | { kind: "search" }
  | { kind: "player"; stream: HelixStream };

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
  const anyKey = useRef<(() => boolean) | null>(null);

  useEffect(() => {
    startChat();
  }, []);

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
      const restore = focusMemory.current[st.length - 2];
      requestAnimationFrame(() => restore?.focus({ preventScroll: true }));
      return st.slice(0, -1);
    });
  }, []);

  const setAnyKey = useCallback((fn: (() => boolean) | null) => {
    anyKey.current = fn;
  }, []);

  useTvKeys(back, () => anyKey.current?.() ?? false);

  const openStream = (stream: HelixStream) => push({ kind: "player", stream });

  return (
    <div className="tv-root">
      {stack.map((s, i) => {
        const top = i === stack.length - 1;
        return (
          <div key={i} className={top ? "tv-screen" : "tv-screen tv-hidden"}>
            {s.kind === "home" && (
              <TvHome onOpen={openStream} onGame={(game) => push({ kind: "game", game })} onSearch={() => push({ kind: "search" })} />
            )}
            {s.kind === "game" && <TvGame game={s.game} onOpen={openStream} />}
            {s.kind === "search" && <TvSearch onOpen={openStream} />}
            {s.kind === "player" && top && <TvPlayer stream={s.stream} setAnyKey={setAnyKey} />}
          </div>
        );
      })}
    </div>
  );
}
