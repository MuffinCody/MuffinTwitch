//! Lokaler Streaming-Server für Video-Segmente (nur Desktop).
//!
//! Der `twproxy://`-Weg (proxy.rs) kann eine Antwort nur als Ganzes ans WebView geben.
//! Für niedrige Latenz lädt der Player Twitchs angekündigte Segmente schon, während sie
//! noch entstehen – dafür müssen die Bytes sofort weitergereicht werden, sobald sie von
//! Twitch ankommen. Das macht dieser kleine HTTP-Server auf 127.0.0.1.
//!
//! Absicherung: nur Loopback, zufälliger Port, jede Adresse enthält ein geheimes
//! Zufallstoken (Webseiten und andere Programme kennen es nicht), nur GET und nur zu
//! den Twitch-Hosts, die auch der `twproxy://`-Weg erlaubt.

use percent_encoding::percent_decode_str;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

/// Basisadresse inkl. Token, z. B. `http://127.0.0.1:41234/<token>/`
static BASE: OnceLock<String> = OnceLock::new();

/// Startet den Server einmalig im Hintergrund.
pub fn start(client: reqwest::Client) {
    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::bind("127.0.0.1:0").await {
            Ok(l) => l,
            Err(e) => return eprintln!("Streaming-Server nicht gestartet: {e}"),
        };
        let Ok(addr) = listener.local_addr() else { return };
        let mut raw = [0u8; 16];
        if getrandom::fill(&mut raw).is_err() {
            return;
        }
        let token: String = raw.iter().map(|b| format!("{b:02x}")).collect();
        let _ = BASE.set(format!("http://127.0.0.1:{}/{token}/", addr.port()));
        let prefix = format!("/{token}/");
        loop {
            let Ok((sock, _)) = listener.accept().await else { continue };
            let client = client.clone();
            let prefix = prefix.clone();
            tauri::async_runtime::spawn(async move {
                let _ = serve(sock, client, &prefix).await;
            });
        }
    });
}

/// Basisadresse für den Player, `None` solange der Server (noch) nicht läuft.
#[tauri::command]
pub fn stream_base() -> Option<String> {
    BASE.get().cloned()
}

const CORS: &str = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET\r\nAccess-Control-Allow-Headers: *\r\n";

async fn reply(sock: &mut TcpStream, status: &str) -> std::io::Result<()> {
    let head = format!("HTTP/1.1 {status}\r\n{CORS}Content-Length: 0\r\nConnection: close\r\n\r\n");
    sock.write_all(head.as_bytes()).await
}

async fn serve(mut sock: TcpStream, client: reqwest::Client, prefix: &str) -> std::io::Result<()> {
    sock.set_nodelay(true)?;
    // Anfragekopf lesen (höchstens 8 KiB, höchstens 5 s)
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    let read_head = async {
        loop {
            let n = sock.read(&mut chunk).await?;
            if n == 0 {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            buf.extend_from_slice(&chunk[..n]);
            if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                return Ok::<(), std::io::Error>(());
            }
            if buf.len() > 8192 {
                return Err(std::io::ErrorKind::InvalidData.into());
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(5), read_head).await??;

    let head = String::from_utf8_lossy(&buf);
    let mut parts = head.lines().next().unwrap_or("").split(' ');
    let (method, path) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    if method == "OPTIONS" {
        return reply(&mut sock, "204 No Content").await;
    }
    let Some(encoded) = path.strip_prefix(prefix).filter(|_| method == "GET") else {
        return reply(&mut sock, "404 Not Found").await;
    };
    let decoded = percent_decode_str(encoded).decode_utf8_lossy().to_string();
    let target = match url::Url::parse(&decoded) {
        Ok(u) if u.scheme() == "https" && u.host_str().is_some_and(crate::proxy::host_allowed) => u,
        _ => return reply(&mut sock, "403 Forbidden").await,
    };

    let mut res = match client.get(target).send().await {
        Ok(r) => r,
        Err(_) => return reply(&mut sock, "502 Bad Gateway").await,
    };
    let status = res.status();
    let content_type = res
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    // Ohne Content-Length: Ende = Verbindungsende. So kann jedes Stück sofort raus.
    let head = format!(
        "HTTP/1.1 {} {}\r\n{CORS}Content-Type: {content_type}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        status.as_u16(),
        status.canonical_reason().unwrap_or("")
    );
    sock.write_all(head.as_bytes()).await?;
    // Stücke weiterreichen, sobald sie von Twitch ankommen. Bricht der Player ab,
    // schlägt das Schreiben fehl und die Twitch-Anfrage wird mit `res` verworfen.
    while let Ok(Some(bytes)) = res.chunk().await {
        sock.write_all(&bytes).await?;
    }
    sock.shutdown().await
}
