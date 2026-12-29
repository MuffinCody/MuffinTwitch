//! Updates über den Paketmanager: Arch (pacman) und Fedora (dnf).
//!
//! Der Tauri-Updater kann AppImage, .deb und .rpm, aber:
//! * Arch: kein pacman. Das Arch-Paket entsteht aus dem .deb und hält sich darum selbst für
//!   ein .deb – der Updater würde dpkg aufrufen.
//! * Fedora: Er ruft `rpm -U` auf. Neue Fedora-Versionen lehnen dabei Pakete ohne GPG-Signatur
//!   ab („does not verify: no signature“). `dnf install` nimmt lokale Dateien an.
//!
//! Deshalb hier ein eigener Weg mit derselben Sicherheit: latest.json lesen, Paket laden,
//! Signatur mit dem in der App eingebauten öffentlichen Schlüssel prüfen und erst dann mit
//! pacman bzw. dnf installieren (pkexec fragt nach dem Passwort).

use base64::Engine;
use minisign_verify::{PublicKey, Signature};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::AppState;

/// Paketmanager, der die laufende App installiert hat
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Manager {
    Pacman,
    Dnf,
}

impl Manager {
    /// Für das Frontend (install_kind)
    pub fn kind(self) -> &'static str {
        match self {
            Manager::Pacman => "arch",
            Manager::Dnf => "fedora",
        }
    }

    /// Eintrag in latest.json. Den für Arch kennt nur diese Datei, der Tauri-Updater übergeht ihn.
    fn platform_key(self) -> &'static str {
        match self {
            Manager::Pacman => "linux-x86_64-arch",
            Manager::Dnf => "linux-x86_64-rpm",
        }
    }

    /// Der Paketmanager erkennt das Format an der Endung
    fn extension(self) -> &'static str {
        match self {
            Manager::Pacman => "pkg.tar.zst",
            Manager::Dnf => "rpm",
        }
    }

    fn install_args(self) -> [&'static str; 3] {
        match self {
            Manager::Pacman => ["pacman", "-U", "--noconfirm"],
            Manager::Dnf => ["dnf", "install", "-y"],
        }
    }
}

