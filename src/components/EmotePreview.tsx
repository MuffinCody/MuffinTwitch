import { useEffect, useState, type RefObject } from "react";

/** Größte Variante aus einem srcset ("url 1x, url 2x, url 4x") */
function largest(srcset: string, fallback: string): string {
  const parts = srcset.split(",").map((p) => p.trim().split(/\s+/)[0]).filter(Boolean);
  return parts[parts.length - 1] ?? fallback;
}

interface Shown {
  src: string;
  name: string;
  provider: string;
  x: number;
  top: number;
  bottom: number;
}

/**
 * Große Emote-Vorschau beim Überfahren eines Emotes im Chat. Ein einziges Element für den
 * ganzen Chat (Ereignis-Delegation) statt eines Tooltips pro Emote – bei hunderten Zeilen
 * bleibt das Rendern so billig.
 */
export function EmotePreview({ container }: { container: RefObject<HTMLElement | null> }) {
  const [shown, setShown] = useState<Shown | null>(null);

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const over = (e: MouseEvent) => {
      const img = (e.target as HTMLElement).closest?.("img.emote") as HTMLImageElement | null;
      if (!img) return;
      const r = img.getBoundingClientRect();
      setShown({
        src: largest(img.getAttribute("srcset") ?? "", img.src),
        name: img.alt,
        provider: img.dataset.provider ?? "",
        x: r.left + r.width / 2,
        top: r.top,
        bottom: r.bottom,
      });
    };
    const out = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest?.("img.emote")) setShown(null);
    };
    // Beim Scrollen stimmt die Position nicht mehr
    const hide = () => setShown(null);
    el.addEventListener("mouseover", over);
    el.addEventListener("mouseout", out);
    el.addEventListener("scroll", hide, { passive: true });
    return () => {
      el.removeEventListener("mouseover", over);
      el.removeEventListener("mouseout", out);
      el.removeEventListener("scroll", hide);
    };
  }, [container]);

  if (!shown) return null;
  // Über dem Emote anzeigen; oben zu wenig Platz → darunter. Waagerecht im Fenster halten.
  const W = 140;
  const H = 150;
  const above = shown.top > H + 12;
  const left = Math.min(Math.max(8, shown.x - W / 2), window.innerWidth - W - 8);
  return (
    <div
      className="emote-preview"
      style={{ left, width: W, ...(above ? { bottom: window.innerHeight - shown.top + 8 } : { top: shown.bottom + 8 }) }}
    >
      <div className="emote-preview-img">
        <img src={shown.src} alt="" />
      </div>
      <b>{shown.name}</b>
      {shown.provider && <small>{shown.provider}</small>}
    </div>
  );
}
