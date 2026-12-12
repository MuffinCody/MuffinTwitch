import { useEffect, useState } from "react";
import { t } from "../lib/i18n";
import { reloadAuth, tvLogin, type TvCode } from "./auth";

/**
 * Anmeldung am Fernseher ohne Tastatur: Code auf twitch.tv/activate eingeben
 * (Handy oder PC). Der Fernseher fragt regelmäßig nach, bis es geklappt hat.
 */
export function TvLogin({ onDone }: { onDone?(login: string): void }) {
  const [code, setCode] = useState<TvCode | null>(null);
  const [error, setError] = useState("");
  /** Erhöhen holt einen neuen Code (z. B. nach Ablauf) */
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    setCode(null);
    setError("");
    tvLogin
      .start()
      .then((c) => {
        if (cancelled) return;
        setCode(c);
        const expires = Date.now() + c.expires_in * 1000;
        const poll = async () => {
          if (cancelled) return;
          if (Date.now() > expires) return setAttempt((a) => a + 1);
          try {
            const r = await tvLogin.poll(c.device_code);
            if (cancelled) return;
            if (r === "pending") timer = window.setTimeout(poll, Math.max(c.interval, 3) * 1000);
            else {
              await reloadAuth();
              onDone?.(r);
            }
          } catch (e) {
            if (cancelled) return;
            setError(String(e));
            // Abgelaufen o. Ä.: nach kurzer Pause neuen Code holen
            timer = window.setTimeout(() => setAttempt((a) => a + 1), 4000);
          }
        };
        timer = window.setTimeout(poll, Math.max(c.interval, 3) * 1000);
      })
      .catch((e) => !cancelled && setError(String(e)));
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  const host = (code?.verification_uri ?? "https://www.twitch.tv/activate").replace(/^https?:\/\/(www\.)?/, "");

  return (
    <div className="tv-login">
      <h2 className="tv-login-title">{t("Bei Twitch anmelden")}</h2>
      <ol className="tv-login-steps">
        <li>{t("Öffne am Handy oder PC:")} <b>{host}</b></li>
        <li>{t("Melde dich dort an und gib diesen Code ein:")}</li>
      </ol>
      <div className="tv-login-code">{code ? code.user_code : "· · · · · · · ·"}</div>
      <div className="tv-login-wait">{error || (code ? t("Wartet auf die Eingabe …") : t("Code wird geholt …"))}</div>
      <button className="tv-btn" data-tv data-tv-autofocus tabIndex={0} onClick={() => setAttempt((a) => a + 1)}>
        {t("Neuen Code holen")}
      </button>
    </div>
  );
}
