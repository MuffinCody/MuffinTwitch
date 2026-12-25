import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon } from "./Icon";
import { t } from "../lib/i18n";
import type { Frame, FrameHistory } from "../lib/frameHistory";

/** Vorschau: die Bilder des Clip-Zeitraums als schnelle Schleife (8 Bilder/s) */
function ClipPreview({ frames, seconds }: { frames: FrameHistory; seconds: number }) {
  const [list, setList] = useState<Frame[]>(() => frames.last(seconds));
  const [i, setI] = useState(0);
  useEffect(() => {
    const tm = window.setInterval(() => {
      setI((n) => {
        if (n + 1 < list.length) return n + 1;
        // Schleife von vorn, mit den neuesten Bildern
        setList(frames.last(seconds));
        return 0;
      });
    }, 125);
    return () => window.clearInterval(tm);
  }, [frames, seconds, list.length]);
  // Länge geändert → sofort neu
  useEffect(() => {
    setList(frames.last(seconds));
    setI(0);
  }, [frames, seconds]);
  const f = list[Math.min(i, list.length - 1)];
  if (!f) return null;
  const ago = Math.max(0, Math.round((Date.now() - f.at) / 1000));
  return (
    <div className="clip-preview">
      <img src={f.url} alt="" />
      <span className="clip-preview-time">−{ago} s</span>
      <div className="clip-preview-bar" style={{ width: `${((i + 1) / list.length) * 100}%` }} />
    </div>
  );
}

/**
 * Clip mit Titel und Länge erstellen. Twitch veröffentlicht einen Clip aus der API sofort und
 * bietet keine Schnittstelle zum nachträglichen Ändern – darum wird beides vorher festgelegt.
 */
export function ClipDialog(p: { channelId: string; defaultTitle: string; frames: FrameHistory | null; onClose(): void }) {
  const [title, setTitle] = useState(p.defaultTitle.slice(0, 100));
  const [duration, setDuration] = useState(30);
  const [state, setState] = useState<{ busy?: boolean; error?: string; id?: string; copied?: boolean }>({});
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const create = async () => {
    if (state.busy) return;
    setState({ busy: true });
    try {
      const c = await invoke<{ id: string; edit_url: string }>("create_clip", { channelId: p.channelId, title, duration });
      setState({ id: c.id });
    } catch (e) {
      setState({ error: String(e) });
    }
  };
  const url = state.id ? `https://clips.twitch.tv/${state.id}` : "";

  return (
    <div
      className="clip-dialog"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") p.onClose();
      }}
    >
      <div className="clip-head">
        <Icon name="clip" size={18} /> <b>{state.id ? t("Clip veröffentlicht") : t("Clip erstellen")}</b>
        <button className="icon-btn" onClick={p.onClose} title={t("Schließen")}>
          <Icon name="close" size={16} />
        </button>
      </div>
      {state.id ? (
        <>
          <p className="muted small">{t("Der Clip braucht bei Twitch ein paar Sekunden, bis er abrufbar ist.")}</p>
          <code className="clip-url">{url}</code>
          <div className="clip-actions">
            <button
              onClick={() => {
                navigator.clipboard.writeText(url).then(() => setState((s) => ({ ...s, copied: true })));
              }}
            >
              {state.copied ? t("Kopiert") : t("Link kopieren")}
            </button>
            <button className="primary" onClick={() => openUrl(url).catch(() => {})}>
              {t("Ansehen")}
            </button>
          </div>
        </>
      ) : (
        <>
          {p.frames && <ClipPreview frames={p.frames} seconds={duration} />}
          <label className="clip-field">
            <span>{t("Titel")}</span>
            <input
              ref={inputRef}
              value={title}
              maxLength={100}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && create()}
              placeholder={t("Titel des Clips")}
            />
          </label>
          <label className="clip-field">
            <span>{t("Länge: {n} s", { n: duration })}</span>
            <input type="range" min={5} max={60} step={1} value={duration} onChange={(e) => setDuration(Number(e.target.value))} />
          </label>
          <p className="muted small">{t("Twitch nimmt die letzten {n} Sekunden vor dem Klick auf „Erstellen“ und veröffentlicht den Clip sofort.", { n: duration })}</p>
          {state.error && <p className="clip-error">{t(state.error)}</p>}
          <div className="clip-actions">
            <button onClick={p.onClose}>{t("Abbrechen")}</button>
            <button className="primary" disabled={state.busy} onClick={create}>
              {state.busy ? t("Wird erstellt …") : t("Erstellen")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
