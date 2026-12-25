import Hls, { type HlsConfig, type Level } from "hls.js";
import { api, proxify } from "./api";
import { attachLiveCatchUp, liveConfig } from "./livePlayback";
import { BufferRewind, rewindBufferConfig, type Seekable } from "./rewind";

/** hls.js-Loader, der jede Anfrage über den Rust-Proxy schickt. */
const BaseLoader = Hls.DefaultConfig.loader as any;
class ProxyLoader extends BaseLoader {
  load(context: any, config: any, callbacks: any) {
    context.url = proxify(context.url);
    super.load(context, config, callbacks);
  }
}

export interface QualityOption {
  index: number; // -1 = auto
  label: string;
}

export function qualityLabel(l: Level): string {
  const group = (l.attrs as any)?.VIDEO as string | undefined;
  if (group === "audio_only" || !l.height) return "Nur Audio";
  const fps = l.frameRate ? Math.round(l.frameRate) : 0;
  let label = `${l.height}p${fps > 31 ? fps : ""}`;
  if (group === "chunked") label += " (Source)";
  return label;
}

export type PlayerStatus =
  | { kind: "loading" }
  | { kind: "playing" }
  | { kind: "offline" }
  | { kind: "error"; message: string };

export interface PlayerHandle {
  destroy(): void;
  setQuality(index: number): void;
  levels(): QualityOption[];
  currentLevel(): number;
  /** Zurückspulen im lokalen Puffer (fehlt, wenn ausgeschaltet) */
  rewind?: Seekable;
}

interface Options {
  lowLatency: boolean;
  preferSource: boolean;
  onStatus(s: PlayerStatus): void;
  onLevels(levels: QualityOption[], current: number): void;
  /** Browser hat Ton beim Autostart verboten → Video läuft stumm */
  onAutoplayMuted?(): void;
  /** Wurde der Player inzwischen nicht mehr gebraucht (Kanalwechsel, Neuladen)? */
  cancelled?(): boolean;
  /** Sekunden, die zum Zurückspulen im Speicher bleiben (0 = aus) */
  rewindSeconds?: number;
  /** … aber höchstens so viele Bytes (es gilt das Kleinere) */
  rewindMaxBytes?: number;
}

