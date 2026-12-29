// Ton bei Erwähnungen: eingebaute Töne (per WebAudio erzeugt, keine Audiodateien nötig) und
// eigene Sounddateien. Deren Inhalt liegt in IndexedDB, in den Einstellungen stehen nur Name und ID.
//
// Abgespielt wird über ein <audio>-Element, nicht direkt über WebAudio: Unter Linux merkt sich
// PipeWire/PulseAudio Lautstärke und Stummschaltung pro App. Ein WebAudio-Ton übernimmt sie – war
// der Stream stumm, blieb auch der Erwähnungston stumm. Ein <audio>-Element setzt beides selbst.
import { getSettings, updateSettings } from "./settings";

/** Frequenz (Hz), Beginn (s), Dauer (s), Klang */
type Note = [freq: number, start: number, dur: number, type?: OscillatorType];

/** Eingebaute Töne; `label` ist der Übersetzungsschlüssel */
export const MENTION_SOUNDS: { id: string; label: string; notes: Note[] }[] = [
  { id: "ding", label: "Ding", notes: [[880, 0, 0.45], [1320, 0.09, 0.4]] },
  { id: "pop", label: "Plopp", notes: [[420, 0, 0.09], [640, 0.05, 0.1]] },
  { id: "bell", label: "Glocke", notes: [[1047, 0, 1.2], [2093, 0, 0.7], [3140, 0, 0.35]] },
  { id: "chime", label: "Dreiklang", notes: [[659, 0, 0.35], [784, 0.12, 0.35], [1047, 0.24, 0.55]] },
  { id: "knock", label: "Klopfen", notes: [[190, 0, 0.08, "triangle"], [190, 0.16, 0.08, "triangle"]] },
  { id: "alert", label: "Alarm", notes: [[988, 0, 0.12, "square"], [740, 0.14, 0.12, "square"], [988, 0.28, 0.16, "square"]] },
];

const MAX_FILE = 5 * 1024 * 1024;
/** Eigene Töne höchstens so lange spielen (falls jemand ein ganzes Lied nimmt) */
const MAX_SECONDS = 10;

let last = 0;
/** Zuletzt gestarteter Ton – ein neuer löst ihn ab */
let current: HTMLAudioElement | null = null;
/** Fertige Töne als blob:-Adresse (ID → URL) */
const urls = new Map<string, string>();

/** Eingebauten Ton auf `out` legen */
function synth(ac: BaseAudioContext, out: AudioNode, notes: Note[], at = 0) {
  for (const [freq, start, dur, type = "sine"] of notes) {
    const o = ac.createOscillator();
    const g = ac.createGain();
    const t = at + start;
    // Rechteck klingt viel lauter als Sinus
    const peak = (type === "square" ? 0.25 : type === "triangle" ? 1 : 0.6) / Math.sqrt(notes.length);
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.02);
  }
}

/** Eingebauten Ton berechnen und als WAV-Datei (16 Bit, mono) verpacken */
async function render(notes: Note[]): Promise<Blob> {
  const rate = 44100;
  const secs = Math.max(...notes.map(([, start, dur]) => start + dur)) + 0.1;
  const ac = new OfflineAudioContext(1, Math.ceil(rate * secs), rate);
  synth(ac, ac.destination, notes);
  const pcm = (await ac.startRendering()).getChannelData(0);
  const v = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const text = (pos: number, t: string) => [...t].forEach((c, i) => v.setUint8(pos + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + pcm.length * 2, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, pcm.length * 2, true);
  pcm.forEach((x, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 32767, true));
  return new Blob([v.buffer], { type: "audio/wav" });
}

// ---------- Speicher für eigene Töne ----------
function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("nativ.sounds", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("files");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("files", mode);
      const req = run(tx.objectStore("files"));
      tx.oncomplete = () => {
        db.close();
        resolve(req.result);
      };
      tx.onerror = tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

/** Adresse eines Tons; eigene Töne kommen aus dem Speicher. null = nicht (mehr) da */
async function soundUrl(id: string): Promise<string | null> {
  const hit = urls.get(id);
  if (hit) return hit;
  let blob: Blob;
  if (id.startsWith("own-")) {
    const data = await store<ArrayBuffer | undefined>("readonly", (s) => s.get(id));
    if (!data) return null;
    blob = new Blob([data]);
  } else {
    const preset = MENTION_SOUNDS.find((m) => m.id === id);
    if (!preset) return null;
    blob = await render(preset.notes);
  }
  const url = URL.createObjectURL(blob);
  urls.set(id, url);
  return url;
}

/** Lässt sich die Datei abspielen? Mit Zeitgrenze, weil WebKitGTK nicht immer einen Fehler meldet. */
function playable(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const a = new Audio();
    const done = (ok: boolean) => {
      window.clearTimeout(tm);
      a.onloadedmetadata = a.onerror = null;
      a.removeAttribute("src");
      resolve(ok);
    };
    const tm = window.setTimeout(() => done(false), 4000);
    a.onloadedmetadata = () => done(a.duration > 0);
    a.onerror = () => done(false);
    a.preload = "metadata";
    a.src = url;
  });
}

/** Eigene Sounddatei prüfen und speichern. Fehlertexte sind Übersetzungsschlüssel. */
export async function addOwnSound(file: File): Promise<string> {
  if (file.size > MAX_FILE) throw "Die Datei ist zu groß (höchstens 5 MB).";
  const data = await file.arrayBuffer();
  const url = URL.createObjectURL(new Blob([data], { type: file.type }));
  if (!(await playable(url))) {
    URL.revokeObjectURL(url);
    throw "Diese Datei lässt sich nicht abspielen. Nimm am besten MP3, OGG oder WAV.";
  }
  const id = `own-${Date.now().toString(36)}`;
  try {
    await store("readwrite", (s) => s.put(data, id));
  } catch {
    throw "Der Ton konnte nicht gespeichert werden.";
  }
  urls.set(id, url);
  const name = file.name.replace(/\.[^.]+$/, "").slice(0, 40) || "Ton";
  updateSettings({ ownSounds: [...getSettings().ownSounds, { id, name }], mentionSoundId: id });
  return id;
}

export function removeOwnSound(id: string) {
  const s = getSettings();
  updateSettings({
    ownSounds: s.ownSounds.filter((o) => o.id !== id),
    ...(s.mentionSoundId === id ? { mentionSoundId: "ding" } : {}),
  });
  const url = urls.get(id);
  if (url) URL.revokeObjectURL(url);
  urls.delete(id);
  store("readwrite", (st) => st.delete(id)).catch(() => {});
}

// ---------- Abspielen ----------
/** Ton sofort abspielen (Test-Knopf). Fehlt ein eigener Ton, kommt „Ding“. */
export async function playSound(id: string, volume: number) {
  try {
    const url = (await soundUrl(id).catch(() => null)) ?? (await soundUrl("ding"));
    if (!url) return;
    current?.pause();
    const a = new Audio(url);
    current = a;
    a.muted = false;
    a.volume = Math.max(0, Math.min(1, volume));
    a.ontimeupdate = () => {
      if (a.currentTime >= MAX_SECONDS) a.pause();
    };
    await a.play();
  } catch {
    /* abgelöst durch den nächsten Ton oder Audio nicht verfügbar */
  }
}

/** Ton für eine Erwähnung, wie in den Einstellungen gewählt */
export function playMentionSound() {
  const now = Date.now();
  if (now - last < 1500) return; // nicht bei jeder Nachricht in Folge
  last = now;
  const s = getSettings();
  playSound(s.mentionSoundId, s.mentionVolume);
}
