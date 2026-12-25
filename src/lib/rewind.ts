// Zurückspulen in Live-Streams – zwei Wege, umschaltbar in den Einstellungen:
//  * "buffer": Der Player behält die letzten Minuten im Speicher und spult darin.
//    Geht in jedem Kanal, aber nur bis zu dem Moment, in dem der Stream geöffnet wurde.
//  * "vod":    Wechsel auf das VOD, das Twitch während des Streams aufzeichnet (bis zum
//    Streamstart). Nur in Kanälen, die VODs speichern.
import Hls, { type HlsConfig } from "hls.js";
import { invoke } from "@tauri-apps/api/core";
import { proxify } from "./api";
import { segmentStart } from "./livePlayback";

/** Gemeinsame Steuerung für beide Wege (Zeitleiste, Tasten, LIVE-Knopf) */
export interface Seekable {
  /** wie weit man zurückspulen kann und wie weit man gerade zurück ist (Sekunden) */
  range(): { max: number; behind: number } | null;
  /** auf „so viele Sekunden hinter der Kante“ springen */
  seekBehind(seconds: number): void;
  isVod: boolean;
}

/** Ab so viel Abstand gilt man als „zurückgespult“ (darunter: normaler Live-Abstand) */
const LIVE_SLACK = 2.5;
/** Großer Wert für liveMaxLatencyDuration: hls.js springt dann nicht von selbst zur Live-Kante */
const NO_JUMP = 1e7;

/** Puffer-Einstellungen, damit bis zu `seconds` Sekunden (höchstens `maxBytes`) im Speicher bleiben */
export function rewindBufferConfig(seconds: number, maxBytes: number): Partial<HlsConfig> {
  return {
    backBufferLength: seconds,
    // Zurückgespult liegt alles bis zur Kante „vor“ der Wiedergabe – hls.js muss trotzdem
    // weiter neue Segmente laden, sonst entsteht eine Lücke, wenn sie aus der Playlist fallen.
    maxBufferLength: seconds + 15,
    maxMaxBufferLength: seconds + 30,
    maxBufferSize: maxBytes,
  };
}

/**
 * Zurückspulen im lokalen Puffer eines Live-Players. Solange zurückgespult ist, springt
 * hls.js nicht zur Live-Kante (liveMaxLatencyDuration) und das Aufholen pausiert (`rewound`).
 */
export class BufferRewind implements Seekable {
  readonly isVod = false;
  rewound = false;
  private normalMaxLatency: number | undefined;

  private hls: Hls;
  private video: HTMLVideoElement;
  private seconds: number;
  private maxBytes: number;

  constructor(hls: Hls, video: HTMLVideoElement, seconds: number, maxBytes: number) {
    this.hls = hls;
    this.video = video;
    this.seconds = seconds;
    this.maxBytes = maxBytes;
    // Speicher begrenzen: Pufferlänge an die Bitrate anpassen. Zurückgespult liegt der Teil bis
    // zur Kante zusätzlich im Speicher → dahinter entsprechend weniger behalten.
    hls.on(Hls.Events.FRAG_BUFFERED, () => {
      const b = this.video.buffered;
      const edge = b.length ? b.end(b.length - 1) : this.video.currentTime;
      const ahead = Math.max(0, edge - this.video.currentTime);
      hls.config.backBufferLength = Math.max(10, this.limit() - ahead);
    });
  }

  /** Sekunden, die höchstens im Speicher bleiben (Zeit oder Speicher, das Kleinere) */
  private limit(): number {
    const level = this.hls.levels[this.hls.currentLevel] ?? this.hls.levels[this.hls.loadLevel];
    const bitsPerSec = level?.bitrate || 8_000_000;
    return Math.min(this.seconds, (this.maxBytes * 8) / bitsPerSec);
  }

  /** Position, an der man „live“ ist (wie hls.js sie anpeilt) */
  private edge(): number | null {
    const b = this.video.buffered;
    if (!b.length) return null;
    const end = b.end(b.length - 1);
    const sync = this.hls.liveSyncPosition;
    return sync != null ? Math.min(sync, end) : end - 3;
  }

  range() {
    const b = this.video.buffered;
    const edge = this.edge();
    if (!b.length || edge == null) return null;
    const behind = Math.max(0, edge - this.video.currentTime);
    if (this.rewound && behind < LIVE_SLACK) this.setRewound(false);
    return { max: Math.max(0, edge - b.start(0) - 0.5), behind: behind < LIVE_SLACK ? 0 : behind };
  }

  private setRewound(on: boolean) {
    if (on === this.rewound) return;
    this.rewound = on;
    if (on) {
      this.normalMaxLatency = this.hls.config.liveMaxLatencyDuration;
      this.hls.config.liveMaxLatencyDuration = NO_JUMP;
    } else if (this.normalMaxLatency !== undefined) {
      this.hls.config.liveMaxLatencyDuration = this.normalMaxLatency;
    }
  }

  seekBehind(seconds: number) {
    const b = this.video.buffered;
    const edge = this.edge();
    if (!b.length || edge == null) return;
    if (seconds < LIVE_SLACK) {
      this.setRewound(false);
      this.video.currentTime = segmentStart(this.hls, this.video, edge, false);
    } else {
      this.setRewound(true);
      const target = Math.max(b.start(0) + 0.5, edge - seconds);
      this.video.currentTime = segmentStart(this.hls, this.video, target, false);
    }
    this.video.play().catch(() => {});
  }
}

/** Player für das laufende VOD (EVENT-Playlist, wächst mit dem Stream mit) */
export interface VodPlayer extends Seekable {
  destroy(): void;
}

export async function createVodPlayer(
  video: HTMLVideoElement,
  login: string,
  behind: number,
  onError: (message: string) => void,
): Promise<VodPlayer> {
  const vod = await invoke<{ url: string; length: number }>("get_live_vod", { login });
  const Base = Hls.DefaultConfig.loader as any;
  class Loader extends Base {
    load(context: any, config: any, callbacks: any) {
      context.url = proxify(context.url);
      super.load(context, config, callbacks);
    }
  }
  const hls = new Hls({
    loader: Loader as any,
    enableWorker: true,
    startPosition: Math.max(0, vod.length - behind),
    // Das laufende VOD gilt für hls.js als Live-Playlist: nicht von selbst zur Kante springen
    liveSyncDuration: 30,
    liveMaxLatencyDuration: NO_JUMP,
    backBufferLength: 30,
    maxBufferLength: 30,
    maxBufferSize: 60 * 1000 * 1000,
    fragLoadingMaxRetry: 6,
  });
  let destroyed = false;
  hls.on(Hls.Events.ERROR, (_e, d) => {
    if (!d.fatal || destroyed) return;
    const code = (d.response as any)?.code;
    onError(code === 403 ? "Dieses VOD ist nur für Abonnenten" : `VOD: ${d.details}`);
  });
  hls.loadSource(proxify(vod.url));
  hls.attachMedia(video);
  video.play().catch(() => {});

  const edge = () => hls.latestLevelDetails?.edge ?? vod.length;
  return {
    isVod: true,
    range() {
      const e = edge();
      return { max: e, behind: Math.max(0, e - video.currentTime) };
    },
    seekBehind(seconds: number) {
      video.currentTime = Math.max(0, edge() - seconds);
      video.play().catch(() => {});
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      hls.destroy();
      video.removeAttribute("src");
      video.load();
    },
  };
}

/** Sekunden als „1:23:45“ / „4:05“ */
export function formatBehind(s: number): string {
  const t = Math.round(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
