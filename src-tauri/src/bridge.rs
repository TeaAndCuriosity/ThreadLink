use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeQueuePayload {
    pub url: Option<String>,
    pub urls: Option<Vec<String>>,
    pub file_name: Option<String>,
    pub title: Option<String>,
    pub quality: Option<String>,
    pub size_bytes: Option<u64>,
    pub is_media: Option<bool>,
    pub referrer: Option<String>,
    pub source: Option<String>,
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeBrowserSettings {
    pub chrome_enabled: bool,
    pub firefox_enabled: bool,
}

impl Default for BridgeBrowserSettings {
    fn default() -> Self {
        Self {
            chrome_enabled: true,
            firefox_enabled: true,
        }
    }
}

pub struct BridgeBrowserState {
    pub chrome_enabled: Arc<AtomicBool>,
    pub firefox_enabled: Arc<AtomicBool>,
}

impl BridgeBrowserState {
    pub fn load(app: &AppHandle) -> Self {
        let saved = prefs_file_path(app)
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|s| serde_json::from_str::<BridgeBrowserSettings>(&s).ok())
            .unwrap_or_default();
        Self {
            chrome_enabled: Arc::new(AtomicBool::new(saved.chrome_enabled)),
            firefox_enabled: Arc::new(AtomicBool::new(saved.firefox_enabled)),
        }
    }

    pub fn snapshot(&self) -> BridgeBrowserSettings {
        BridgeBrowserSettings {
            chrome_enabled: self.chrome_enabled.load(Ordering::Relaxed),
            firefox_enabled: self.firefox_enabled.load(Ordering::Relaxed),
        }
    }
}

fn prefs_file_path(app: &AppHandle) -> Option<PathBuf> {
    Some(crate::paths::app_data_dir(app).join("bridge-browsers.json"))
}

#[tauri::command]
pub fn get_bridge_browsers(state: State<'_, BridgeBrowserState>) -> BridgeBrowserSettings {
    state.snapshot()
}

#[tauri::command]
pub fn set_bridge_browsers(
    app: AppHandle,
    state: State<'_, BridgeBrowserState>,
    chrome_enabled: bool,
    firefox_enabled: bool,
) -> Result<BridgeBrowserSettings, String> {
    state.chrome_enabled.store(chrome_enabled, Ordering::Relaxed);
    state
        .firefox_enabled
        .store(firefox_enabled, Ordering::Relaxed);
    let next = BridgeBrowserSettings {
        chrome_enabled,
        firefox_enabled,
    };
    if let Some(path) = prefs_file_path(&app) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let json = serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?;
        std::fs::write(path, json).map_err(|e| e.to_string())?;
    }
    Ok(next)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionPaths {
    pub chrome_dir: String,
    pub firefox_dir: String,
}

#[tauri::command]
pub fn get_extension_paths(app: AppHandle) -> ExtensionPaths {
    let find_dir = |name: &str| -> String {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(res_dir) = app.path().resource_dir() {
            candidates.push(res_dir.join("Extension").join(name));
            candidates.push(res_dir.join("resources").join("Extension").join(name));
            candidates.push(res_dir.join(name));
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(exe_dir) = exe.parent() {
                candidates.push(exe_dir.join("Extension").join(name));
                candidates.push(exe_dir.join(name));
                if let Some(p1) = exe_dir.parent().and_then(|p| p.parent()).and_then(|p| p.parent()) {
                    candidates.push(p1.join("Extension").join(name));
                }
            }
        }
        if let Ok(cwd) = std::env::current_dir() {
            candidates.push(cwd.join("Extension").join(name));
            if let Some(parent) = cwd.parent() {
                candidates.push(parent.join("Extension").join(name));
            }
        }
        for c in &candidates {
            if c.exists() {
                return c.to_string_lossy().to_string();
            }
        }
        candidates
            .into_iter()
            .next()
            .unwrap_or_else(|| PathBuf::from("Extension").join(name))
            .to_string_lossy()
            .to_string()
    };

    ExtensionPaths {
        chrome_dir: find_dir("chrome-extension"),
        firefox_dir: find_dir("firefox-extension"),
    }
}

