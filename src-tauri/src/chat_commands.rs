//! Chat-Befehle wie /ban, /timeout, /raid über die offizielle Helix-API.
//!
//! Twitch nimmt seit Februar 2023 außer /me keine Befehle mehr über den IRC-Chat an.
//! Jeder Befehl ist hier fest auf genau eine API-Anfrage abgebildet (Erlaubnisliste) –
//! das Frontend kann keine beliebigen API-Aufrufe auslösen.

use crate::app_login::{app_user_id, helix};
use crate::AppState;
use reqwest::Method;
use serde_json::{json, Value};
use tauri::State;

fn is_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 20 && s.chars().all(|c| c.is_ascii_digit())
}

fn clean_login(s: &str) -> Option<String> {
    let l = s.trim().trim_start_matches('@').to_lowercase();
    (!l.is_empty() && l.len() <= 25 && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')).then_some(l)
}

/// Login → Nutzer-ID (über Helix)
async fn user_id(state: &State<'_, AppState>, login: &str) -> Result<String, String> {
    let login = clean_login(login).ok_or("Ungültiger Benutzername")?;
    let v = helix(state, Method::GET, "users", &[("login", login.clone())], None).await?;
    v["data"][0]["id"]
        .as_str()
        .map(String::from)
        .ok_or_else(|| format!("Benutzer „{login}“ nicht gefunden"))
}

fn arg<'a>(args: &'a [String], i: usize, what: &str) -> Result<&'a str, String> {
    args.get(i).map(String::as_str).filter(|s| !s.is_empty()).ok_or_else(|| format!("Fehlt: {what}"))
}

/// Rest ab Position `i` als Text (Grund, Ankündigung …)
fn rest(args: &[String], i: usize) -> String {
    args.get(i..).map(|r| r.join(" ")).unwrap_or_default().trim().to_string()
}

fn number(s: &str, what: &str) -> Result<u64, String> {
    s.parse().map_err(|_| format!("{what} muss eine Zahl sein"))
}

/// Twitch-Zeitangaben wie 600, 10m, 2h, 1d → Sekunden
fn duration(s: &str) -> Result<u64, String> {
    let (num, mult) = match s.chars().last() {
        Some('s') => (&s[..s.len() - 1], 1),
        Some('m') => (&s[..s.len() - 1], 60),
        Some('h') => (&s[..s.len() - 1], 3600),
        Some('d') => (&s[..s.len() - 1], 86400),
        Some('w') => (&s[..s.len() - 1], 604800),
        _ => (s, 1),
    };
    let secs = number(num, "Dauer")? * mult;
    if (1..=1_209_600).contains(&secs) {
        Ok(secs)
    } else {
        Err("Dauer muss zwischen 1 Sekunde und 2 Wochen liegen".into())
    }
}

#[derive(serde::Serialize)]
pub struct Clip {
    id: String,
    edit_url: String,
}

/// Clip der letzten Sekunden eines Live-Kanals erstellen (Recht „clips:edit“ der eigenen App).
/// Twitch veröffentlicht ihn sofort – Titel und Länge (5–60 s) darum gleich mitgeben.
async fn make_clip(state: &State<'_, AppState>, channel_id: &str, title: Option<String>, duration: Option<f64>) -> Result<Clip, String> {
    let mut q = vec![("broadcaster_id", channel_id.to_string())];
    if let Some(t) = title.map(|t| t.trim().chars().take(100).collect::<String>()).filter(|t| !t.is_empty()) {
        q.push(("title", t));
    }
    if let Some(d) = duration.filter(|d| d.is_finite()) {
        q.push(("duration", format!("{:.1}", d.clamp(5.0, 60.0))));
    }
    let v = helix(state, Method::POST, "clips", &q, None).await?;
    let d = &v["data"][0];
    match (d["id"].as_str(), d["edit_url"].as_str()) {
        (Some(id), Some(url)) => Ok(Clip { id: id.into(), edit_url: url.into() }),
        _ => Err("Twitch hat keinen Clip erstellt (ist der Kanal live und sind Clips erlaubt?)".into()),
    }
}

/// Clip erstellen (Knopf im Player, Tastenkürzel)
#[tauri::command]
pub async fn create_clip(
    state: State<'_, AppState>,
    channel_id: String,
    title: Option<String>,
    duration: Option<f64>,
) -> Result<Clip, String> {
    app_user_id(&state)
        .await
        .ok_or("Clips brauchen die eigene Twitch-App (Einstellungen → Konto → Erweitert).")?;
    if !is_id(&channel_id) {
        return Err("Kanal unbekannt".into());
    }
    make_clip(&state, &channel_id, title, duration).await
}

/// Chat-Einstellungen (Slow-Mode, Follower-Modus …) ändern
async fn set_chat(state: &State<'_, AppState>, q: Vec<(&str, String)>, body: Value) -> Result<Value, String> {
    helix(state, Method::PATCH, "chat/settings", &q, Some(body)).await
}

