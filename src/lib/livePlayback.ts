// Niedrige Latenz mit Twitchs angekündigten Segmenten (nur Desktop).
//
// Twitch listet am Ende jeder Playlist die nächsten, noch entstehenden Segmente als
// `#EXT-X-TWITCH-PREFETCH:<url>`. Lädt man sie schon jetzt, schickt Twitch die Bytes,
// während das Segment entsteht – der Player ist so nah an der Live-Kante wie die
// Twitch-Website. Dafür nötig:
//  1. Prefetch-Zeilen zu normalen Segmenten machen (Titel "prefetch")          → convertPrefetch
//  2. bei fMP4-Streams deren Adressen festhalten                               → keepPrefetchUrls
//  3. Segmente Stück für Stück laden: hls.js `progressive` + lokaler Streaming-Server
//     in Rust (stream_server.rs), denn `twproxy://` liefert nur ganze Antworten → StreamLoader
//  4. Wartezeit auf entstehende Segmente nicht als langsame Leitung werten      → StreamLoader, LiveAbr
import Hls, { FetchLoader, type HlsConfig } from "hls.js";
import { proxify } from "./api";

const XhrLoader = Hls.DefaultConfig.loader as any;
const BaseAbr = Hls.DefaultConfig.abrController as any;
const isPrefetch = (frag: any) => frag?.title === "prefetch";