pub fn spawn_bridge_server(app: AppHandle, port: u16) {
    tauri::async_runtime::spawn(async move {
        let addr = format!("127.0.0.1:{port}");
        let Ok(listener) = TcpListener::bind(&addr).await else {
            return;
        };

        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            let app_clone = app.clone();
            tokio::spawn(async move {
                handle_connection(stream, app_clone).await;
            });
        }
    });
}

async fn handle_connection(mut stream: TcpStream, app: AppHandle) {
    let mut buf = vec![0u8; 65536];
    let Ok(n) = stream.read(&mut buf).await else {
        return;
    };
    if n == 0 {
        return;
    }

    let raw = String::from_utf8_lossy(&buf[..n]);
    let mut lines = raw.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/");

    if method.eq_ignore_ascii_case("OPTIONS") {
        let _ = write_http_response(&mut stream, "204 No Content", "").await;
        return;
    }

    let (chrome_enabled, firefox_enabled) = app
        .try_state::<BridgeBrowserState>()
        .map(|s| {
            let snap = s.snapshot();
            (snap.chrome_enabled, snap.firefox_enabled)
        })
        .unwrap_or((true, true));

    if method.eq_ignore_ascii_case("GET") && path == "/api/health" {
        let body = format!(
            r#"{{"app":"Thread Link","version":"0.1.0","status":"ok","chromeEnabled":{},"firefoxEnabled":{}}}"#,
            chrome_enabled, firefox_enabled
        );
        let _ = write_http_response(&mut stream, "200 OK", &body).await;
        return;
    }

    if method.eq_ignore_ascii_case("POST") && path == "/api/media-formats" {
        let body_start = raw
            .find("\r\n\r\n")
            .map(|i| i + 4)
            .or_else(|| raw.find("\n\n").map(|i| i + 2));
        let body_str = body_start.map(|i| raw[i..].trim()).unwrap_or("");
        #[derive(Deserialize)]
        struct ProbeReq {
            url: String,
        }
        if let Ok(req) = serde_json::from_str::<ProbeReq>(body_str) {
            match crate::media_engine::probe_media_formats_for_bridge(&app, &req.url).await {
                Ok(probed) => {
                    let json = serde_json::to_string(&probed).unwrap_or_else(|_| "{}".to_string());
                    let _ = write_http_response(&mut stream, "200 OK", &json).await;
                }
                Err(err) => {
                    let body = format!(r#"{{"error":"{}"}}"#, err.replace('"', "'"));
                    let _ = write_http_response(&mut stream, "200 OK", &body).await;
                }
            }
        } else {
            let _ = write_http_response(&mut stream, "400 Bad Request", r#"{"error":"Invalid body"}"#).await;
        }
        return;
    }

    if method.eq_ignore_ascii_case("POST") && path == "/api/queue" {
        let body_start = raw
            .find("\r\n\r\n")
            .map(|i| i + 4)
            .or_else(|| raw.find("\n\n").map(|i| i + 2));
        let body_str = body_start.map(|i| raw[i..].trim()).unwrap_or("");

        match serde_json::from_str::<BridgeQueuePayload>(body_str) {
            Ok(payload) => {
                let src = payload.source.as_deref().unwrap_or("");
                let allowed = match src {
                    "firefox-extension" => firefox_enabled,
                    "chrome-extension" => chrome_enabled,
                    _ => true,
                };
                if !allowed {
                    let _ = write_http_response(
                        &mut stream,
                        "200 OK",
                        r#"{"queued":false,"disabled":true}"#,
                    )
                    .await;
                    return;
                }
                let _ = app.emit("bridge://queue", payload);
                let _ = write_http_response(
                    &mut stream,
                    "200 OK",
                    r#"{"queued":true,"app":"Thread Link"}"#,
                )
                .await;
            }
            Err(err) => {
                let msg = format!(
                    r#"{{"queued":false,"error":"{}"}}"#,
                    err.to_string().replace('"', "'")
                );
                let _ = write_http_response(&mut stream, "400 Bad Request", &msg).await;
            }
        }
        return;
    }

    let _ = write_http_response(&mut stream, "404 Not Found", r#"{"error":"Not found"}"#).await;
}

async fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    body: &str,
) -> std::io::Result<()> {
    let resp = format!(
        "HTTP/1.1 {status}\r\n\
         Content-Type: application/json\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n\
         {body}",
        body.len()
    );
    stream.write_all(resp.as_bytes()).await?;
    stream.flush().await
}