/// Führt einen Chat-Befehl aus. `channel_id`: Kanal, in dem getippt wurde.
/// `args`: Wörter nach dem Befehl. Rückgabe: Bestätigungstext für den Chat.
#[tauri::command]
pub async fn chat_command(
    state: State<'_, AppState>,
    channel_id: String,
    command: String,
    args: Vec<String>,
) -> Result<String, String> {
    let me = app_user_id(&state)
        .await
        .ok_or("Chat-Befehle brauchen die eigene Twitch-App (Einstellungen → Konto → Erweitert).")?;
    if !is_id(&channel_id) {
        return Err("Kanal unbekannt".into());
    }
    let ch = channel_id;
    let bm = || vec![("broadcaster_id", ch.clone()), ("moderator_id", me.clone())];

    match command.as_str() {
        "w" | "whisper" => {
            let to = user_id(&state, arg(&args, 0, "Empfänger")?).await?;
            let msg = rest(&args, 1);
            if msg.is_empty() {
                return Err("Fehlt: Nachricht".into());
            }
            crate::app_login::send_whisper(state.clone(), to, msg).await?;
            Ok(format!("Geflüstert an {}", args[0].trim_start_matches('@')))
        }
        "color" => {
            let c = arg(&args, 0, "Farbe")?.to_string();
            let ok = c.starts_with('#') && c.len() == 7 && c[1..].chars().all(|x| x.is_ascii_hexdigit())
                || c.chars().all(|x| x.is_ascii_alphabetic() || x == '_');
            if !ok {
                return Err("Farbe als Name (z. B. blue, hot_pink) oder #RRGGBB".into());
            }
            helix(&state, Method::PUT, "chat/color", &[("user_id", me.clone()), ("color", c.to_lowercase())], None).await?;
            Ok(format!("Namensfarbe geändert: {c}"))
        }
        "block" | "unblock" => {
            let who = arg(&args, 0, "Benutzername")?;
            let id = user_id(&state, who).await?;
            let m = if command == "block" { Method::PUT } else { Method::DELETE };
            helix(&state, m, "users/blocks", &[("target_user_id", id)], None).await?;
            Ok(format!("{who} {}", if command == "block" { "blockiert" } else { "nicht mehr blockiert" }))
        }
        "ban" | "timeout" => {
            let who = arg(&args, 0, "Benutzername")?;
            let id = user_id(&state, who).await?;
            let (secs, reason) = if command == "timeout" {
                match args.get(1) {
                    Some(d) if d.chars().next().is_some_and(|c| c.is_ascii_digit()) => (Some(duration(d)?), rest(&args, 2)),
                    _ => (Some(600), rest(&args, 1)),
                }
            } else {
                (None, rest(&args, 1))
            };
            let mut data = json!({ "user_id": id, "reason": reason });
            if let Some(s) = secs {
                data["duration"] = json!(s);
            }
            helix(&state, Method::POST, "moderation/bans", &bm(), Some(json!({ "data": data }))).await?;
            Ok(match secs {
                Some(s) => format!("{who} für {s} s stummgeschaltet"),
                None => format!("{who} gebannt"),
            })
        }
        "unban" | "untimeout" => {
            let who = arg(&args, 0, "Benutzername")?;
            let mut q = bm();
            q.push(("user_id", user_id(&state, who).await?));
            helix(&state, Method::DELETE, "moderation/bans", &q, None).await?;
            Ok(format!("{who} {}", if command == "unban" { "entbannt" } else { "darf wieder schreiben" }))
        }
        "warn" => {
            let who = arg(&args, 0, "Benutzername")?;
            let reason = rest(&args, 1);
            if reason.is_empty() {
                return Err("Fehlt: Grund".into());
            }
            let id = user_id(&state, who).await?;
            let body = json!({ "data": { "user_id": id, "reason": reason } });
            helix(&state, Method::POST, "moderation/warnings", &bm(), Some(body)).await?;
            Ok(format!("{who} verwarnt"))
        }
        "clear" => {
            helix(&state, Method::DELETE, "moderation/chat", &bm(), None).await?;
            Ok("Chat geleert".into())
        }
        "slow" => {
            let s = args.first().map(|a| number(a, "Sekunden")).transpose()?.unwrap_or(30).clamp(3, 120);
            set_chat(&state, bm(), json!({ "slow_mode": true, "slow_mode_wait_time": s })).await?;
            Ok(format!("Slow-Mode an ({s} s)"))
        }
        "slowoff" => set_chat(&state, bm(), json!({ "slow_mode": false })).await.map(|_| "Slow-Mode aus".into()),
        "followers" => {
            let m = match args.first() {
                Some(d) => duration(d).map(|s| s / 60).or_else(|_| number(d, "Minuten"))?,
                None => 0,
            }
            .min(129_600);
            set_chat(&state, bm(), json!({ "follower_mode": true, "follower_mode_duration": m })).await?;
            Ok(format!("Nur Follower ({m} min)"))
        }
        "followersoff" => set_chat(&state, bm(), json!({ "follower_mode": false })).await.map(|_| "Follower-Modus aus".into()),
        "subscribers" => set_chat(&state, bm(), json!({ "subscriber_mode": true })).await.map(|_| "Nur Abonnenten".into()),
        "subscribersoff" => set_chat(&state, bm(), json!({ "subscriber_mode": false })).await.map(|_| "Abonnenten-Modus aus".into()),
        "emoteonly" => set_chat(&state, bm(), json!({ "emote_mode": true })).await.map(|_| "Nur Emotes".into()),
        "emoteonlyoff" => set_chat(&state, bm(), json!({ "emote_mode": false })).await.map(|_| "Nur-Emotes aus".into()),
        "uniquechat" => set_chat(&state, bm(), json!({ "unique_chat_mode": true })).await.map(|_| "Unique-Chat an".into()),
        "uniquechatoff" => set_chat(&state, bm(), json!({ "unique_chat_mode": false })).await.map(|_| "Unique-Chat aus".into()),
        "announce" | "announceblue" | "announcegreen" | "announceorange" | "announcepurple" => {
            let msg = rest(&args, 0);
            if msg.is_empty() {
                return Err("Fehlt: Nachricht".into());
            }
            let color = command.strip_prefix("announce").filter(|c| !c.is_empty()).unwrap_or("primary");
            helix(&state, Method::POST, "chat/announcements", &bm(), Some(json!({ "message": msg, "color": color }))).await?;
            Ok("Ankündigung gesendet".into())
        }
        "shoutout" | "so" => {
            let who = arg(&args, 0, "Kanal")?;
            let to = user_id(&state, who).await?;
            let q = [("from_broadcaster_id", ch.clone()), ("to_broadcaster_id", to), ("moderator_id", me.clone())];
            helix(&state, Method::POST, "chat/shoutouts", &q, None).await?;
            Ok(format!("Shoutout an {who}"))
        }
        "raid" => {
            let who = arg(&args, 0, "Kanal")?;
            let to = user_id(&state, who).await?;
            let q = [("from_broadcaster_id", ch.clone()), ("to_broadcaster_id", to)];
            helix(&state, Method::POST, "raids", &q, None).await?;
            Ok(format!("Raid zu {who} gestartet"))
        }
        "unraid" => {
            helix(&state, Method::DELETE, "raids", &[("broadcaster_id", ch.clone())], None).await?;
            Ok("Raid abgebrochen".into())
        }
        "vip" | "unvip" | "mod" | "unmod" => {
            let who = arg(&args, 0, "Benutzername")?;
            let id = user_id(&state, who).await?;
            let path = if command.ends_with("vip") { "channels/vips" } else { "moderation/moderators" };
            let m = if command.starts_with("un") { Method::DELETE } else { Method::POST };
            helix(&state, m, path, &[("broadcaster_id", ch.clone()), ("user_id", id)], None).await?;
            Ok(format!("{who}: {command} erledigt"))
        }
        "shield" | "shieldoff" => {
            let on = command == "shield";
            helix(&state, Method::PUT, "moderation/shield_mode", &bm(), Some(json!({ "is_active": on }))).await?;
            Ok(if on { "Schutzmodus an" } else { "Schutzmodus aus" }.into())
        }
        "marker" => {
            let desc: String = rest(&args, 0).chars().take(140).collect();
            helix(&state, Method::POST, "streams/markers", &[], Some(json!({ "user_id": ch, "description": desc }))).await?;
            Ok("Stream-Marker gesetzt".into())
        }
        "clip" => {
            // /clip [Titel]
            let c = make_clip(&state, &ch, Some(rest(&args, 0)), None).await?;
            Ok(format!("Clip erstellt: https://clips.twitch.tv/{}", c.id))
        }
        _ => Err(format!("Unbekannter Befehl /{command} – /help zeigt alle")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durations() {
        assert_eq!(duration("600").unwrap(), 600);
        assert_eq!(duration("10m").unwrap(), 600);
        assert_eq!(duration("2h").unwrap(), 7200);
        assert_eq!(duration("1d").unwrap(), 86400);
        assert!(duration("0").is_err());
        assert!(duration("3w").is_err());
        assert!(duration("abc").is_err());
    }

    #[test]
    fn logins() {
        assert_eq!(clean_login("@Muffin_Cody").as_deref(), Some("muffin_cody"));
        assert!(clean_login("evil/../x").is_none());
        assert!(clean_login("").is_none());
    }
}