/** `#EXT-X-TWITCH-PREFETCH:<url>` → normales Segment mit Titel "prefetch" (Dauer wie das letzte) */
export function convertPrefetch(playlist: string): string {
  const durations = [...playlist.matchAll(/^#EXTINF:([\d.]+)/gm)];
  const last = durations.length ? durations[durations.length - 1][1] : null;
  if (!last) return playlist;
  return playlist.replace(/^#EXT-X-TWITCH-PREFETCH:(.+)$/gm, (_m, url: string) => `#EXTINF:${last},prefetch\n${url.trim()}`);
}

/**
 * Bei fMP4-Streams hat ein angekündigtes Segment eine andere Adresse als später das fertige
 * Segment mit derselben Nummer (gleicher Inhalt, beide abrufbar). hls.js hält das für eine
 * kaputte Playlist ("media sequence mismatch") – darum bleibt die zuerst gesehene Adresse.
 * `known`: Segmentnummer → Adresse aus der Ankündigung, je Playlist.
 */
export function keepPrefetchUrls(playlist: string, known: Map<number, string>): string {
  const lines = playlist.split("\n");
  const first = Number(lines.find((l) => l.startsWith("#EXT-X-MEDIA-SEQUENCE:"))?.slice(22));
  if (!Number.isFinite(first)) return playlist;
  let sn = first;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXTINF:")) continue;
    // Adresse = nächste Zeile, die kein Tag ist
    let j = i + 1;
    while (j < lines.length && (lines[j].startsWith("#") || !lines[j].trim())) j++;
    if (j >= lines.length) break;
    const url = lines[j].trim();
    if (lines[i].endsWith(",prefetch")) {
      if (!known.has(sn)) known.set(sn, url);
    } else {
      const announced = known.get(sn);
      if (announced && announced !== url) lines[j] = announced;
    }
    sn++;
    i = j;
  }
  for (const k of known.keys()) if (k < first) known.delete(k);
  return lines.join("\n");
}

/** Gesamtdauer der angekündigten Segmente einer (umgewandelten) Playlist */
export function prefetchSeconds(playlist: string): number {
  let sum = 0;
  for (const m of playlist.matchAll(/#EXTINF:([\d.]+),prefetch/g)) sum += parseFloat(m[1]);
  return sum;
}

/** Qualitätsautomatik ohne Notabbruch für Segmente, die bei Twitch noch entstehen */
class LiveAbr extends BaseAbr {
  constructor(hls: any) {
    super(hls);
    const check = this._abandonRulesCheck;
    this._abandonRulesCheck = (level?: unknown) => {
      if (!isPrefetch(this.fragCurrent)) check(level);
    };
  }
}

interface LiveOptions {
  /** Basisadresse des Streaming-Servers (stream_base) */
  base: string;
  /** Abstand zur letzten fertigen Sekunde des Streams */
  behind: number;
  /** weiter hinten → zur Live-Kante springen */
  maxBehind: number;
  hls: () => Hls;
  /** Zurückgespult (rewind.ts) → Abstand zur Kante nicht anfassen */
  rewound?: () => boolean;
}

/** hls.js-Einstellungen für niedrige Latenz (ergänzen die normale Konfiguration). */
export function liveConfig(o: LiveOptions): Partial<HlsConfig> {
  let prefetch = 4; // Twitch kündigt meist 2 × 2 s an
  /** je Playlist (ohne Query): Segmentnummer → angekündigte Adresse */
  const announced = new Map<string, Map<number, string>>();

  const onLevel = (text: string, url: string) => {
    const key = url.split("?")[0];
    let known = announced.get(key);
    if (!known) announced.set(key, (known = new Map()));
    const fixed = keepPrefetchUrls(convertPrefetch(text), known);
    const p = prefetchSeconds(fixed);
    // Ohne Ankündigungen (z. B. vom Werbeblocker entfernt) den letzten Wert behalten,
    // sonst springt der Player danach unnötig nach vorn
    if (p > 0 && Math.abs(p - prefetch) >= 0.1) {
      prefetch = p;
      const hls = o.hls();
      hls.config.liveSyncDuration = o.behind + p;
      if (!o.rewound?.()) hls.config.liveMaxLatencyDuration = o.maxBehind + p;
    }
    return fixed;
  };

  /** Playlists: über den `twproxy://`-Weg; Medien-Playlists werden umgewandelt */
  class PlaylistLoader extends XhrLoader {
    load(context: any, config: any, callbacks: any) {
      const url = context.url as string;
      context.url = proxify(url);
      if (context.type === "level") {
        const onSuccess = callbacks.onSuccess;
        callbacks = {
          ...callbacks,
          onSuccess: (response: any, stats: any, ctx: any, details: any) => {
            if (typeof response?.data === "string") response = { ...response, data: onLevel(response.data, url) };
            onSuccess(response, stats, ctx, details);
          },
        };
      }
      super.load(context, config, callbacks);
    }
  }

  /** Segmente: Stück für Stück über den lokalen Streaming-Server */
  class StreamLoader extends (FetchLoader as any) {
    load(context: any, config: any, callbacks: any) {
      context.url = o.base + encodeURIComponent(context.url);
      if (isPrefetch(context.frag)) {
        const onSuccess = callbacks.onSuccess;
        callbacks = {
          ...callbacks,
          onSuccess: (response: any, stats: any, ctx: any, details: any) => {
            // Die Zeit, in der Twitch das Segment noch erzeugt, ist keine Übertragungszeit.
            // Kam es dennoch langsamer als in Echtzeit, ist die Leitung wirklich zu langsam →
            // Messung unverändert lassen, damit die Qualitätsautomatik herunterschaltet.
            const l = stats.loading;
            const took = l.end - l.start;
            const bw = o.hls().bandwidthEstimate;
            if (took < (context.frag.duration + 0.5) * 1000 && bw > 0) {
              const transfer = Math.min(took, ((stats.loaded * 8) / bw) * 1000);
              l.start = l.first = l.end - transfer;
            }
            onSuccess(response, stats, ctx, details);
          },
        };
      }
      super.load(context, config, callbacks);
    }
  }

  return {
    // `loader` muss FetchLoader sein, sonst schaltet hls.js das stückweise Laden ab
    loader: FetchLoader as any,
    pLoader: PlaylistLoader as any,
    fLoader: StreamLoader as any,
    progressive: true,
    abrController: LiveAbr as any,
    liveSyncDuration: o.behind + prefetch,
    liveMaxLatencyDuration: o.maxBehind + prefetch,
  };
}

/**
 * Sprungziel auf einen Segmentanfang legen. Twitch-Segmente beginnen mit einem Schlüsselbild;
 * springt man mitten hinein, zeigt WebKitGTK (GStreamer) bis zum nächsten Schlüsselbild ein
 * grünes Bild. `forward`: lieber den nächsten Anfang nehmen (wenn er noch im Puffer liegt).
 */
export function segmentStart(hls: Hls, video: HTMLVideoElement, pos: number, forward: boolean): number {
  const frags = hls.latestLevelDetails?.fragments;
  if (!frags?.length) return pos;
  const b = video.buffered;
  const end = b.length ? b.end(b.length - 1) : pos;
  let containing: number | null = null;
  for (const f of frags) {
    if (f.start <= pos + 0.05 && pos < f.start + f.duration) containing = f.start;
    // nächster Anfang, solange danach noch ≥ 1 s Video im Puffer liegt
    if (forward && f.start >= pos && end - f.start >= 1) return f.start + 0.05;
  }
  return containing != null ? containing + 0.05 : pos;
}

/**
 * Rückstand per einmaligem Sprung aufholen statt per schnellerer Wiedergabe: WebKitGTK (GStreamer)
 * baut bei jeder Tempoänderung die Wiedergabe neu auf (kurz schwarzes Bild, Ton springt an).
 * Ein Sprung kostet dasselbe einmal – darum nur bei spürbarem Rückstand und höchstens alle 20 s.
 */
export function attachLiveCatchUp(hls: Hls, video: HTMLVideoElement, rewound?: () => boolean): void {
  let last = 0;
  hls.on(Hls.Events.FRAG_BUFFERED, () => {
    if (rewound?.()) return;
    const lat = hls.latency;
    const target = hls.targetLatency;
    if (lat == null || target == null || video.paused || video.seeking) return;
    const behind = lat - target;
    const b = video.buffered;
    const end = b.length ? b.end(b.length - 1) : 0;
    const now = performance.now();
    // Nach dem Sprung müssen noch ≥ 1 s Video im Puffer liegen
    if (behind > 1 && now - last > 20000 && end - (video.currentTime + behind) >= 1) {
      last = now;
      video.currentTime = segmentStart(hls, video, video.currentTime + behind, true);
    }
  });
}
