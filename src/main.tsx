import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import "./styles.css";
import "./ui.css";

// Kontextmenü des WebViews im Release ausblenden (außer in Eingabefeldern)
if (!import.meta.env.DEV) {
  window.addEventListener("contextmenu", (e) => {
    const t = e.target as HTMLElement;
    if (!t.closest("input, textarea")) e.preventDefault();
  });
}

/** Fernseher-Oberfläche: auf Android (TV/Fire TV) oder zum Testen mit ?tv in der Adresse */
async function isTv(): Promise<boolean> {
  if (new URLSearchParams(location.search).has("tv")) return true;
  try {
    return (await invoke<string>("install_kind")) === "android";
  } catch {
    return false;
  }
}

isTv().then(async (tv) => {
  const root = ReactDOM.createRoot(document.getElementById("root")!);
  if (tv) {
    // Nur laden, wenn gebraucht: Der Desktop bekommt den TV-Code nie mit
    const { TvApp } = await import("./tv/TvApp");
    await import("./tv/tv.css");
    root.render(
      <React.StrictMode>
        <TvApp />
      </React.StrictMode>,
    );
  } else {
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
  }
});