export async function createPlayer(
  video: HTMLVideoElement,
  login: string,
  opts: Options,
): Promise<PlayerHandle> {
  opts.onStatus({ kind: "loading" });
  const [masterUrl, streamBase] = await Promise.all([api.getStreamUrl(login), opts.lowLatency ? api.streamBase() : null]);
  // Während des Wartens kann schon ein neuer Player für dasselbe Video-Element entstanden sein.
  // Dann das Element nicht anfassen – sonst schließt dieser hier dessen Videoquelle
  // ("MediaSource closed": schwarzes Bild, Neustart, Ton wieder an).
  if (opts.cancelled?.()) {
    return { destroy() {}, setQuality() {}, levels: () => [], currentLevel: () => -1 };
  }

  const config: Partial<HlsConfig> = {
    loader: ProxyLoader as any,
    enableWorker: true,
    // Twitch hat keine LL-HLS-Teile; die niedrige Latenz kommt aus livePlayback.ts
    lowLatencyMode: false,
    // Kleine Puffer → deutlich weniger RAM pro Stream (wichtig im Multiview)
    backBufferLength: 8,
    maxBufferLength: 12,
    maxMaxBufferLength: 20,
    maxBufferSize: 30 * 1000 * 1000,
    // Abstand zur Live-Kante in Sekunden. Die "Count"-Varianten multiplizieren mit der
    // TARGETDURATION der Playlist – bei Twitch ergab das 12 s statt der gewollten 2 Segmente.
    // Weiter hinten als liveMaxLatencyDuration → zur Live-Kante springen.
    // (Mit Streaming-Server ersetzt liveConfig diese Werte, siehe unten.)
    liveSyncDuration: opts.lowLatency ? 3 : 6,
    liveMaxLatencyDuration: opts.lowLatency ? 8 : 15,
    // Kein Aufholen per Tempo: WebKitGTK (GStreamer) baut bei jeder Tempoänderung die Wiedergabe
    // neu auf – kurz schwarzes Bild, Ton springt wieder an. Zu weit hinten → Sprung (liveMaxLatencyDuration).
    maxLiveSyncPlaybackRate: 1,
    // Start auf einem Segmentanfang (Schlüsselbild) – sonst kurz grünes Bild unter WebKitGTK
    startOnSegmentBoundary: true,
    capLevelToPlayerSize: !opts.preferSource,
    startLevel: -1,
    manifestLoadingMaxRetry: 1,
    levelLoadingMaxRetry: 4,
    fragLoadingMaxRetry: 6,
    // Niedrige Latenz auf dem Desktop: angekündigte Segmente Stück für Stück laden (livePlayback.ts)
    ...(streamBase ? liveConfig({ base: streamBase, behind: 2, maxBehind: 7, hls: () => hls, rewound: () => !!rewind?.rewound }) : {}),
    // Zurückspulen: die letzten Minuten im Speicher behalten (rewind.ts)
    ...(opts.rewindSeconds ? rewindBufferConfig(opts.rewindSeconds, opts.rewindMaxBytes ?? 300e6) : {}),
  };

  const hls = new Hls(config);
  const rewind = opts.rewindSeconds ? new BufferRewind(hls, video, opts.rewindSeconds, opts.rewindMaxBytes ?? 300e6) : undefined;
  if (streamBase) attachLiveCatchUp(hls, video, () => !!rewind?.rewound);
  let destroyed = false;
  let mediaRecoveries = 0;

  const levels = (): QualityOption[] => [
    { index: -1, label: "Auto" },
    ...hls.levels
      .map((l, i) => ({ index: i, label: qualityLabel(l), h: l.height || 0, br: l.bitrate }))
      .sort((a, b) => b.h - a.h || b.br - a.br)
      .map(({ index, label }) => ({ index, label })),
  ];

  hls.on(Hls.Events.MANIFEST_PARSED, () => {
    if (opts.preferSource && hls.levels.length) {
      let best = 0;
      hls.levels.forEach((l, i) => {
        if ((l.height || 0) > (hls.levels[best].height || 0)) best = i;
      });
      hls.currentLevel = best;
    }
    opts.onLevels(levels(), hls.manualLevel);
    startPlayback(0);
  });

  /**
   * Abspielen starten. Wichtig: Nur stummschalten, wenn der Browser Ton wirklich verbietet
   * (NotAllowedError). Ein beim Start oft vorkommender "AbortError" (Laden unterbrochen)
   * führte früher fälschlich zu dauerhaft stummem Video, während die Anzeige "Ton an" zeigte.
   */
  const startPlayback = (attempt: number) => {
    if (destroyed) return;
    video.play().catch((e: DOMException) => {
      if (destroyed) return;
      if (e?.name === "NotAllowedError") {
        video.muted = true;
        opts.onAutoplayMuted?.();
        video.play().catch(() => {});
      } else if (attempt < 4) {
        window.setTimeout(() => startPlayback(attempt + 1), 400 * (attempt + 1));
      }
    });
  };

  hls.on(Hls.Events.LEVEL_SWITCHED, () => opts.onLevels(levels(), hls.manualLevel));
  hls.on(Hls.Events.FRAG_BUFFERED, () => opts.onStatus({ kind: "playing" }));

  hls.on(Hls.Events.ERROR, (_e, data) => {
    if (!data.fatal || destroyed) return;
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 3) {
      mediaRecoveries++;
      hls.recoverMediaError();
      return;
    }
    const code = (data.response as any)?.code;
    if (data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR && (code === 404 || code === 403)) {
      opts.onStatus({ kind: "offline" });
    } else if (data.details === Hls.ErrorDetails.LEVEL_LOAD_ERROR && code === 404) {
      // Stream wurde beendet
      opts.onStatus({ kind: "offline" });
    } else {
      opts.onStatus({ kind: "error", message: `${data.type}: ${data.details}` });
    }
  });

  hls.loadSource(proxify(masterUrl));
  hls.attachMedia(video);
  /** Eigene Videoquelle – beim Aufräumen nur sie entfernen, nie die eines neueren Players */
  let ownSrc = "";
  hls.once(Hls.Events.MEDIA_ATTACHED, () => (ownSrc = video.src));

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      const mine = !ownSrc || video.src === ownSrc;
      hls.destroy();
      if (mine) {
        video.removeAttribute("src");
        video.load();
      }
    },
    setQuality(index: number) {
      hls.currentLevel = index;
      opts.onLevels(levels(), index);
    },
    levels,
    currentLevel: () => hls.manualLevel,
    rewind,
  };
}

export const hlsSupported = () => Hls.isSupported();
