//! Zuschauerliste im Chat.
//!
//! Die vollständige Liste („Chatters“) gibt Twitch nur über die eigene Webseite
//! (Integritäts-Nachweis) oder über die offizielle API an Moderatoren heraus.
//! Deshalb:
//! * Mod- und VIP-Listen des Kanals (zum Einordnen der Leute im Chat)
//! * vollständige Liste nur, wenn die eigene Twitch-App verbunden ist und man
//!   in dem Kanal Moderator (oder der Streamer) ist.

use crate::app_login::{app_user_id, helix};
use crate::points::gql_send;
use crate::AppState;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::State;

const ROLES_QUERY: &str = "query NativRoles($login: String!, $after: Cursor) { user(login: $login) { id mods(first: 100, after: $after) { edges { cursor node { login } } pageInfo { hasNextPage } } } }";
const VIPS_QUERY: &str = "query NativVips($login: String!, $after: Cursor) { user(login: $login) { id vips(first: 100, after: $after) { edges { cursor node { login } } pageInfo { hasNextPage } } } }";

#[derive(Serialize)]
pub struct Chatter {
    login: String,
    name: String,
    id: String,
}

#[derive(Serialize)]
pub struct ChannelRoles {
    mods: Vec<String>,
    vips: Vec<String>,
    /// Vollständige Zuschauerliste (nur als Moderator mit eigener App), sonst None
    chatters: Option<Vec<Chatter>>,
    total: Option<i64>,
}

fn valid_login(l: &str) -> bool {
    !l.is_empty() && l.len() <= 25 && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Liest eine Liste (mods/vips) seitenweise; liefert auch die Kanal-ID.
async fn role_list(state: &State<'_, AppState>, query: &str, field: &str, login: &str) -> (Vec<String>, Option<String>) {
    let token = state.auth.lock().await.web_token.clone();
    let mut out = Vec::new();
    let mut id = None;
    let mut after = Value::Null;
    for _ in 0..10 {
        let Ok(res) = gql_send(state, json!({ "query": query, "variables": { "login": login, "after": after } }), token.clone()).await else {
            break;
        };
        let user = &res["data"]["user"];
        if id.is_none() {
            id = user["id"].as_str().map(String::from);
        }
        let conn = &user[field];
        let edges = conn["edges"].as_array().cloned().unwrap_or_default();
        for e in &edges {
            if let Some(l) = e["node"]["login"].as_str() {
                out.push(l.to_string());
            }
        }
        if !conn["pageInfo"]["hasNextPage"].as_bool().unwrap_or(false) {
            break;
        }
        match edges.last().map(|e| e["cursor"].clone()) {
            Some(c) if c.is_string() => after = c,
            _ => break,
        }
    }
    (out, id)
}

#[tauri::command]
pub async fn channel_roles(state: State<'_, AppState>, channel: String) -> Result<ChannelRoles, String> {
    if !valid_login(&channel) {
        return Err("Ungültiger Kanal".into());
    }
    let (mods, id) = role_list(&state, ROLES_QUERY, "mods", &channel).await;
    let (vips, id2) = role_list(&state, VIPS_QUERY, "vips", &channel).await;
    let broadcaster_id = id.or(id2);

    // Vollständige Liste über die offizielle API – klappt nur als Mod/Streamer mit eigener App
    let mut chatters = None;
    let mut total = None;
    if let (Some(me), Some(bid)) = (app_user_id(&state).await, broadcaster_id) {
        let mut list = Vec::new();
        let mut after: Option<String> = None;
        let mut ok = true;
        for _ in 0..20 {
            let mut q = vec![("broadcaster_id", bid.clone()), ("moderator_id", me.clone()), ("first", "1000".to_string())];
            if let Some(a) = &after {
                q.push(("after", a.clone()));
            }
            match helix(&state, reqwest::Method::GET, "chat/chatters", &q, None).await {
                Ok(r) => {
                    total = r["total"].as_i64().or(total);
                    for c in r["data"].as_array().into_iter().flatten() {
                        list.push(Chatter {
                            login: c["user_login"].as_str().unwrap_or_default().to_string(),
                            name: c["user_name"].as_str().unwrap_or_default().to_string(),
                            id: c["user_id"].as_str().unwrap_or_default().to_string(),
                        });
                    }
                    match r["pagination"]["cursor"].as_str() {
                        Some(c) if !c.is_empty() => after = Some(c.to_string()),
                        _ => break,
                    }
                }
                Err(_) => {
                    ok = false;
                    break;
                }
            }
        }
        if ok {
            chatters = Some(list);
        } else {
            total = None;
        }
    }
    Ok(ChannelRoles { mods, vips, chatters, total })
}
