/**
 * Steuerkreuz-Navigation für den Fernseher.
 *
 * Alles, was man mit der Fernbedienung erreichen soll, bekommt `data-tv` und
 * `tabIndex={0}`. Die Pfeiltasten suchen das nächste Element in Pfeilrichtung
 * (nach Bildschirmposition, nicht nach Reihenfolge im HTML), OK klickt es an.
 */
import { useEffect, useRef } from "react";
import { onBackButtonPress } from "@tauri-apps/api/app";

export type Dir = "up" | "down" | "left" | "right";

export interface Candidate {
  el: HTMLElement;
  rect: DOMRect;
}

const SELECTOR = "[data-tv]";

const KEY_DIR: Record<string, Dir> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/**
 * Wählt aus allen Kandidaten das Element, zu dem die Pfeiltaste `dir` springen soll.
 * `from` ist die Position des gerade fokussierten Elements.
 * Gibt null zurück, wenn in dieser Richtung nichts mehr kommt.
 */
export function pickNext(from: DOMRect, candidates: Candidate[], dir: Dir): HTMLElement | null {
  const horizontal = dir === "left" || dir === "right";
  const TOL = 1; // Rundungsfehler bei skalierten/animierten Elementen

  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const { el, rect: r } of candidates) {
    // 1. Liegt der Kandidat überhaupt in Pfeilrichtung? (Kante hinter unserer Kante)
    // 2. Abstand in Hauptrichtung: Lücke zwischen den beiden Kanten
    let main: number;
    if (dir === "right") main = r.left - from.right;
    else if (dir === "left") main = from.left - r.right;
    else if (dir === "down") main = r.top - from.bottom;
    else main = from.top - r.bottom;
    if (main < -TOL) continue;
    main = Math.max(0, main);

    // 3. Versatz quer zur Richtung: 0, solange sich beide überlappen
    //    (z. B. breite Stream-Karte über mehreren schmalen Kategorie-Bildern)
    const [a1, a2, b1, b2] = horizontal
      ? [from.top, from.bottom, r.top, r.bottom]
      : [from.left, from.right, r.left, r.right];
    const gap = Math.max(0, Math.max(a1, b1) - Math.min(a2, b2));
    // Bei gleicher Lücke gewinnt der, dessen Mitte näher an unserer liegt
    const centerDiff = Math.abs((a1 + a2) / 2 - (b1 + b2) / 2);

    // Quer zählt stärker als längs: „rechts“ bleibt in derselben Reihe,
    // statt schräg in die nächste zu springen
    const score = main + gap * 3 + centerDiff * 0.25;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

/** Sichtbare, fokussierbare Elemente innerhalb von `root` */
export function focusables(root: ParentNode = document): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(SELECTOR)].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && !el.closest("[hidden], .tv-hidden");
  });
}

/**
 * Rahmen über eine eigene Klasse statt `:focus`: Chromium zeichnet `:focus`
 * nicht, solange das WebView selbst noch keinen Fokus hat (Fire TV beim Start).
 */
let marked: HTMLElement | null = null;
function mark(el: HTMLElement | null) {
  if (marked === el) return;
  marked?.classList.remove("tv-focus");
  marked = el;
  el?.classList.add("tv-focus");
}
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (e) => {
    const el = e.target as HTMLElement;
    if (el?.matches?.(SELECTOR)) mark(el);
  });

  // Bekommt das WebView erst beim ersten Tastendruck Fokus (Android/Fire TV),
  // setzt Chromium ihn selbst auf das erste Element der Seite. Danach den
  // markierten Platz zurückholen, damit der Fokus nicht in die Seitenleiste springt.
  window.addEventListener("focus", () => {
    const keep = marked;
    if (!keep) return;
    requestAnimationFrame(() => {
      if (keep.isConnected && document.activeElement !== keep && !keep.closest(".tv-hidden")) {
        keep.focus({ preventScroll: true });
        mark(keep);
      }
    });
  });
}

