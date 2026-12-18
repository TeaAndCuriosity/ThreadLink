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
            candidates.push(res_dir.join("extension").join(name));
            candidates.push(res_dir.join("resources").join("extension").join(name));
            candidates.push(res_dir.join("Extension").join(name));
            candidates.push(res_dir.join("resources").join("Extension").join(name));
            candidates.push(res_dir.join(name));
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(exe_dir) = exe.parent() {
                candidates.push(exe_dir.join("extension").join(name));
                candidates.push(exe_dir.join("Extension").join(name));
                candidates.push(exe_dir.join(name));
                if let Some(p1) = exe_dir.parent().and_then(|p| p.parent()).and_then(|p| p.parent()) {
                    candidates.push(p1.join("extension").join(name));
                    candidates.push(p1.join("Extension").join(name));
                }
            }
        }
        if let Ok(cwd) = std::env::current_dir() {
            candidates.push(cwd.join("extension").join(name));
            candidates.push(cwd.join("Extension").join(name));
            if let Some(parent) = cwd.parent() {
                candidates.push(parent.join("extension").join(name));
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
            .unwrap_or_else(|| PathBuf::from("extension").join(name))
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
        let listener = match TcpListener::bind(&addr).await {
            Ok(l) => {
                crate::logger::ok("bridge", None, format!("Listening on http://{addr}"));
                l
            }
            Err(err) => {
                crate::logger::error(
                    "bridge",
                    None,
                    format!("Failed to bind local bridge on {addr}: {err}"),
                );
                return;
            }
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

fn find_header_end(buf: &[u8]) -> Option<(usize, usize)> {
    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
        return Some((pos, pos + 4));
    }
    if let Some(pos) = buf.windows(2).position(|w| w == b"\n\n") {
        return Some((pos, pos + 2));
    }
    None
}

fn parse_content_length(header_bytes: &[u8]) -> usize {
    let header_str = String::from_utf8_lossy(header_bytes);
    for line in header_str.lines() {
        if let Some((name, val)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                if let Ok(len) = val.trim().parse::<usize>() {
                    return len.min(2 * 1024 * 1024);
                }
            }
        }
    }
    0
}

async fn read_full_http_request(stream: &mut TcpStream) -> Option<(Vec<u8>, usize)> {
    let mut data: Vec<u8> = Vec::with_capacity(4096);
    let mut chunk = [0u8; 8192];
    let mut header_split: Option<(usize, usize)> = None;
    let mut expected_total: Option<usize> = None;

    let read_fut = async {
        loop {
            let n = stream.read(&mut chunk).await.ok()?;
            if n == 0 {
                break;
            }
            data.extend_from_slice(&chunk[..n]);
            if data.len() > 2 * 1024 * 1024 {
                break;
            }
            if header_split.is_none() {
                if let Some((hdr_end, body_start)) = find_header_end(&data) {
                    header_split = Some((hdr_end, body_start));
                    let cl = parse_content_length(&data[..hdr_end]);
                    expected_total = Some(body_start + cl);
                }
            }
            if let Some(total) = expected_total {
                if data.len() >= total {
                    break;
                }
            }
        }
        Some(())
    };

    let _ = tokio::time::timeout(std::time::Duration::from_millis(2500), read_fut).await;
    let body_start = header_split.map(|(_, bs)| bs)?;
    Some((data, body_start))
}

async fn handle_connection(mut stream: TcpStream, app: AppHandle) {
    let Some((raw_bytes, body_start)) = read_full_http_request(&mut stream).await else {
        return;
    };

    let header_raw = String::from_utf8_lossy(&raw_bytes[..body_start]);
    let mut lines = header_raw.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/");
    let body_slice = &raw_bytes[body_start..];
    let body_owned = String::from_utf8_lossy(body_slice);
    let body_str = body_owned.trim();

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
        #[derive(Deserialize)]
        struct ProbeReq {
            url: String,
        }
        if let Ok(req) = serde_json::from_str::<ProbeReq>(body_str) {
            let started = std::time::Instant::now();
            crate::logger::info(
                "bridge",
                None,
                format!("POST /api/media-formats url={}", crate::logger::short_url(&req.url)),
            );
            match crate::media_engine::probe_media_formats_for_bridge(&app, &req.url).await {
                Ok(probed) => {
                    crate::logger::ok(
                        "bridge",
                        None,
                        format!(
                            "POST /api/media-formats -> {} formats (title=\"{}\") [+{}]",
                            probed.formats.len(),
                            probed.title,
                            crate::logger::fmt_elapsed(started.elapsed())
                        ),
                    );
                    let json = serde_json::to_string(&probed).unwrap_or_else(|_| "{}".to_string());
                    let _ = write_http_response(&mut stream, "200 OK", &json).await;
                }
                Err(err) => {
                    crate::logger::warn(
                        "bridge",
                        None,
                        format!(
                            "POST /api/media-formats failed: {err} [+{}]",
                            crate::logger::fmt_elapsed(started.elapsed())
                        ),
                    );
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
        match serde_json::from_str::<BridgeQueuePayload>(body_str) {
            Ok(payload) => {
                let src = payload.source.as_deref().unwrap_or("");
                let allowed = match src {
                    "firefox-extension" => firefox_enabled,
                    "chrome-extension" => chrome_enabled,
                    _ => true,
                };
                if !allowed {
                    crate::logger::warn(
                        "bridge",
                        None,
                        format!("POST /api/queue ignored because source='{src}' is disabled"),
                    );
                    let _ = write_http_response(
                        &mut stream,
                        "200 OK",
                        r#"{"queued":false,"disabled":true}"#,
                    )
                    .await;
                    return;
                }
                let q_url = payload.url.as_deref().unwrap_or("");
                crate::logger::info(
                    "bridge",
                    None,
                    format!(
                        "POST /api/queue from={} mode={} quality={} file=\"{}\" url={}",
                        if src.is_empty() { "external" } else { src },
                        payload.mode.as_deref().unwrap_or("default"),
                        payload.quality.as_deref().unwrap_or("-"),
                        payload
                            .file_name
                            .as_deref()
                            .or(payload.title.as_deref())
                            .unwrap_or("-"),
                        crate::logger::short_url(q_url)
                    ),
                );
                let _ = app.emit("bridge://queue", payload);
                let _ = write_http_response(
                    &mut stream,
                    "200 OK",
                    r#"{"queued":true,"app":"Thread Link"}"#,
                )
                .await;
            }
            Err(err) => {
                crate::logger::warn("bridge", None, format!("POST /api/queue bad JSON: {err}"));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reads_fragmented_http_headers_and_long_body() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let long_url = format!(
            "https://release-assets.githubusercontent.com/github-production-release-asset/1499599065/uuid?sp=r&rscd=attachment%3B+filename%3DThreadLink.exe&jwt={}",
            "x".repeat(700)
        );
        let body = serde_json::json!({
            "url": long_url,
            "fileName": "ThreadLink-0.1.0-beta.1-offline-setup-x64.exe",
            "mode": "confirm_download",
            "isMedia": false,
            "source": "chrome-extension"
        })
        .to_string();
        let headers = format!(
            "POST /api/queue HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
            body.len()
        );

        let writer = tokio::spawn(async move {
            let mut client = TcpStream::connect(addr).await.unwrap();
            client.write_all(headers.as_bytes()).await.unwrap();
            client.flush().await.unwrap();
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
            client.write_all(body.as_bytes()).await.unwrap();
            client.flush().await.unwrap();
        });

        let (mut server_stream, _) = listener.accept().await.unwrap();
        let (raw_bytes, body_start) = read_full_http_request(&mut server_stream).await.unwrap();
        writer.await.unwrap();

        let parsed: BridgeQueuePayload =
            serde_json::from_slice(&raw_bytes[body_start..]).unwrap();
        assert_eq!(parsed.url.as_deref(), Some(long_url.as_str()));
        assert_eq!(parsed.mode.as_deref(), Some("confirm_download"));
        assert_eq!(parsed.source.as_deref(), Some("chrome-extension"));
    }
}
