import { useRef, useState } from "react";
import { updateSettings, useSettings } from "../lib/settings";
import { addOwnSound, MENTION_SOUNDS, playSound, removeOwnSound } from "../lib/sound";
import { useT } from "../lib/i18n";
import { Icon } from "./Icon";

/** Einstellungen → Chat → Erwähnungen: Ton wählen, Lautstärke, eigene Sounddateien */
export function MentionSoundSettings() {
  const t = useT();
  const s = useSettings();
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = (id: string) => {
    updateSettings({ mentionSoundId: id });
    playSound(id, s.mentionVolume);
  };
  const add = async (f: File) => {
    setError(null);
    setBusy(true);
    try {
      playSound(await addOwnSound(f), s.mentionVolume);
    } catch (e) {
      setError(typeof e === "string" ? e : "Die Datei konnte nicht gelesen werden.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="row">
        <span className="row-label">{t("Ton")}</span>
        <select value={s.mentionSoundId} onChange={(e) => choose(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
          {MENTION_SOUNDS.map((m) => (
            <option key={m.id} value={m.id}>
              {t(m.label)}
            </option>
          ))}
          {s.ownSounds.length > 0 && (
            <optgroup label={t("Eigene Töne")}>
              {s.ownSounds.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <button onClick={() => playSound(s.mentionSoundId, s.mentionVolume)}>Test</button>
      </div>
      <div className="row">
        <span className="row-label">{t("Lautstärke")}</span>
        <input type="range" min={0.05} max={1} step={0.05} value={s.mentionVolume} onChange={(e) => updateSettings({ mentionVolume: Number(e.target.value) })} />
        <span className="row-value">{Math.round(s.mentionVolume * 100)} %</span>
      </div>
      <div className="row own-sounds">
        <span className="row-label">{t("Eigene Töne")}</span>
        {s.ownSounds.map((o) => (
          <span key={o.id} className={`own-sound ${o.id === s.mentionSoundId ? "on" : ""}`}>
            <button className="own-sound-name" title={t("Diesen Ton benutzen")} onClick={() => choose(o.id)}>
              {o.name}
            </button>
            <button title={t("Ton entfernen")} onClick={() => removeOwnSound(o.id)}>
              <Icon name="close" size={12} />
            </button>
          </span>
        ))}
        <button disabled={busy} onClick={() => file.current?.click()}>
          {t("+ Datei hinzufügen")}
        </button>
        <input
          ref={file}
          type="file"
          accept="audio/*,.mp3,.ogg,.wav,.m4a,.flac,.opus"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            // Zurücksetzen, damit dieselbe Datei noch einmal gewählt werden kann
            e.target.value = "";
            if (f) add(f);
          }}
        />
      </div>
      {error && <p className="small own-sound-error">{t(error)}</p>}
      <p className="muted small">{t("Eigene Töne: MP3, OGG oder WAV, höchstens 5 MB. Gespielt werden höchstens 10 Sekunden.")}</p>
    </>
  );
}
