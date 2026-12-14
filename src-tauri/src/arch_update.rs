//! Updates für Arch Linux (Paket aus dem Release, mit pacman installiert).
//!
//! Der Tauri-Updater kann AppImage, .deb und .rpm, aber kein pacman. Das Arch-Paket
//! entsteht aus dem .deb und hält sich darum selbst für ein .deb – der Updater würde
//! dpkg aufrufen. Deshalb hier ein eigener Weg mit derselben Sicherheit:
//! latest.json lesen (Eintrag `linux-x86_64-arch`), Paket laden, Signatur mit dem in
//! der App eingebauten öffentlichen Schlüssel prüfen und erst dann mit
//! `pkexec pacman -U` installieren (fragt nach dem Passwort).

use base64::Engine;
use minisign_verify::{PublicKey, Signature};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::AppState;

/// Eintrag in latest.json, den nur diese Datei kennt (der Tauri-Updater übergeht ihn)
const PLATFORM_KEY: &str = "linux-x86_64-arch";

#[derive(Serialize)]
pub struct ArchUpdate {
    version: String,
    notes: String,
    url: String,
    signature: String,
}

#[derive(Deserialize)]
struct Latest {
    version: String,
    notes: Option<String>,
    platforms: std::collections::HashMap<String, Platform>,
}

#[derive(Deserialize)]
struct Platform {
    url: String,
    signature: String,
}

/// Wert aus der Updater-Konfiguration (tauri.conf.json → plugins.updater)
fn updater_conf(app: &AppHandle, key: &str) -> Option<serde_json::Value> {
    app.config().plugins.0.get("updater")?.get(key).cloned()
}

fn parse_version(v: &str) -> Option<semver::Version> {
    semver::Version::parse(v.trim_start_matches('v')).ok()
}

/// Gibt es eine neuere Version mit Arch-Paket?
#[tauri::command]
pub async fn arch_update_check(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<Option<ArchUpdate>, String> {
    let endpoint = updater_conf(&app, "endpoints")
        .and_then(|e| e.get(0).and_then(|u| u.as_str().map(str::to_owned)))
        .ok_or("Kein Update-Server eingestellt")?;
    let res = state.http.get(&endpoint).send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    let latest: Latest = res.json().await.map_err(|e| e.to_string())?;

    let current = parse_version(&app.package_info().version.to_string()).ok_or("Eigene Version unlesbar")?;
    let remote = parse_version(&latest.version).ok_or("Version in latest.json unlesbar")?;
    if remote <= current {
        return Ok(None);
    }
    // Ältere Releases haben noch kein Arch-Paket: dann nur anzeigen, nicht installieren
    let Some(p) = latest.platforms.get(PLATFORM_KEY) else {
        return Err("Für diese Version gibt es noch kein Arch-Update".into());
    };
    Ok(Some(ArchUpdate {
        version: remote.to_string(),
        notes: latest.notes.unwrap_or_default(),
        url: p.url.clone(),
        signature: p.signature.clone(),
    }))
}

/// Signatur prüfen wie der Tauri-Updater: minisign mit dem eingebauten Schlüssel,
/// und die signierte Version muss die angekündigte sein (sonst ließe sich ein
/// altes, echt signiertes Paket als „neu“ unterschieben).
fn verify(bytes: &[u8], signature_b64: &str, pubkey_b64: &str, version: &str) -> Result<(), String> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let decode = |s: &str| -> Result<String, String> {
        let raw = b64.decode(s.trim()).map_err(|e| format!("Base64: {e}"))?;
        String::from_utf8(raw).map_err(|e| e.to_string())
    };
    let pk = PublicKey::decode(&decode(pubkey_b64)?).map_err(|e| format!("Schlüssel: {e}"))?;
    let sig = Signature::decode(&decode(signature_b64)?).map_err(|e| format!("Signatur: {e}"))?;
    pk.verify(bytes, &sig, true).map_err(|_| "Signatur passt nicht – Update abgebrochen".to_string())?;
    let signed_version = sig
        .trusted_comment()
        .split('\t')
        .find_map(|part| part.strip_prefix("version:"))
        .ok_or("Signatur ohne Versionsangabe – Update abgebrochen")?;
    if parse_version(signed_version) != parse_version(version) {
        return Err(format!("Signiert für {signed_version}, angekündigt {version} – Update abgebrochen"));
    }
    Ok(())
}

/// Paket laden, prüfen und mit pacman installieren. Danach startet das Frontend neu.
#[tauri::command]
pub async fn arch_update_install(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    version: String,
    url: String,
    signature: String,
) -> Result<(), String> {
    if !url.starts_with("https://github.com/") {
        return Err("Unerwartete Download-Adresse".into());
    }
    let pubkey = updater_conf(&app, "pubkey")
        .and_then(|v| v.as_str().map(str::to_owned))
        .ok_or("Kein öffentlicher Schlüssel eingebaut")?;

    let res = state.http.get(&url).send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("Download: HTTP {}", res.status().as_u16()));
    }
    let bytes = res.bytes().await.map_err(|e| e.to_string())?;
    verify(&bytes, &signature, &pubkey, &version)?;

    // pacman erkennt das Format an der Endung
    let path = std::env::temp_dir().join(format!("muffintwitch-update-{version}.pkg.tar.zst"));
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    let status = tokio::task::spawn_blocking({
        let path = path.clone();
        move || {
            std::process::Command::new("pkexec")
                .args(["pacman", "-U", "--noconfirm"])
                .arg(&path)
                .status()
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&path);
    match status {
        Ok(s) if s.success() => Ok(()),
        Ok(s) if s.code() == Some(126) || s.code() == Some(127) => Err("Installation abgebrochen (kein Passwort eingegeben)".into()),
        Ok(s) => Err(format!("pacman meldet Fehler (Code {})", s.code().unwrap_or(-1))),
        Err(e) => Err(format!("pkexec nicht gefunden: {e}")),
    }
}

/// Wurde die laufende App von pacman installiert?
pub fn installed_by_pacman() -> bool {
    let Ok(exe) = std::env::current_exe() else { return false };
    std::process::Command::new("pacman")
        .args(["-Qqo"])
        .arg(&exe)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::verify;

    #[test]
    fn rejects_wrong_signature() {
        // Früherer Schlüssel der App (bis 0.4.8) mit echter Signatur, die nicht zu den Daten passt
        let pk = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDk2QkJFRjk1MTlGN0MzMzgKUldRNHcvY1psZSs3bG5KODR3TlZIcGJrWXdQMkM1WVArZUt0d3BFVzdKZVZZUWNFY3poalhCRjAK";
        let sig = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRNHcvY1psZSs3bHNjWHlMOUhuSGN4MWxlaVpiUTY4MkMvREM1eGszSlI0Q3JvQjBCSXpuWThPbkRzTCtSN2YvcnFWbEVnNWNqRllJRy8zeko3VjNOR1V6dWYvTkJnQVFzPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2NzAzOTUxCWZpbGU6TXVmZmluVHdpdGNoXzAuNC42X3g2NC1zZXR1cC5leGUJdmVyc2lvbjowLjQuNgpUVWp1cnRwQlRONWN0Mnk0VURHSTJDenZ1SkNST0lnblZKMmxZT0JSbExyZE0rVUdsNzY3dkZjZlNYaExJS0Znenh1K2QwMFk2dTZ3Z2htalJ0V2JCdz09Cg==";
        assert!(verify(b"nicht das echte Paket", sig, pk, "0.4.6").is_err());
    }
}
