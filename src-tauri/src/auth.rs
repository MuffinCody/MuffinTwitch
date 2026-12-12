//! Twitch-Login: Die echte twitch.tv-Loginseite öffnet sich in einem eigenen
//! Fenster. Danach wird das Sitzungs-Token (`auth-token`-Cookie) übernommen –
//! damit laufen Chat, gefolgte Kanäle, Kanalpunkte und Turbo/Abo ohne Werbung.
//!
//! Optional und getrennt davon: eine eigene Twitch-App (siehe `app_login.rs`).

use crate::stream::WEB_CLIENT_ID;
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

const LOGIN_WINDOW: &str = "twitch-login";

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct AuthData {
    pub web_token: Option<String>,
    pub web_login: Option<String>,
    pub web_user_id: Option<String>,
    /// Client-ID, zu der das Token gehört (None = twitch.tv-Webseite).
    /// Twitch nimmt ein Token nur zusammen mit der Client-ID an, für die es ausgestellt wurde.
    pub web_client_id: Option<String>,
    // Optionale eigene Twitch-App (Device Code Flow, offizielle Helix-API)
    pub client_id: String,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub login: Option<String>,
    pub user_id: Option<String>,
}

impl AuthData {
    pub fn load(path: &Path) -> Self {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub(crate) fn save(&self, path: &Path) {
        let Ok(s) = serde_json::to_string_pretty(self) else { return };
        // Linux/macOS: nur für den eigenen Benutzer lesbar (0600).
        // Windows: %APPDATA% ist ohnehin nur für den eigenen Benutzer zugänglich.
        #[cfg(unix)]
        {
            use std::io::Write;
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(path)
            {
                let _ = f.write_all(s.as_bytes());
            }
        }
        #[cfg(not(unix))]
        {
            let _ = std::fs::write(path, s);
        }
    }

    fn clear(&mut self) {
        self.web_token = None;
        self.web_login = None;
        self.web_user_id = None;
        self.web_client_id = None;
    }

    /// Client-ID für Anfragen mit dem Login-Token
    pub(crate) fn token_client_id(&self) -> String {
        self.web_client_id.clone().unwrap_or_else(|| WEB_CLIENT_ID.to_string())
    }

    fn logged_in(&self) -> bool {
        self.web_token.is_some() && self.web_login.is_some()
    }

    pub(crate) fn clear_app(&mut self) {
        self.access_token = None;
        self.refresh_token = None;
        self.login = None;
        self.user_id = None;
    }

    pub(crate) fn has_app(&self) -> bool {
        self.access_token.is_some() && self.user_id.is_some()
    }
}

#[derive(Serialize)]
pub struct AuthInfo {
    logged_in: bool,
    login: Option<String>,
    user_id: Option<String>,
    /// eigene Twitch-App verbunden
    app: bool,
    app_login: Option<String>,
    client_id: String,
}

impl From<&AuthData> for AuthInfo {
    fn from(a: &AuthData) -> Self {
        AuthInfo {
            logged_in: a.logged_in(),
            login: a.web_login.clone(),
            user_id: a.web_user_id.clone(),
            app: a.has_app(),
            app_login: if a.has_app() { a.login.clone() } else { None },
            client_id: a.client_id.clone(),
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct ValidateResponse {
    pub(crate) login: String,
    pub(crate) user_id: String,
}

/// Ergebnis der Token-Prüfung: gültig, ungültig (401) oder nicht erreichbar.
pub(crate) enum Check {
    Valid(ValidateResponse),
    Invalid,
    Unreachable,
}

pub(crate) async fn check(http: &reqwest::Client, token: &str) -> Check {
    let res = http
        .get("https://id.twitch.tv/oauth2/validate")
        .header("Authorization", format!("OAuth {token}"))
        .send()
        .await;
    match res {
        Ok(r) if r.status().is_success() => match r.json().await {
            Ok(v) => Check::Valid(v),
            Err(_) => Check::Unreachable,
        },
        Ok(r) if r.status().as_u16() == 401 => Check::Invalid,
        _ => Check::Unreachable,
    }
}

/// Prüft das gespeicherte Token und liefert den Status.
#[tauri::command]
pub async fn auth_get(state: State<'_, AppState>) -> Result<AuthInfo, String> {
    let mut auth = state.auth.lock().await;
    if let Some(token) = auth.web_token.clone() {
        match check(&state.http, &token).await {
            Check::Valid(v) => {
                auth.web_login = Some(v.login);
                auth.web_user_id = Some(v.user_id);
            }
            Check::Unreachable => {}
            Check::Invalid => auth.clear(),
        }
    }
    crate::app_login::refresh_status(&state.http, &mut auth).await;
    auth.save(&state.auth_path);
    Ok(AuthInfo::from(&*auth))
}

/// Android/TV: Es gibt kein zweites Fenster. Dort meldet man sich mit einem
/// Code an (`tv_login_start` / `tv_login_poll`).
#[cfg(mobile)]
#[tauri::command]
pub async fn auth_web_login(_app: AppHandle) -> Result<(), String> {
    Err("Auf dem Fernseher bitte mit Code anmelden".into())
}

// ---------- Anmeldung am Fernseher: Code auf twitch.tv/activate eingeben ----------

/// Client-ID der Twitch-App für Fernseher. Nur sie bietet den Gerätecode-Ablauf
/// über twitch.tv/activate an; das Token gilt dann für GQL mit derselben Client-ID.
const TV_CLIENT_ID: &str = "ue6666qo983tsx6so1t0vnawi233wa";
const TV_SCOPES: &str = "chat:read chat:edit user:read:follows";

#[derive(Serialize, Deserialize)]
pub struct TvCode {
    device_code: String,
    user_code: String,
    verification_uri: String,
    expires_in: u64,
    interval: u64,
}

/// Fordert einen Anmeldecode an, den man auf twitch.tv/activate eingibt.
#[tauri::command]
pub async fn tv_login_start(state: State<'_, AppState>) -> Result<TvCode, String> {
    let res = state
        .http
        .post("https://id.twitch.tv/oauth2/device")
        .form(&[("client_id", TV_CLIENT_ID), ("scopes", TV_SCOPES)])
        .send()
        .await
        .map_err(|e| format!("Netzwerkfehler: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("Twitch hat keinen Code geliefert ({})", res.status()));
    }
    res.json().await.map_err(|e| e.to_string())
}

/// Fragt nach, ob der Code schon eingegeben wurde.
/// Ok("pending") = noch warten, Ok(login) = angemeldet.
#[tauri::command]
pub async fn tv_login_poll(state: State<'_, AppState>, app: AppHandle, device_code: String) -> Result<String, String> {
    let res = state
        .http
        .post("https://id.twitch.tv/oauth2/token")
        .form(&[
            ("client_id", TV_CLIENT_ID),
            ("scopes", TV_SCOPES),
            ("device_code", device_code.as_str()),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ])
        .send()
        .await
        .map_err(|e| format!("Netzwerkfehler: {e}"))?;
    let body: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;
    if let Some(token) = body["access_token"].as_str() {
        let Check::Valid(v) = check(&state.http, token).await else {
            return Err("Anmeldung fehlgeschlagen – bitte erneut versuchen.".into());
        };
        let mut auth = state.auth.lock().await;
        auth.web_token = Some(token.to_string());
        auth.web_login = Some(v.login.clone());
        auth.web_user_id = Some(v.user_id);
        auth.web_client_id = Some(TV_CLIENT_ID.to_string());
        auth.save(&state.auth_path);
        drop(auth);
        let _ = app.emit("auth-changed", ());
        return Ok(v.login);
    }
    match body["message"].as_str().unwrap_or("") {
        "authorization_pending" | "slow_down" => Ok("pending".into()),
        "expired_token" | "invalid device code" => Err("Code abgelaufen – neuer Code wird geholt.".into()),
        m => Err(format!("Twitch: {m}")),
    }
}

/// Öffnet die twitch.tv-Loginseite in einem eigenen Fenster und übernimmt
/// nach erfolgreichem Login das Sitzungs-Token.
#[cfg(desktop)]
#[tauri::command]
pub async fn auth_web_login(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(LOGIN_WINDOW) {
        let _ = w.set_focus();
        return Ok(());
    }
    let url: url::Url = "https://www.twitch.tv/login".parse().unwrap();
    // Privatmodus: Die Browsersitzung bleibt nicht im App-Profil liegen.
    // Das Fenster hat keinerlei Zugriff auf App-Befehle (keine Capability).
    WebviewWindowBuilder::new(&app, LOGIN_WINDOW, WebviewUrl::External(url))
        .title("Bei Twitch anmelden")
        .inner_size(520.0, 780.0)
        .incognito(true)
        .build()
        .map_err(|e| e.to_string())?;

    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let twitch: url::Url = "https://www.twitch.tv".parse().unwrap();
        // max. 15 Minuten warten
        for _ in 0..1100 {
            tokio::time::sleep(Duration::from_millis(800)).await;
            let Some(w) = app2.get_webview_window(LOGIN_WINDOW) else { return };
            let Ok(cookies) = w.cookies_for_url(twitch.clone()) else { continue };
            let Some(token) = cookies
                .iter()
                .find(|c| c.name() == "auth-token" && !c.value().is_empty())
                .map(|c| c.value().to_string())
            else {
                continue;
            };
            let state = app2.state::<AppState>();
            let Check::Valid(v) = check(&state.http, &token).await else { continue };
            {
                let mut auth = state.auth.lock().await;
                auth.web_token = Some(token);
                auth.web_client_id = None;
                auth.web_login = Some(v.login);
                auth.web_user_id = Some(v.user_id);
                auth.save(&state.auth_path);
            }
            let _ = w.close();
            let _ = app2.emit("auth-changed", ());
            return;
        }
        if let Some(w) = app2.get_webview_window(LOGIN_WINDOW) {
            let _ = w.close();
        }
    });
    Ok(())
}

/// Abmelden: Token bei Twitch widerrufen und lokal löschen.
#[tauri::command]
pub async fn auth_logout(state: State<'_, AppState>) -> Result<(), String> {
    let mut auth = state.auth.lock().await;
    if let Some(token) = auth.web_token.clone() {
        let client_id = auth.token_client_id();
        let _ = state
            .http
            .post("https://id.twitch.tv/oauth2/revoke")
            .form(&[("client_id", client_id.as_str()), ("token", token.as_str())])
            .send()
            .await;
    }
    auth.clear();
    auth.save(&state.auth_path);
    Ok(())
}

#[derive(Serialize)]
pub struct ChatCredentials {
    login: String,
    token: String,
}

/// Zugangsdaten für den IRC-Chat (Senden von Nachrichten).
#[tauri::command]
pub async fn auth_chat_credentials(state: State<'_, AppState>) -> Result<Option<ChatCredentials>, String> {
    let auth = state.auth.lock().await;
    if let (true, Some(l), Some(t)) = (auth.logged_in(), &auth.web_login, &auth.web_token) {
        return Ok(Some(ChatCredentials { login: l.clone(), token: t.clone() }));
    }
    Ok(None)
}