fn succeeds(program: &str, args: &[&std::ffi::OsStr]) -> bool {
    std::process::Command::new(program)
        .args(args)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Welcher Paketmanager hat die laufende App installiert? `None`: keiner von beiden
/// (oder ein System mit rpm, aber ohne dnf) → der Tauri-Updater ist zuständig.
pub fn installed_by() -> Option<Manager> {
    let exe = std::env::current_exe().ok()?;
    let exe = exe.as_os_str();
    if succeeds("pacman", &["-Qqo".as_ref(), exe]) {
        Some(Manager::Pacman)
    } else if succeeds("rpm", &["-qf".as_ref(), exe]) && succeeds("dnf", &["--version".as_ref()]) {
        Some(Manager::Dnf)
    } else {
        None
    }
}

/// Neuer Ordner nur für diesen Benutzer (0700). In /tmp selbst könnte ein anderer Benutzer die
/// geprüfte Datei vor der Installation austauschen.
fn private_dir() -> Result<std::path::PathBuf, String> {
    let mut raw = [0u8; 8];
    getrandom::fill(&mut raw).map_err(|e| e.to_string())?;
    let name: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    let dir = std::env::temp_dir().join(format!("peekaro-update-{name}"));
    #[allow(unused_mut)] // unter Windows bleibt es beim Standard (dort läuft das hier nie)
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[derive(Serialize)]
pub struct PackageUpdate {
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

/// Gibt es eine neuere Version mit passendem Paket?
#[tauri::command]
pub async fn package_update_check(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<Option<PackageUpdate>, String> {
    let manager = installed_by().ok_or("Nicht über pacman oder dnf installiert")?;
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
    // Release ohne passendes Paket: dann nur anzeigen, nicht installieren
    let Some(p) = latest.platforms.get(manager.platform_key()) else {
        return Err("Für diese Version gibt es noch kein passendes Paket".into());
    };
    Ok(Some(PackageUpdate {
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

/// Paket laden, prüfen und mit pacman bzw. dnf installieren. Danach startet das Frontend neu.
#[tauri::command]
pub async fn package_update_install(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    version: String,
    url: String,
    signature: String,
) -> Result<(), String> {
    if !url.starts_with("https://github.com/") {
        return Err("Unerwartete Download-Adresse".into());
    }
    let manager = installed_by().ok_or("Nicht über pacman oder dnf installiert")?;
    let pubkey = updater_conf(&app, "pubkey")
        .and_then(|v| v.as_str().map(str::to_owned))
        .ok_or("Kein öffentlicher Schlüssel eingebaut")?;

    let res = state.http.get(&url).send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("Download: HTTP {}", res.status().as_u16()));
    }
    let bytes = res.bytes().await.map_err(|e| e.to_string())?;
    verify(&bytes, &signature, &pubkey, &version)?;

    let dir = private_dir()?;
    let path = dir.join(format!("peekaro-{version}.{}", manager.extension()));
    let written = std::fs::write(&path, &bytes).map_err(|e| e.to_string());
    let args = manager.install_args();
    let status = match written {
        Ok(()) => tokio::task::spawn_blocking(move || std::process::Command::new("pkexec").args(args).arg(&path).status())
            .await
            .map_err(|e| e.to_string()),
        Err(e) => Err(e),
    };
    let _ = std::fs::remove_dir_all(&dir);
    let status = status?;
    match status {
        Ok(s) if s.success() => Ok(()),
        Ok(s) if s.code() == Some(126) || s.code() == Some(127) => Err("Installation abgebrochen (kein Passwort eingegeben)".into()),
        Ok(s) => Err(format!("{} meldet Fehler (Code {})", args[0], s.code().unwrap_or(-1))),
        Err(e) => Err(format!("pkexec nicht gefunden: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::{private_dir, verify, Manager};

    #[test]
    fn package_managers() {
        assert_eq!(Manager::Pacman.install_args(), ["pacman", "-U", "--noconfirm"]);
        assert_eq!((Manager::Pacman.platform_key(), Manager::Pacman.extension()), ("linux-x86_64-arch", "pkg.tar.zst"));
        assert_eq!(Manager::Dnf.install_args(), ["dnf", "install", "-y"]);
        assert_eq!((Manager::Dnf.platform_key(), Manager::Dnf.extension()), ("linux-x86_64-rpm", "rpm"));
    }

    #[cfg(unix)]
    #[test]
    fn update_dir_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = private_dir().unwrap();
        let mode = std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
        std::fs::remove_dir(&dir).unwrap();
        assert_eq!(mode, 0o700);
    }

    #[test]
    fn rejects_wrong_signature() {
        // Früherer Schlüssel der App (bis 0.4.8) mit echter Signatur, die nicht zu den Daten passt
        let pk = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDk2QkJFRjk1MTlGN0MzMzgKUldRNHcvY1psZSs3bG5KODR3TlZIcGJrWXdQMkM1WVArZUt0d3BFVzdKZVZZUWNFY3poalhCRjAK";
        let sig = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRNHcvY1psZSs3bHNjWHlMOUhuSGN4MWxlaVpiUTY4MkMvREM1eGszSlI0Q3JvQjBCSXpuWThPbkRzTCtSN2YvcnFWbEVnNWNqRllJRy8zeko3VjNOR1V6dWYvTkJnQVFzPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2NzAzOTUxCWZpbGU6TXVmZmluVHdpdGNoXzAuNC42X3g2NC1zZXR1cC5leGUJdmVyc2lvbjowLjQuNgpUVWp1cnRwQlRONWN0Mnk0VURHSTJDenZ1SkNST0lnblZKMmxZT0JSbExyZE0rVUdsNzY3dkZjZlNYaExJS0Znenh1K2QwMFk2dTZ3Z2htalJ0V2JCdz09Cg==";
        assert!(verify(b"nicht das echte Paket", sig, pk, "0.4.6").is_err());
    }
}
