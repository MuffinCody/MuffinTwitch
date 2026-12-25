// Kleine Vorschaubilder der letzten Minute, für die Vorschau im Clip-Dialog.
// Ein zweites Video aus demselben Stream geht im Browser nicht – darum alle 500 ms ein
// verkleinertes Standbild (≈ 5 KB) in einen Ringpuffer.

export interface Frame {
  /** Aufnahmezeit (Date.now()) */
  at: number;
  url: string;
}

const INTERVAL_MS = 500;
const KEEP_MS = 62_000;
const WIDTH = 192;

export class FrameHistory {
  private frames: Frame[] = [];
  private timer: number | undefined;
  private canvas = document.createElement("canvas");
  private video: HTMLVideoElement;
  /** Bilder kommen schwarz/leer an (z. B. Hardware-Decoder ohne Rücklesen) → abschalten */
  private broken = false;

  constructor(video: HTMLVideoElement) {
    this.video = video;
  }

  start() {
    if (this.timer !== undefined) return;
    this.timer = window.setInterval(() => this.capture(), INTERVAL_MS);
  }

  stop() {
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.frames = [];
  }

  private capture() {
    const v = this.video;
    if (this.broken || v.paused || v.readyState < 2 || !v.videoWidth || document.hidden) return;
    const h = Math.round((WIDTH * v.videoHeight) / v.videoWidth);
    this.canvas.width = WIDTH;
    this.canvas.height = h;
    const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    try {
      ctx.drawImage(v, 0, 0, WIDTH, h);
      // Nur beim ersten Bild prüfen, ob überhaupt etwas ankommt
      if (!this.frames.length) {
        const px = ctx.getImageData(WIDTH / 2, h / 2, 1, 1).data;
        const px2 = ctx.getImageData(WIDTH / 4, h / 4, 1, 1).data;
        if (px[3] === 0 && px2[3] === 0) {
          this.broken = true;
          return;
        }
      }
      const now = Date.now();
      this.frames.push({ at: now, url: this.canvas.toDataURL("image/jpeg", 0.6) });
      while (this.frames.length && now - this.frames[0].at > KEEP_MS) this.frames.shift();
    } catch {
      this.broken = true;
    }
  }

  /** Bilder der letzten `seconds` Sekunden, älteste zuerst */
  last(seconds: number): Frame[] {
    const from = Date.now() - seconds * 1000;
    return this.frames.filter((f) => f.at >= from);
  }
}