/** Element fokussieren, sichtbar markieren und ins Bild scrollen */
export function setFocus(el: HTMLElement | null | undefined, instant = false) {
  if (!el) return;
  el.focus({ preventScroll: true });
  mark(el);
  // Beim Gedrückthalten sofort springen: Weiche Animationen würden sich bei
  // 20–30 Tasten pro Sekunde gegenseitig abbrechen und das Bild hängen lassen
  el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: instant ? "auto" : "smooth" });
}
const show = setFocus;

/** Erstes Element mit `data-tv-autofocus` fokussieren, sonst das erste überhaupt */
export function focusFirst(root: ParentNode = document) {
  const list = focusables(root);
  const el = list.find((e) => e.hasAttribute("data-tv-autofocus")) ?? list[0];
  if (el) show(el);
}

/** Weiter entfernte Elemente gar nicht erst vergleichen (in Bildschirmhöhen) */
const MAX_REACH = 1.5;

export function moveFocus(dir: Dir, root: ParentNode = document, instant = false) {
  const cur = document.activeElement as HTMLElement | null;
  if (!cur || !cur.matches(SELECTOR) || cur.closest("[hidden], .tv-hidden")) {
    focusFirst(root);
    return;
  }
  const from = cur.getBoundingClientRect();
  // Ein Durchgang: Position jedes Elements nur einmal messen (Gefolgt-Seite: hunderte Kanäle)
  const reach = window.innerHeight * MAX_REACH;
  const candidates: Candidate[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(SELECTOR)) {
    if (el === cur) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (rect.bottom < from.top - reach || rect.top > from.bottom + reach) continue;
    if (el.closest("[hidden], .tv-hidden")) continue;
    candidates.push({ el, rect });
  }
  const next = pickNext(from, candidates, dir);
  if (next) setFocus(next, instant);
}

/** Mindestabstand zwischen wiederholten Pfeiltasten beim Gedrückthalten (ms) */
const REPEAT_MS = 110;
let lastRepeat = 0;

/**
 * Tasten der Fernbedienung: Pfeile bewegen den Fokus, OK klickt,
 * Zurück (Android-Taste oder Esc/Rücktaste am PC) ruft `onBack`.
 * `onAnyKey` läuft vor allem anderen (z. B. um die Player-Leiste einzublenden).
 */
export function useTvKeys(onBack: () => void, onAnyKey?: (key: string) => boolean | void) {
  const back = useRef(onBack);
  const any = useRef(onAnyKey);
  back.current = onBack;
  any.current = onAnyKey;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.tagName === "INPUT";
      // Taste nur „verbraucht“ (z. B. Leiste eingeblendet)? Dann nichts weiter tun
      if (any.current?.(e.key) === true) {
        e.preventDefault();
        return;
      }
      const dir = KEY_DIR[e.key];
      if (dir && !(typing && (dir === "left" || dir === "right"))) {
        e.preventDefault();
        if (e.repeat) {
          // Gedrückt gehalten: drosseln, sonst staut sich Arbeit auf dem Stick
          const now = performance.now();
          if (now - lastRepeat < REPEAT_MS) return;
          lastRepeat = now;
        }
        moveFocus(dir, document, e.repeat);
      } else if (e.key === "Enter" && !typing) {
        const cur = document.activeElement as HTMLElement | null;
        // Nie etwas in einem versteckten Bildschirm auslösen
        if (cur?.matches(SELECTOR) && !cur.closest(".tv-hidden")) {
          e.preventDefault();
          cur.click();
        }
      } else if (e.key === "Escape" || (e.key === "Backspace" && !typing) || e.key === "GoBack") {
        e.preventDefault();
        back.current();
      }
    };
    window.addEventListener("keydown", onKey);

    // Android: Zurück-Taste der Fernbedienung
    const listener = onBackButtonPress(() => back.current()).catch(() => null);

    return () => {
      window.removeEventListener("keydown", onKey);
      listener.then((l) => l?.unregister());
    };
  }, []);
}
