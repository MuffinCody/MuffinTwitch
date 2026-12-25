mod app_login;
mod arch_update;
mod chat_commands;
mod chatters;
mod auth;
mod drops;
mod follow;
mod points;
mod proxy;
mod stream_server;
mod share;
mod stream;
mod subs;
mod webapi;

use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;
use tauri::Manager;
use tokio::sync::Mutex;

pub struct AppState {
    pub http: reqwest::Client,
    pub auth: Mutex<auth::AuthData>,
    pub auth_path: PathBuf,
}

const USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

static LOG_PATH: OnceLock<PathBuf> = OnceLock::new();

/// Hängt eine Zeile an `nativ.log` im App-Konfigurationsordner an.
pub fn log_line(msg: &str) {
    let Some(path) = LOG_PATH.get() else { return };
    // Log klein halten
    if std::fs::metadata(path).map(|m| m.len() > 512 * 1024).unwrap_or(false) {
        let _ = std::fs::remove_file(path);
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let _ = writeln!(f, "[{ts}] {msg}");
    }
}

/// Fehler aus dem Frontend protokollieren.
#[tauri::command]
fn log_error(message: String) {
    log_line(&format!("frontend: {}", message.chars().take(2000).collect::<String>()));
}

/// Wie ist die App installiert? Bestimmt, ob sie sich selbst aktualisieren kann.
/// "windows", "appimage" und "linux-package" (deb/rpm) über den Tauri-Updater,
/// "arch" über den eigenen Weg in arch_update.rs.
#[tauri::command]
fn install_kind() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "android") {
        "android"
    } else if std::env::var_os("APPIMAGE").is_some() {
        "appimage"
    } else if arch_update::installed_by_pacman() {
        // Arch-Paket: eigener Update-Weg (der Tauri-Updater kennt kein pacman)
        "arch"
    } else {
        "linux-package"
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
struct LatestRelease {
    version: String,
    notes: Option<String>,
}

/// Neueste veröffentlichte Version (aus latest.json des neuesten GitHub-Releases).
/// Nur zum Anzeigen – installiert wird ausschließlich über den signierten Updater.
#[tauri::command]
async fn latest_release(state: tauri::State<'_, AppState>) -> Result<LatestRelease, String> {
    let res = state
        .http
        .get("https://github.com/MuffinCody/MuffinTwitch/releases/latest/download/latest.json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    let mut r: LatestRelease = res.json().await.map_err(|e| e.to_string())?;
    r.version = r.version.trim_start_matches('v').to_string();
    Ok(r)
}

/// Stürzt der Renderprozess des WebViews ab, wird die Seite neu geladen,
/// statt ein leeres/eingefrorenes Fenster zu hinterlassen.
#[cfg(windows)]
fn install_crash_recovery(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::ProcessFailedEventHandler;

    let _ = window.with_webview(|wv| unsafe {
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let handler = ProcessFailedEventHandler::create(Box::new(|sender, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(a) = &args {
                let _ = a.ProcessFailedKind(&mut kind);
            }
            log_line(&format!("WebView2-Prozess fehlgeschlagen: {:?}", kind.0));
            let reload = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE;
            if reload {
                if let Some(s) = sender {
                    let _ = s.Reload();
                }
            }
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_ProcessFailed(&handler, &mut token);
    });
}

/// Ab dieser Hauptversion läuft der DMA-BUF-Renderer von WebKitGTK mit NVIDIA
/// (explizite Synchronisierung unter Wayland gibt es seit 555, stabil ab 560).
#[cfg(target_os = "linux")]
const NVIDIA_DMABUF_OK: u32 = 560;

/// NVIDIA-Treiber geladen, der für den DMA-BUF-Renderer zu alt ist?
/// Unbekannte Version gilt als alt – lieber langsamer als ein leeres Fenster.
#[cfg(target_os = "linux")]
fn nvidia_needs_dmabuf_workaround() -> bool {
    let Ok(text) = std::fs::read_to_string("/proc/driver/nvidia/version") else {
        // Kein NVIDIA-Treiber (oder nicht lesbar): Ordner da → vorsichtshalber alt
        return std::path::Path::new("/proc/driver/nvidia").exists();
    };
    nvidia_major(&text).map_or(true, |major| major < NVIDIA_DMABUF_OK)
}

/// Hauptversion aus „NVRM version: NVIDIA UNIX … Kernel Module  620.85.02  Release Build …“
#[cfg(target_os = "linux")]
fn nvidia_major(text: &str) -> Option<u32> {
    let line = text.lines().next()?;
    line.split_whitespace()
        .filter(|w| w.contains('.') && w.chars().all(|c| c.is_ascii_digit() || c == '.'))
        .find_map(|w| w.split('.').next()?.parse().ok())
}

#[cfg(all(test, target_os = "linux"))]
mod nvidia_tests {
    use super::nvidia_major;

    #[test]
    fn reads_major_version() {
        let open = "NVRM version: NVIDIA UNIX Open Kernel Module for x86_64  620.85.02  Release Build  (builder)  Mi 9. Dez 2026\nGCC version: gcc 15.2";
        assert_eq!(nvidia_major(open), Some(620));
        let classic = "NVRM version: NVIDIA UNIX x86_64 Kernel Module  550.120  Fri Sep 13 10:10:01 UTC 2024";
        assert_eq!(nvidia_major(classic), Some(550));
        assert_eq!(nvidia_major("kaputt"), None);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    std::panic::set_hook(Box::new(|info| {
        log_line(&format!("PANIC: {info}"));
    }));

    // Linux + alter NVIDIA-Treiber: WebKitGTK zeigt mit dem DMA-BUF-Renderer oft nur
    // ein leeres Fenster. Neuere Treiber können ihn – und ohne ihn ruckelt das Video im
    // Fenster, weil jedes Bild über den Hauptspeicher kopiert wird. Selbst gesetzt
    // (z. B. WEBKIT_DISABLE_DMABUF_RENDERER=0) hat immer Vorrang.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() && nvidia_needs_dmabuf_workaround() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    // Selbst-Update und Neustart gibt es nur auf dem Desktop (Android: neue APK installieren)
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());

    builder
        .setup(|app| {
            let dir = app.path().app_config_dir()?;
            std::fs::create_dir_all(&dir).ok();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
            }
            let _ = LOG_PATH.set(dir.join("nativ.log"));
            let auth_path = dir.join("auth.json");
            let auth = auth::AuthData::load(&auth_path);
            let http = reqwest::Client::builder()
                .user_agent(USER_AGENT)
                .gzip(true)
                .pool_max_idle_per_host(16)
                // Weiterleitungen nur auf HTTPS-Adressen mit Namen (keine IPs/localhost)
                .redirect(reqwest::redirect::Policy::custom(|a| {
                    let ok = a.url().scheme() == "https"
                        && matches!(a.url().host(), Some(url::Host::Domain(h)) if h != "localhost" && !h.ends_with(".localhost"));
                    if !ok || a.previous().len() > 5 {
                        a.stop()
                    } else {
                        a.follow()
                    }
                }))
                .connect_timeout(std::time::Duration::from_secs(10))
                .timeout(std::time::Duration::from_secs(30))
                .build()?;
            // Segmente für niedrige Latenz Stück für Stück durchreichen (nur Desktop)
            #[cfg(desktop)]
            stream_server::start(http.clone());
            app.manage(AppState {
                http,
                auth: Mutex::new(auth),
                auth_path,
            });

            #[cfg(windows)]
            if let Some(w) = app.get_webview_window("main") {
                install_crash_recovery(&w);
            }
            Ok(())
        })
        // Lokaler Proxy für HLS-Playlists/-Segmente (umgeht CORS im WebView)
        .register_asynchronous_uri_scheme_protocol("twproxy", |ctx, request, responder| {
            let client = ctx.app_handle().state::<AppState>().http.clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(proxy::handle(client, request).await);
            });
        })
        .invoke_handler(tauri::generate_handler![
            log_error,
            install_kind,
            latest_release,
            arch_update::arch_update_check,
            arch_update::arch_update_install,
            stream::get_stream_url,
            stream_server::stream_base,
            points::channel_points,
            points::claim_points,
            drops::drops_inventory,
            drops::drops_campaigns,
            drops::claim_drop,
            follow::follow_channel,
            webapi::followed_live_web,
            webapi::is_following_web,
            webapi::user_emotes_web,
            webapi::twitch_gql,
            points::points_menu,
            points::redeem_reward,
            auth::auth_get,
            auth::auth_web_login,
            auth::auth_logout,
            auth::auth_chat_credentials,
            auth::tv_login_start,
            auth::tv_login_poll,
            app_login::app_login_start,
            app_login::app_login_poll,
            app_login::app_logout,
            app_login::send_whisper,
            chat_commands::chat_command,
            chat_commands::create_clip,
            stream::get_live_vod,
            share::chat_notifications,
            share::share_resub,
            share::share_milestone,
            subs::sub_status,
            chatters::channel_roles,
        ])
        .run(tauri::generate_context!())
        .expect("Fehler beim Starten der Anwendung");
}
