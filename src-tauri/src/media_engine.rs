use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc,
};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::Mutex;

use crate::downloader::{strip_emojis_and_clean, DownloadProgressPayload};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub struct MediaEngineState {
    pub active_pids: Arc<Mutex<HashMap<String, u32>>>,
    pub cancel_flags: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl MediaEngineState {
    pub fn new() -> Self {
        Self {
            active_pids: Arc::new(Mutex::new(HashMap::new())),
            cancel_flags: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaToolsStatus {
    pub ytdlp_available: bool,
    pub ytdlp_path: String,
    pub ffmpeg_available: bool,
    pub ffmpeg_path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaEntry {
    pub id: String,
    pub index: usize,
    pub title: String,
    pub url: String,
    pub duration_secs: u64,
    pub thumbnail: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaIndexResult {
    pub kind: String,
    pub title: String,
    pub uploader: String,
    pub source_url: String,
    pub available_heights: Vec<u32>,
    pub entries: Vec<MediaEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartMediaDownloadRequest {
    pub task_id: String,
    pub url: String,
    pub title: String,
    pub quality: String,
    pub download_dir: String,
    pub organize_by_category: bool,
    pub threads: Option<u8>,
}

fn tools_dir(app: &AppHandle) -> PathBuf {
    crate::paths::app_data_dir(app).join("tools")
}

fn resolve_binary(app: &AppHandle, exe_name: &str) -> Option<String> {
    // 1. Bundled inside installed app resources/
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("resources").join(exe_name);
        if bundled.exists() {
            return Some(bundled.to_string_lossy().to_string());
        }
        let direct = res_dir.join(exe_name);
        if direct.exists() {
            return Some(direct.to_string_lossy().to_string());
        }
    }

    // 2. Local dev src-tauri/resources/
    let dev_res = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join(exe_name);
    if dev_res.exists() {
        return Some(dev_res.to_string_lossy().to_string());
    }

    // 3. User app_data_dir/tools/
    let local = tools_dir(app).join(exe_name);
    if local.exists() {
        return Some(local.to_string_lossy().to_string());
    }

    // Check PATH via `where` on Windows
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        if let Ok(out) = std::process::Command::new("where")
            .arg(exe_name)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if out.status.success() {
                let first = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !first.is_empty() {
                    return Some(first);
                }
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(out) = std::process::Command::new("which").arg(exe_name).output() {
            if out.status.success() {
                let first = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !first.is_empty() {
                    return Some(first);
                }
            }
        }
    }

    None
}

#[tauri::command]
pub fn check_media_tools(app: AppHandle) -> MediaToolsStatus {
    let ytdlp = resolve_binary(&app, "yt-dlp.exe").or_else(|| resolve_binary(&app, "yt-dlp"));
    let ffmpeg = resolve_binary(&app, "ffmpeg.exe").or_else(|| resolve_binary(&app, "ffmpeg"));
    MediaToolsStatus {
        ytdlp_available: ytdlp.is_some(),
        ytdlp_path: ytdlp.unwrap_or_default(),
        ffmpeg_available: ffmpeg.is_some(),
        ffmpeg_path: ffmpeg.unwrap_or_default(),
    }
}

#[tauri::command]
pub async fn install_ytdlp(app: AppHandle) -> Result<String, String> {
    let dir = tools_dir(&app);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("Failed to create tools dir: {e}"))?;

    let target = dir.join("yt-dlp.exe");
    let url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";

    let client = reqwest::Client::builder()
        .user_agent("ThreadLink/0.1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let mut resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed to download yt-dlp.exe: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub returned HTTP {}", resp.status()));
    }

    let mut file = tokio::fs::File::create(&target)
        .await
        .map_err(|e| format!("Could not create yt-dlp.exe: {e}"))?;

    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
    }
    file.flush().await.map_err(|e| e.to_string())?;

    Ok(target.to_string_lossy().to_string())
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn html_unescape(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

fn extract_meta_content(html: &str, keys: &[&str]) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    for key in keys {
        let needle_a = format!("property=\"{key}\"");
        let needle_b = format!("property='{key}'");
        let needle_c = format!("name=\"{key}\"");
        let needle_d = format!("name='{key}'");
        for pat in [&needle_a, &needle_b, &needle_c, &needle_d] {
            if let Some(pos) = lower.find(pat.as_str()) {
                let start = html[..pos].rfind('<').unwrap_or(pos);
                let end_rel = html[pos..].find('>').unwrap_or(0);
                let tag = &html[start..pos + end_rel];
                let tag_lower = &lower[start..pos + end_rel];
                if let Some(cpos) = tag_lower.find("content=") {
                    let after = &tag[cpos + 8..].trim_start();
                    let quote = after.chars().next();
                    if quote == Some('"') || quote == Some('\'') {
                        let q = quote.unwrap();
                        if let Some(close) = after[1..].find(q) {
                            let val = html_unescape(after[1..1 + close].trim());
                            if !val.is_empty() {
                                return Some(val);
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

fn extract_html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let s = lower.find("<title")?;
    let open_end = lower[s..].find('>')? + s + 1;
    let close = lower[open_end..].find("</title>")? + open_end;
    let raw = html_unescape(html[open_end..close].trim());
    if raw.is_empty() { None } else { Some(raw) }
}

/// Fast native Rust metadata lookup via oEmbed or OpenGraph (<0.6s, skips Python startup & IPv6 waits)
async fn try_fast_resolve_single(url: &str) -> Option<MediaIndexResult> {
    let lower_url = url.to_ascii_lowercase();
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36")
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .ok()?;

    // 1. Official oEmbed endpoints (~250ms)
    let encoded = percent_encode(url);
    let oembed_endpoint = if lower_url.contains("youtube.com/") || lower_url.contains("youtu.be/") {
        Some(format!("https://www.youtube.com/oembed?format=json&url={encoded}"))
    } else if lower_url.contains("vimeo.com/") {
        Some(format!("https://vimeo.com/api/oembed.json?url={encoded}"))
    } else if lower_url.contains("tiktok.com/") {
        Some(format!("https://www.tiktok.com/oembed?url={encoded}"))
    } else if lower_url.contains("dailymotion.com/") || lower_url.contains("dai.ly/") {
        Some(format!("https://www.dailymotion.com/services/oembed?format=json&url={encoded}"))
    } else if lower_url.contains("soundcloud.com/") {
        Some(format!("https://soundcloud.com/oembed?format=json&url={encoded}"))
    } else {
        None
    };

    if let Some(ep) = oembed_endpoint {
        if let Ok(resp) = client.get(&ep).send().await {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<Value>().await {
                    if let Some(raw_title) = val.get("title").and_then(|v| v.as_str()) {
                        let title = strip_emojis_and_clean(raw_title, 90);
                        let uploader = strip_emojis_and_clean(
                            val.get("author_name").and_then(|v| v.as_str()).unwrap_or(""),
                            60,
                        );
                        let thumbnail = val
                            .get("thumbnail_url")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let is_audio_only = lower_url.contains("soundcloud.com/");
                        return Some(MediaIndexResult {
                            kind: "video".to_string(),
                            title: title.clone(),
                            uploader,
                            source_url: url.to_string(),
                            available_heights: if is_audio_only {
                                vec![]
                            } else {
                                vec![2160, 1440, 1080, 720, 480, 360]
                            },
                            entries: vec![MediaEntry {
                                id: "video_1".to_string(),
                                index: 1,
                                title,
                                url: url.to_string(),
                                duration_secs: 0,
                                thumbnail,
                            }],
                        });
                    }
                }
            }
        }
    }

    // 2. Universal OpenGraph / HTML5 video tag quick scan for major websites
    let mut resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let mut html_bytes = Vec::with_capacity(65536);
    while let Ok(Some(chunk)) = resp.chunk().await {
        html_bytes.extend_from_slice(&chunk);
        if html_bytes.len() >= 131_072 {
            break;
        }
    }
    let html = String::from_utf8_lossy(&html_bytes);
    let lower_html = html.to_ascii_lowercase();

    let has_video_hint = lower_html.contains("og:video")
        || lower_html.contains("<video")
        || lower_html.contains(".m3u8")
        || lower_html.contains(".mp4")
        || [
            "twitter.com",
            "x.com",
            "instagram.com",
            "facebook.com",
            "fb.watch",
            "reddit.com",
            "v.redd.it",
            "twitch.tv",
            "rumble.com",
            "kick.com",
            "streamable.com",
            "bilibili.com",
            "b23.tv",
            "odysee.com",
            "loom.com",
            "ted.com",
            "bandcamp.com",
        ]
        .iter()
        .any(|d| lower_url.contains(d));

    if !has_video_hint {
        return None;
    }

    let raw_title = extract_meta_content(&html, &["og:title", "twitter:title"])
        .or_else(|| extract_html_title(&html))?;
    let title = strip_emojis_and_clean(&raw_title, 90);
    let thumbnail =
        extract_meta_content(&html, &["og:image", "twitter:image"]).unwrap_or_default();
    let uploader = strip_emojis_and_clean(
        &extract_meta_content(&html, &["og:site_name", "author", "twitter:creator"])
            .unwrap_or_default(),
        60,
    );

    Some(MediaIndexResult {
        kind: "video".to_string(),
        title: title.clone(),
        uploader,
        source_url: url.to_string(),
        available_heights: vec![2160, 1440, 1080, 720, 480, 360],
        entries: vec![MediaEntry {
            id: "video_1".to_string(),
            index: 1,
            title,
            url: url.to_string(),
            duration_secs: 0,
            thumbnail,
        }],
    })
}

#[tauri::command]
pub async fn index_media_url(
    app: AppHandle,
    url: String,
    single_only: Option<bool>,
) -> Result<MediaIndexResult, String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("URL must start with http:// or https://".to_string());
    }

    let is_collection_url = url.contains("list=")
        || url.contains("/playlist")
        || url.contains("/@")
        || url.contains("/channel/")
        || url.contains("/videos")
        || url.contains("/streams")
        || url.contains("/shorts");

    let resolve_single = single_only.unwrap_or(!is_collection_url);
    if resolve_single {
        if let Some(fast) = try_fast_resolve_single(&url).await {
            return Ok(fast);
        }
    }

    let ytdlp = match resolve_binary(&app, "yt-dlp.exe").or_else(|| resolve_binary(&app, "yt-dlp")) {
        Some(p) => p,
        None => install_ytdlp(app.clone()).await?,
    };

    let mut args = vec![
        "--flat-playlist".to_string(),
        "--dump-single-json".to_string(),
        "--no-warnings".to_string(),
        "--ignore-errors".to_string(),
        "--force-ipv4".to_string(),
        "--socket-timeout".to_string(),
        "8".to_string(),
        "--extractor-retries".to_string(),
        "1".to_string(),
        "--skip-download".to_string(),
    ];
    if resolve_single {
        args.push("--no-playlist".to_string());
    } else {
        args.push("--playlist-end".to_string());
        args.push("50".to_string());
    }
    args.push(url.clone());

    let mut cmd = Command::new(&ytdlp);
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = tokio::time::timeout(std::time::Duration::from_secs(22), cmd.output())
        .await
        .map_err(|_| "Link check timed out after 22s. Please try again or check your network.".to_string())?
        .map_err(|e| format!("Failed to launch yt-dlp: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let json_line = stdout
        .lines()
        .find(|l| l.trim_start().starts_with('{'))
        .ok_or_else(|| {
            let err_txt = String::from_utf8_lossy(&output.stderr);
            format!(
                "Could not index URL: {}",
                err_txt.lines().next().unwrap_or("No metadata returned")
            )
        })?;

    let root: Value =
        serde_json::from_str(json_line).map_err(|e| format!("Invalid JSON from yt-dlp: {e}"))?;

    let main_title = strip_emojis_and_clean(
        root.get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Media Item"),
        90,
    );
    let uploader = strip_emojis_and_clean(
        root.get("uploader")
            .or_else(|| root.get("channel"))
            .and_then(|v| v.as_str())
            .unwrap_or(""),
        60,
    );

    let mut entries = Vec::new();
    let mut available_heights: Vec<u32> = Vec::new();

    if let Some(arr) = root.get("entries").and_then(|v| v.as_array()) {
        for (idx, item) in arr.iter().enumerate() {
            if item.is_null() {
                continue;
            }
            let raw_entry_title = item
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Untitled");
            if raw_entry_title == "[Deleted video]" || raw_entry_title == "[Private video]" {
                continue;
            }
            let title = strip_emojis_and_clean(raw_entry_title, 90);
            let entry_url = item
                .get("webpage_url")
                .or_else(|| item.get("url"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if entry_url.is_empty() {
                continue;
            }
            let resolved_url = if entry_url.starts_with("http") {
                entry_url
            } else {
                format!("https://www.youtube.com/watch?v={entry_url}")
            };
            let id = item
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("item_{idx}"));
            let duration_secs = item
                .get("duration")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0) as u64;
            let thumbnail = extract_thumbnail(item);

            entries.push(MediaEntry {
                id,
                index: idx + 1,
                title,
                url: resolved_url,
                duration_secs,
                thumbnail,
            });
        }
        available_heights = vec![2160, 1440, 1080, 720, 480, 360];
        Ok(MediaIndexResult {
            kind: "playlist".to_string(),
            title: main_title,
            uploader,
            source_url: url,
            available_heights,
            entries,
        })
    } else {
        if let Some(formats) = root.get("formats").and_then(|v| v.as_array()) {
            for f in formats {
                if let Some(h) = f.get("height").and_then(|v| v.as_u64()) {
                    let h32 = h as u32;
                    if h32 >= 240 && !available_heights.contains(&h32) {
                        available_heights.push(h32);
                    }
                }
            }
            available_heights.sort_by(|a, b| b.cmp(a));
        }
        if available_heights.is_empty() {
            available_heights = vec![1080, 720, 480, 360];
        }
        let id = root
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("video_1")
            .to_string();
        let duration_secs = root
            .get("duration")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0) as u64;
        let thumbnail = extract_thumbnail(&root);

        entries.push(MediaEntry {
            id,
            index: 1,
            title: main_title.clone(),
            url: url.clone(),
            duration_secs,
            thumbnail,
        });

        Ok(MediaIndexResult {
            kind: "video".to_string(),
            title: main_title,
            uploader,
            source_url: url,
            available_heights,
            entries,
        })
    }
}

fn extract_thumbnail(val: &Value) -> String {
    if let Some(t) = val.get("thumbnail").and_then(|v| v.as_str()) {
        return t.to_string();
    }
    if let Some(arr) = val.get("thumbnails").and_then(|v| v.as_array()) {
        if let Some(last) = arr.last() {
            if let Some(u) = last.get("url").and_then(|v| v.as_str()) {
                return u.to_string();
            }
        }
    }
    String::new()
}

fn sanitize_filename(name: &str) -> String {
    strip_emojis_and_clean(name, 90)
}

#[derive(Debug, Clone)]
struct ResolvedStream {
    url: String,
    headers: Vec<(String, String)>,
    filesize: u64,
    ext: String,
    protocol: String,
}

fn format_selector_for_quality(quality: &str, has_ffmpeg: bool) -> String {
    match quality {
        "mp3" | "m4a" => "bestaudio[ext=m4a]/bestaudio/best".to_string(),
        "best" => {
            if has_ffmpeg {
                "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best".to_string()
            } else {
                "best".to_string()
            }
        }
        max_h => {
            let h = max_h.trim_end_matches('p');
            if has_ffmpeg {
                format!(
                    "bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<={h}]+bestaudio/best[height<={h}]/bestvideo+bestaudio/best"
                )
            } else {
                format!("best[height<={h}]/best")
            }
        }
    }
}

fn extract_stream_from_json(val: &Value, fallback_headers: &[(String, String)]) -> Option<ResolvedStream> {
    let url = val.get("url").and_then(|v| v.as_str())?.trim().to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return None;
    }
    let protocol = val
        .get("protocol")
        .and_then(|v| v.as_str())
        .unwrap_or("https")
        .to_ascii_lowercase();
    let ext = val
        .get("ext")
        .and_then(|v| v.as_str())
        .unwrap_or("mp4")
        .to_ascii_lowercase();
    let filesize = val
        .get("filesize")
        .and_then(|v| v.as_u64())
        .or_else(|| val.get("filesize_approx").and_then(|v| v.as_u64()))
        .unwrap_or(0);

    let mut headers = Vec::new();
    if let Some(obj) = val.get("http_headers").and_then(|v| v.as_object()) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                headers.push((k.clone(), s.to_string()));
            }
        }
    }
    if headers.is_empty() {
        headers = fallback_headers.to_vec();
    }

    Some(ResolvedStream {
        url,
        headers,
        filesize,
        ext,
        protocol,
    })
}

fn is_direct_range_protocol(s: &ResolvedStream) -> bool {
    let lower_url = s.url.to_ascii_lowercase();
    if lower_url.contains(".m3u8") || lower_url.contains(".mpd") {
        return false;
    }
    matches!(s.protocol.as_str(), "https" | "http" | "")
}

async fn resolve_direct_streams(
    ytdlp: &str,
    url: &str,
    quality: &str,
    has_ffmpeg: bool,
) -> Option<Vec<ResolvedStream>> {
    let selector = format_selector_for_quality(quality, has_ffmpeg);
    let mut cmd = Command::new(ytdlp);
    cmd.args([
        "--dump-single-json",
        "--no-warnings",
        "--no-playlist",
        "--force-ipv4",
        "--socket-timeout",
        "8",
        "-f",
        &selector,
        url,
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = tokio::time::timeout(std::time::Duration::from_secs(20), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }

    let stdout = String::from_utf8_lossy(&out.stdout);
    let json_line = stdout.lines().find(|l| l.trim_start().starts_with('{'))?;
    let root: Value = serde_json::from_str(json_line).ok()?;

    let mut root_headers = Vec::new();
    if let Some(obj) = root.get("http_headers").and_then(|v| v.as_object()) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                root_headers.push((k.clone(), s.to_string()));
            }
        }
    }

    let mut streams = Vec::new();
    if let Some(req_fmts) = root.get("requested_formats").and_then(|v| v.as_array()) {
        for f in req_fmts {
            if let Some(s) = extract_stream_from_json(f, &root_headers) {
                streams.push(s);
            }
        }
    } else if let Some(s) = extract_stream_from_json(&root, &root_headers) {
        streams.push(s);
    }

    if streams.is_empty() || streams.len() > 2 {
        return None;
    }
    if !streams.iter().all(is_direct_range_protocol) {
        return None;
    }
    Some(streams)
}

fn build_header_map(headers: &[(String, String)]) -> reqwest::header::HeaderMap {
    let mut map = reqwest::header::HeaderMap::new();
    for (k, v) in headers {
        if let (Ok(name), Ok(val)) = (
            reqwest::header::HeaderName::from_bytes(k.as_bytes()),
            reqwest::header::HeaderValue::from_str(v),
        ) {
            map.insert(name, val);
        }
    }
    if !map.contains_key(reqwest::header::USER_AGENT) {
        if let Ok(ua) = reqwest::header::HeaderValue::from_str(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        ) {
            map.insert(reqwest::header::USER_AGENT, ua);
        }
    }
    map
}

async fn probe_stream_range(
    client: &reqwest::Client,
    stream: &ResolvedStream,
) -> (u64, bool) {
    let hdrs = build_header_map(&stream.headers);
    if let Ok(resp) = client
        .get(&stream.url)
        .headers(hdrs)
        .header(reqwest::header::RANGE, "bytes=0-0")
        .send()
        .await
    {
        if resp.status().as_u16() == 206 {
            if let Some(cr) = resp.headers().get("content-range").and_then(|v| v.to_str().ok()) {
                if let Some(total_str) = cr.rsplit('/').next() {
                    if let Ok(parsed) = total_str.trim().parse::<u64>() {
                        if parsed > 0 {
                            return (parsed, true);
                        }
                    }
                }
            }
            if stream.filesize > 0 {
                return (stream.filesize, true);
            }
        } else if resp.status().is_success() {
            let cl = resp
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(stream.filesize);
            return (cl, false);
        }
    }
    (stream.filesize, false)
}

/// Downloads byte range [start..=end] into a dedicated .part file in 4 MB HTTP Range sub-chunks
/// (prevents CDN throttling and auto-resumes dropped connections cleanly).
async fn download_range_to_part(
    client: reqwest::Client,
    url: String,
    headers: Vec<(String, String)>,
    part_path: PathBuf,
    start: u64,
    end: u64,
    cancel_flag: Arc<AtomicBool>,
    total_acc: Arc<AtomicU64>,
    seg_acc: Arc<AtomicU64>,
) -> Result<(), String> {
    let expected_len = end.saturating_sub(start) + 1;
    let existing_len = tokio::fs::metadata(&part_path)
        .await
        .map(|m| m.len())
        .unwrap_or(0)
        .min(expected_len);

    if existing_len > 0 {
        total_acc.fetch_add(existing_len, Ordering::Relaxed);
        seg_acc.fetch_add(existing_len, Ordering::Relaxed);
    }
    if existing_len >= expected_len {
        return Ok(());
    }

    let mut file = if existing_len > 0 {
        tokio::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(true)
            .open(&part_path)
            .await
            .map_err(|e| format!("Cannot resume part file: {e}"))?
    } else {
        tokio::fs::File::create(&part_path)
            .await
            .map_err(|e| format!("Cannot create part file: {e}"))?
    };

    let hdrs = build_header_map(&headers);
    const SUB_CHUNK_BYTES: u64 = 4 * 1024 * 1024;
    let mut cursor = start + existing_len;

    while cursor <= end {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("Stopped".to_string());
        }
        let sub_end = (cursor + SUB_CHUNK_BYTES - 1).min(end);
        let range_val = format!("bytes={cursor}-{sub_end}");

        let mut attempt = 0u8;
        loop {
            if cancel_flag.load(Ordering::Relaxed) {
                return Err("Stopped".to_string());
            }
            let req_res = client
                .get(&url)
                .headers(hdrs.clone())
                .header(reqwest::header::RANGE, &range_val)
                .send()
                .await;

            match req_res {
                Ok(mut resp) if resp.status().is_success() || resp.status().as_u16() == 206 => {
                    let mut got_this_req = 0u64;
                    let mut stream_err: Option<String> = None;
                    while let Some(chunk_res) = resp.chunk().await.transpose() {
                        if cancel_flag.load(Ordering::Relaxed) {
                            return Err("Stopped".to_string());
                        }
                        match chunk_res {
                            Ok(bytes) => {
                                let remaining = (sub_end - cursor + 1).saturating_sub(got_this_req);
                                if remaining == 0 {
                                    break;
                                }
                                let take = (bytes.len() as u64).min(remaining) as usize;
                                file.write_all(&bytes[..take])
                                    .await
                                    .map_err(|e| format!("Part write error: {e}"))?;
                                got_this_req += take as u64;
                                total_acc.fetch_add(take as u64, Ordering::Relaxed);
                                seg_acc.fetch_add(take as u64, Ordering::Relaxed);
                            }
                            Err(e) => {
                                stream_err = Some(e.to_string());
                                break;
                            }
                        }
                    }

                    cursor += got_this_req;
                    if cursor > sub_end {
                        break;
                    }
                    attempt += 1;
                    if attempt >= 4 {
                        return Err(stream_err.unwrap_or_else(|| "Incomplete range chunk".to_string()));
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(250 * attempt as u64)).await;
                }
                Ok(resp) => {
                    attempt += 1;
                    if attempt >= 4 {
                        return Err(format!("HTTP {}", resp.status()));
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(300 * attempt as u64)).await;
                }
                Err(e) => {
                    attempt += 1;
                    if attempt >= 4 {
                        return Err(format!("Network error: {e}"));
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(300 * attempt as u64)).await;
                }
            }
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("Part flush error: {e}"))?;
    Ok(())
}

async fn download_whole_stream_to_file(
    client: reqwest::Client,
    stream: ResolvedStream,
    out_path: PathBuf,
    known_size: u64,
    supports_range: bool,
    cancel_flag: Arc<AtomicBool>,
    total_acc: Arc<AtomicU64>,
) -> Result<(), String> {
    if supports_range && known_size > 0 {
        let dummy_seg = Arc::new(AtomicU64::new(0));
        return download_range_to_part(
            client,
            stream.url,
            stream.headers,
            out_path,
            0,
            known_size - 1,
            cancel_flag,
            total_acc,
            dummy_seg,
        )
        .await;
    }

    let hdrs = build_header_map(&stream.headers);
    let mut resp = client
        .get(&stream.url)
        .headers(hdrs)
        .send()
        .await
        .map_err(|e| format!("Stream request error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let mut file = tokio::fs::File::create(&out_path)
        .await
        .map_err(|e| format!("Cannot create audio file: {e}"))?;
    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("Stream read error: {e}"))? {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("Stopped".to_string());
        }
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Write error: {e}"))?;
        total_acc.fetch_add(chunk.len() as u64, Ordering::Relaxed);
    }
    file.flush().await.map_err(|e| format!("Flush error: {e}"))?;
    Ok(())
}

async fn combine_part_files(part_paths: &[PathBuf], combined_path: &Path) -> Result<(), String> {
    let mut out = tokio::fs::File::create(combined_path)
        .await
        .map_err(|e| format!("Failed to create combined file: {e}"))?;
    let mut buf = vec![0u8; 512 * 1024];

    for p in part_paths {
        let mut part = tokio::fs::File::open(p)
            .await
            .map_err(|e| format!("Failed to open part file: {e}"))?;
        loop {
            let n = part
                .read(&mut buf)
                .await
                .map_err(|e| format!("Failed to read part file: {e}"))?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n])
                .await
                .map_err(|e| format!("Failed to write combined file: {e}"))?;
        }
        drop(part);
        let _ = tokio::fs::remove_file(p).await;
    }

    out.flush()
        .await
        .map_err(|e| format!("Failed to flush combined file: {e}"))?;
    Ok(())
}

async fn run_ffmpeg_cmd(ffmpeg: &str, args: &[&str]) -> bool {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(args).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.status().await.map(|s| s.success()).unwrap_or(false)
}

async fn try_multithreaded_media_download(
    app: &AppHandle,
    ytdlp: &str,
    ffmpeg: Option<&str>,
    task_id: &str,
    url: &str,
    quality: &str,
    temp_dir: &Path,
    expected_path: &str,
    num_threads: usize,
    cancel_flag: Arc<AtomicBool>,
) -> Result<bool, String> {
    let streams = match resolve_direct_streams(ytdlp, url, quality, ffmpeg.is_some()).await {
        Some(s) => s,
        None => return Ok(false), // Fallback to yt-dlp
    };

    if (streams.len() == 2 || quality == "mp3" || quality == "m4a") && ffmpeg.is_none() {
        return Ok(false);
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    let (primary_total, primary_ranges) = probe_stream_range(&client, &streams[0]).await;
    if !primary_ranges || primary_total < 512 * 1024 {
        return Ok(false); // Fallback to yt-dlp for tiny/non-ranged streams
    }

    let (audio_total, audio_ranges) = if streams.len() == 2 {
        probe_stream_range(&client, &streams[1]).await
    } else {
        (0, false)
    };

    let grand_total = primary_total.saturating_add(audio_total);

    let downloaded_total = Arc::new(AtomicU64::new(0));
    let segment_done: Vec<Arc<AtomicU64>> = (0..num_threads)
        .map(|_| Arc::new(AtomicU64::new(0)))
        .collect();
    let mut segment_lengths = Vec::with_capacity(num_threads);
    let mut part_paths = Vec::with_capacity(num_threads);
    let mut handles = Vec::with_capacity(num_threads);

    let seg_size = primary_total / num_threads as u64;
    for i in 0..num_threads {
        let start = i as u64 * seg_size;
        let end = if i == num_threads - 1 {
            primary_total - 1
        } else {
            (i as u64 + 1) * seg_size - 1
        };
        segment_lengths.push(end - start + 1);
        let p_path = temp_dir.join(format!("p{i}.part"));
        part_paths.push(p_path.clone());

        let c = client.clone();
        let u = streams[0].url.clone();
        let h = streams[0].headers.clone();
        let cf = cancel_flag.clone();
        let ta = downloaded_total.clone();
        let sa = segment_done[i].clone();

        handles.push(tokio::spawn(async move {
            download_range_to_part(c, u, h, p_path, start, end, cf, ta, sa).await
        }));
    }

    let audio_tmp_path = if streams.len() == 2 {
        Some(temp_dir.join(format!("audio.{}", streams[1].ext)))
    } else {
        None
    };

    let audio_handle = if let Some(ref a_path) = audio_tmp_path {
        let c = client.clone();
        let s = streams[1].clone();
        let p = a_path.clone();
        let cf = cancel_flag.clone();
        let ta = downloaded_total.clone();
        Some(tokio::spawn(async move {
            download_whole_stream_to_file(c, s, p, audio_total, audio_ranges, cf, ta).await
        }))
    } else {
        None
    };

    let mut last_bytes = 0u64;
    let mut last_tick = Instant::now();

    loop {
        tokio::time::sleep(std::time::Duration::from_millis(160)).await;

        if cancel_flag.load(Ordering::Relaxed) {
            // Keep .part files inside C-drive temp_dir so pausing preserves progress cleanly
            return Err("Stopped".to_string());
        }

        let done_now = downloaded_total.load(Ordering::Relaxed).min(grand_total);
        let elapsed = last_tick.elapsed().as_secs_f64().max(0.05);
        let delta = done_now.saturating_sub(last_bytes);
        let speed_bps = (delta as f64 / elapsed) as u64;
        last_bytes = done_now;
        last_tick = Instant::now();

        let seg_pcts: Vec<u8> = segment_done
            .iter()
            .zip(segment_lengths.iter())
            .map(|(acc, &len)| {
                if len == 0 {
                    100
                } else {
                    ((acc.load(Ordering::Relaxed) * 100) / len).min(100) as u8
                }
            })
            .collect();

        let primary_done = handles.iter().all(|h| h.is_finished());
        let audio_done = audio_handle
            .as_ref()
            .map(|h| h.is_finished())
            .unwrap_or(true);

        let _ = app.emit(
            "download://progress",
            DownloadProgressPayload {
                task_id: task_id.to_string(),
                downloaded_bytes: done_now,
                total_bytes: grand_total,
                speed_bps,
                status: "downloading".to_string(),
                save_path: expected_path.to_string(),
                segment_progress: seg_pcts,
                error: None,
            },
        );

        if primary_done && audio_done {
            break;
        }
    }

    let mut worker_failed = false;
    for h in handles {
        match h.await {
            Ok(Ok(())) => {}
            _ => worker_failed = true,
        }
    }
    if let Some(ah) = audio_handle {
        match ah.await {
            Ok(Ok(())) => {}
            _ => worker_failed = true,
        }
    }

    if cancel_flag.load(Ordering::Relaxed) {
        return Err("Stopped".to_string());
    }

    if worker_failed {
        for p in &part_paths {
            let _ = tokio::fs::remove_file(p).await;
        }
        if let Some(ref a_path) = audio_tmp_path {
            let _ = tokio::fs::remove_file(a_path).await;
        }
        return Ok(false); // Fall back cleanly to yt-dlp
    }

    // Phase 3: Notify UI we are combining parts & muxing (99%) before running disk combine + FFmpeg
    let _ = app.emit(
        "download://progress",
        DownloadProgressPayload {
            task_id: task_id.to_string(),
            downloaded_bytes: grand_total.saturating_sub(1),
            total_bytes: grand_total,
            speed_bps: 0,
            status: "downloading".to_string(),
            save_path: expected_path.to_string(),
            segment_progress: vec![100; num_threads],
            error: None,
        },
    );

    // Phase 3: Combine all p{i}.part segments and mux inside temp_dir before atomic move to destination
    let primary_combined = temp_dir.join(format!("primary.{}", streams[0].ext));
    if combine_part_files(&part_paths, &primary_combined).await.is_err() {
        let _ = tokio::fs::remove_file(&primary_combined).await;
        if let Some(ref a_path) = audio_tmp_path {
            let _ = tokio::fs::remove_file(a_path).await;
        }
        return Ok(false);
    }

    let out_ext = Path::new(expected_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp4");
    let staged_final = temp_dir.join(format!("final.{out_ext}"));
    let staged_str = staged_final.to_string_lossy().to_string();

    let final_ok = if let (Some(ref a_path), Some(ff)) = (&audio_tmp_path, ffmpeg) {
        let p_str = primary_combined.to_string_lossy().to_string();
        let a_str = a_path.to_string_lossy().to_string();
        let copied = run_ffmpeg_cmd(
            ff,
            &[
                "-y",
                "-i",
                &p_str,
                "-i",
                &a_str,
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                &staged_str,
            ],
        )
        .await;
        if copied {
            true
        } else {
            run_ffmpeg_cmd(
                ff,
                &[
                    "-y",
                    "-i",
                    &p_str,
                    "-i",
                    &a_str,
                    "-c:v",
                    "copy",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-movflags",
                    "+faststart",
                    &staged_str,
                ],
            )
            .await
        }
    } else if quality == "mp3" {
        if let Some(ff) = ffmpeg {
            let p_str = primary_combined.to_string_lossy().to_string();
            run_ffmpeg_cmd(
                ff,
                &["-y", "-i", &p_str, "-vn", "-c:a", "libmp3lame", "-q:a", "2", &staged_str],
            )
            .await
        } else {
            false
        }
    } else if quality == "m4a" {
        if let Some(ff) = ffmpeg {
            let p_str = primary_combined.to_string_lossy().to_string();
            run_ffmpeg_cmd(
                ff,
                &["-y", "-i", &p_str, "-vn", "-c:a", "aac", "-b:a", "192k", &staged_str],
            )
            .await
        } else {
            false
        }
    } else if streams[0].ext == "mp4" {
        let _ = tokio::fs::remove_file(&staged_final).await;
        tokio::fs::rename(&primary_combined, &staged_final)
            .await
            .is_ok()
    } else if let Some(ff) = ffmpeg {
        let p_str = primary_combined.to_string_lossy().to_string();
        run_ffmpeg_cmd(
            ff,
            &["-y", "-i", &p_str, "-c", "copy", "-movflags", "+faststart", &staged_str],
        )
        .await
    } else {
        let _ = tokio::fs::remove_file(&staged_final).await;
        tokio::fs::rename(&primary_combined, &staged_final)
            .await
            .is_ok()
    };

    let _ = tokio::fs::remove_file(&primary_combined).await;
    if let Some(ref a_path) = audio_tmp_path {
        let _ = tokio::fs::remove_file(a_path).await;
    }

    if !final_ok {
        let _ = tokio::fs::remove_file(&staged_final).await;
        return Ok(false);
    }

    if crate::paths::move_file_to_dest(&staged_final, Path::new(expected_path))
        .await
        .is_err()
    {
        return Ok(false);
    }
    let _ = tokio::fs::remove_dir_all(temp_dir).await;

    let disk_size = tokio::fs::metadata(expected_path)
        .await
        .map(|m| m.len())
        .unwrap_or(grand_total);
    let final_size = if disk_size > 0 { disk_size } else { grand_total };

    let _ = app.emit(
        "download://progress",
        DownloadProgressPayload {
            task_id: task_id.to_string(),
            downloaded_bytes: final_size,
            total_bytes: final_size,
            speed_bps: 0,
            status: "completed".to_string(),
            save_path: expected_path.to_string(),
            segment_progress: vec![100; num_threads],
            error: None,
        },
    );

    Ok(true)
}

#[tauri::command]
pub async fn start_media_download(
    app: AppHandle,
    state: State<'_, MediaEngineState>,
    req: StartMediaDownloadRequest,
) -> Result<String, String> {
    let ytdlp = resolve_binary(&app, "yt-dlp.exe")
        .or_else(|| resolve_binary(&app, "yt-dlp"))
        .ok_or_else(|| "yt-dlp is not installed".to_string())?;
    let ffmpeg = resolve_binary(&app, "ffmpeg.exe").or_else(|| resolve_binary(&app, "ffmpeg"));

    let resolved_dir = if req.download_dir.starts_with("~/") || req.download_dir == "~" {
        app.path()
            .download_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("ThreadLink")
    } else {
        PathBuf::from(&req.download_dir)
    };

    let is_audio = req.quality == "mp3" || req.quality == "m4a";
    let target_dir = if req.organize_by_category {
        resolved_dir.join(if is_audio { "Rhythm" } else { "Videos" })
    } else {
        resolved_dir
    };

    tokio::fs::create_dir_all(&target_dir)
        .await
        .map_err(|e| format!("Failed to create output folder: {e}"))?;

    let clean_title = sanitize_filename(&req.title);
    let ext_hint = if req.quality == "mp3" {
        "mp3"
    } else if req.quality == "m4a" {
        "m4a"
    } else {
        "mp4"
    };
    let expected_path = target_dir
        .join(format!("{clean_title}.{ext_hint}"))
        .to_string_lossy()
        .to_string();
    let temp_dir = crate::paths::task_temp_dir(&app, &req.task_id);
    let out_template = temp_dir
        .join(format!("{clean_title}.%(ext)s"))
        .to_string_lossy()
        .to_string();
    let ytdlp_temp_arg = format!("temp:{}", temp_dir.to_string_lossy());

    let num_threads = req.threads.unwrap_or(8).clamp(4, 24) as usize;
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut flags = state.cancel_flags.lock().await;
        flags.insert(req.task_id.clone(), cancel_flag.clone());
    }

    let active_pids = state.active_pids.clone();
    let cancel_flags = state.cancel_flags.clone();
    let task_id = req.task_id.clone();
    let url = req.url.clone();
    let quality = req.quality.clone();
    let expected_ret = expected_path.clone();

    tokio::spawn(async move {
        // Attempt IDM-style parallel HTTP Range download inside temp_dir + part combiner + FFmpeg mux
        let mt_res = try_multithreaded_media_download(
            &app,
            &ytdlp,
            ffmpeg.as_deref(),
            &task_id,
            &url,
            &quality,
            &temp_dir,
            &expected_path,
            num_threads,
            cancel_flag.clone(),
        )
        .await;

        match mt_res {
            Ok(true) => {
                let mut flags = cancel_flags.lock().await;
                flags.remove(&task_id);
                return;
            }
            Err(_) if cancel_flag.load(Ordering::Relaxed) => {
                let mut flags = cancel_flags.lock().await;
                flags.remove(&task_id);
                let _ = app.emit(
                    "download://progress",
                    DownloadProgressPayload {
                        task_id,
                        downloaded_bytes: 0,
                        total_bytes: 0,
                        speed_bps: 0,
                        status: "paused".to_string(),
                        save_path: expected_path,
                        segment_progress: vec![],
                        error: None,
                    },
                );
                return;
            }
            _ => {
                // Fall back to yt-dlp multi-fragment engine for HLS/m3u8 or non-ranged hosts
            }
        }

        let mut args: Vec<String> = vec![
            "--newline".to_string(),
            "--no-warnings".to_string(),
            "--no-playlist".to_string(),
            "--force-ipv4".to_string(),
            "--continue".to_string(),
            "--paths".to_string(),
            ytdlp_temp_arg,
            "--concurrent-fragments".to_string(),
            num_threads.to_string(),
            "--http-chunk-size".to_string(),
            "4M".to_string(),
            "--progress-template".to_string(),
            "download:TL_PROG|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s".to_string(),
            "-o".to_string(),
            out_template,
        ];

        if let Some(ref ff_path) = ffmpeg {
            args.push("--ffmpeg-location".to_string());
            args.push(ff_path.clone());
        }

        match quality.as_str() {
            "mp3" => {
                args.extend([
                    "-x".to_string(),
                    "--audio-format".to_string(),
                    "mp3".to_string(),
                    "--audio-quality".to_string(),
                    "0".to_string(),
                ]);
            }
            "m4a" => {
                args.extend([
                    "-x".to_string(),
                    "--audio-format".to_string(),
                    "m4a".to_string(),
                ]);
            }
            "best" => {
                if ffmpeg.is_some() {
                    args.extend([
                        "-f".to_string(),
                        "bestvideo+bestaudio/best".to_string(),
                        "--merge-output-format".to_string(),
                        "mp4".to_string(),
                    ]);
                } else {
                    args.extend(["-f".to_string(), "best".to_string()]);
                }
            }
            max_h => {
                let h = max_h.trim_end_matches('p');
                if ffmpeg.is_some() {
                    args.extend([
                        "-f".to_string(),
                        format!(
                            "bestvideo[height<={h}]+bestaudio/best[height<={h}]/bestvideo+bestaudio/best"
                        ),
                        "--merge-output-format".to_string(),
                        "mp4".to_string(),
                    ]);
                } else {
                    args.extend(["-f".to_string(), "best".to_string()]);
                }
            }
        }

        args.push(url);

        let mut cmd = Command::new(&ytdlp);
        cmd.args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let Ok(mut child) = cmd.spawn() else {
            let mut flags = cancel_flags.lock().await;
            flags.remove(&task_id);
            let _ = app.emit(
                "download://progress",
                DownloadProgressPayload {
                    task_id,
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    speed_bps: 0,
                    status: "failed".to_string(),
                    save_path: expected_path,
                    segment_progress: vec![],
                    error: Some("Failed to start yt-dlp".to_string()),
                },
            );
            return;
        };

        if let Some(pid) = child.id() {
            let mut map = active_pids.lock().await;
            map.insert(task_id.clone(), pid);
        }

        let stderr_handle = child.stderr.take().map(|stderr| {
            tokio::spawn(async move {
                let mut err_lines = BufReader::new(stderr).lines();
                let mut last_err = String::new();
                while let Ok(Some(line)) = err_lines.next_line().await {
                    let t = line.trim();
                    if !t.is_empty() {
                        last_err = t.to_string();
                    }
                }
                last_err
            })
        });

        // Track cumulative size across video + audio merge phases cleanly
        let mut completed_stage_bytes = 0u64;
        let mut stage_downloaded = 0u64;
        let mut stage_total = 0u64;
        let mut peak_cum_total = 0u64;

        if let Some(stdout) = child.stdout.take() {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Some(rest) = line.strip_prefix("TL_PROG|") {
                    let parts: Vec<&str> = rest.split('|').collect();
                    if parts.len() >= 4 {
                        let dl = parts[0].trim().parse::<f64>().unwrap_or(0.0) as u64;
                        let tot = parts[1]
                            .trim()
                            .parse::<f64>()
                            .ok()
                            .or_else(|| parts[2].trim().parse::<f64>().ok())
                            .unwrap_or(0.0) as u64;
                        let spd = parts[3].trim().parse::<f64>().unwrap_or(0.0) as u64;

                        // Only advance stage when the previous stream actually finished (>=90%) and bytes reset sharply,
                        // preventing concurrent fragment jitter from inflating total bytes.
                        if stage_total > 0
                            && stage_downloaded >= (stage_total * 9) / 10
                            && dl < stage_downloaded / 4
                            && stage_downloaded > 128 * 1024
                        {
                            completed_stage_bytes = completed_stage_bytes.saturating_add(stage_downloaded);
                            stage_total = 0;
                            stage_downloaded = 0;
                        }
                        if dl > stage_downloaded {
                            stage_downloaded = dl;
                        }
                        if tot > stage_total {
                            stage_total = tot;
                        }

                        let cum_dl = completed_stage_bytes.saturating_add(stage_downloaded);
                        let est_total = completed_stage_bytes.saturating_add(stage_total.max(stage_downloaded));
                        if est_total > peak_cum_total {
                            peak_cum_total = est_total;
                        }

                        let pct = if peak_cum_total > 0 {
                            ((cum_dl * 100) / peak_cum_total).min(99) as u8
                        } else {
                            0
                        };
                        let _ = app.emit(
                            "download://progress",
                            DownloadProgressPayload {
                                task_id: task_id.clone(),
                                downloaded_bytes: cum_dl,
                                total_bytes: peak_cum_total,
                                speed_bps: spd,
                                status: "downloading".to_string(),
                                save_path: expected_path.clone(),
                                segment_progress: vec![pct; num_threads],
                                error: None,
                            },
                        );
                    }
                }
            }
        }

        let exit = child.wait().await;
        let last_stderr = match stderr_handle {
            Some(h) => h.await.unwrap_or_default(),
            None => String::new(),
        };
        {
            let mut map = active_pids.lock().await;
            map.remove(&task_id);
        }
        {
            let mut flags = cancel_flags.lock().await;
            flags.remove(&task_id);
        }

        let last_downloaded = completed_stage_bytes.saturating_add(stage_downloaded);
        let last_total = peak_cum_total.max(last_downloaded);

        match exit {
            Ok(status) if status.success() => {
                let mut final_dest_path = expected_path.clone();
                let candidate_exact = temp_dir.join(format!("{clean_title}.{ext_hint}"));
                let produced = if candidate_exact.is_file() {
                    Some(candidate_exact)
                } else if let Ok(mut rd) = tokio::fs::read_dir(&temp_dir).await {
                    let mut best: Option<(u64, PathBuf)> = None;
                    while let Ok(Some(ent)) = rd.next_entry().await {
                        let p = ent.path();
                        if !p.is_file() {
                            continue;
                        }
                        let name_lower = ent.file_name().to_string_lossy().to_ascii_lowercase();
                        if name_lower.ends_with(".part")
                            || name_lower.ends_with(".ytdl")
                            || name_lower.ends_with(".tmp")
                        {
                            continue;
                        }
                        if let Ok(meta) = ent.metadata().await {
                            let len = meta.len();
                            if best.as_ref().map(|(b, _)| len > *b).unwrap_or(true) {
                                best = Some((len, p));
                            }
                        }
                    }
                    best.map(|(_, p)| p)
                } else {
                    None
                };

                if let Some(src_file) = produced {
                    if let Some(src_ext) = src_file.extension().and_then(|e| e.to_str()) {
                        final_dest_path = target_dir
                            .join(format!("{clean_title}.{src_ext}"))
                            .to_string_lossy()
                            .to_string();
                    }
                    let _ = crate::paths::move_file_to_dest(
                        &src_file,
                        Path::new(&final_dest_path),
                    )
                    .await;
                }
                let _ = tokio::fs::remove_dir_all(&temp_dir).await;

                let disk_size = tokio::fs::metadata(&final_dest_path)
                    .await
                    .map(|m| m.len())
                    .unwrap_or(0);
                let final_size = if disk_size > 0 {
                    disk_size
                } else {
                    last_total.max(last_downloaded)
                };
                let _ = app.emit(
                    "download://progress",
                    DownloadProgressPayload {
                        task_id,
                        downloaded_bytes: final_size,
                        total_bytes: final_size,
                        speed_bps: 0,
                        status: "completed".to_string(),
                        save_path: final_dest_path,
                        segment_progress: vec![100; num_threads],
                        error: None,
                    },
                );
            }
            _ => {
                let is_stopped = cancel_flag.load(Ordering::Relaxed);
                let err_msg = if last_stderr.is_empty() {
                    "Media download failed or was stopped".to_string()
                } else {
                    last_stderr
                };
                let _ = app.emit(
                    "download://progress",
                    DownloadProgressPayload {
                        task_id,
                        downloaded_bytes: last_downloaded,
                        total_bytes: last_total,
                        speed_bps: 0,
                        status: if is_stopped { "paused" } else { "failed" }.to_string(),
                        save_path: expected_path,
                        segment_progress: vec![],
                        error: if is_stopped { None } else { Some(err_msg) },
                    },
                );
            }
        }
    });

    Ok(expected_ret)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbedFormatItem {
    pub label: String,
    pub quality: String,
    pub ext: String,
    pub size_bytes: u64,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbedMediaFormats {
    pub title: String,
    pub formats: Vec<ProbedFormatItem>,
}

/// Fast deduplicated format & filesize probe for the browser extension dropdown
pub async fn probe_media_formats_for_bridge(app: &AppHandle, url: &str) -> Result<ProbedMediaFormats, String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("Invalid URL".to_string());
    }
    let ytdlp = resolve_binary(app, "yt-dlp.exe")
        .or_else(|| resolve_binary(app, "yt-dlp"))
        .ok_or_else(|| "yt-dlp not available".to_string())?;

    let mut cmd = Command::new(&ytdlp);
    cmd.args([
        "--dump-single-json",
        "--no-warnings",
        "--no-playlist",
        "--skip-download",
        "--force-ipv4",
        "--socket-timeout",
        "7",
        "--extractor-retries",
        "1",
        url,
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = tokio::time::timeout(std::time::Duration::from_secs(14), cmd.output())
        .await
        .map_err(|_| "Timed out".to_string())?
        .map_err(|e| e.to_string())?;

    let stdout = String::from_utf8_lossy(&out.stdout);
    let json_line = stdout
        .lines()
        .find(|l| l.trim_start().starts_with('{'))
        .ok_or_else(|| "No metadata".to_string())?;
    let root: Value = serde_json::from_str(json_line).map_err(|e| e.to_string())?;

    let title = strip_emojis_and_clean(
        root.get("title").and_then(|v| v.as_str()).unwrap_or("Media"),
        88,
    );
    let duration = root.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);

    let mut best_audio_bytes: u64 = 0;
    let mut best_by_height: HashMap<u32, u64> = HashMap::new();

    if let Some(arr) = root.get("formats").and_then(|v| v.as_array()) {
        for f in arr {
            let vcodec = f.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
            let acodec = f.get("acodec").and_then(|v| v.as_str()).unwrap_or("none");
            let size = f
                .get("filesize")
                .and_then(|v| v.as_u64())
                .or_else(|| f.get("filesize_approx").and_then(|v| v.as_u64()))
                .or_else(|| {
                    let tbr = f.get("tbr").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    if tbr > 0.0 && duration > 0.0 {
                        Some(((tbr * 1000.0 / 8.0) * duration) as u64)
                    } else {
                        None
                    }
                })
                .unwrap_or(0);

            if vcodec == "none" && acodec != "none" {
                if size > best_audio_bytes {
                    best_audio_bytes = size;
                }
                continue;
            }

            if vcodec != "none" {
                if let Some(h) = f.get("height").and_then(|v| v.as_u64()) {
                    let h32 = h as u32;
                    if matches!(h32, 144 | 240 | 360 | 480 | 720 | 1080 | 1440 | 2160) || h32 >= 240 {
                        let norm_h = if h32 >= 2000 {
                            2160
                        } else if h32 >= 1350 {
                            1440
                        } else if h32 >= 1000 {
                            1080
                        } else if h32 >= 680 {
                            720
                        } else if h32 >= 440 {
                            480
                        } else if h32 >= 320 {
                            360
                        } else if h32 >= 200 {
                            240
                        } else {
                            144
                        };
                        let total_est = if acodec == "none" {
                            size.saturating_add(best_audio_bytes)
                        } else {
                            size
                        };
                        let entry = best_by_height.entry(norm_h).or_insert(0);
                        if total_est > *entry {
                            *entry = total_est;
                        }
                    }
                }
            }
        }
    }

    let mut heights: Vec<u32> = best_by_height.keys().copied().collect();
    heights.sort_by(|a, b| b.cmp(a));

    let mut formats = Vec::new();
    for h in heights {
        let sz = *best_by_height.get(&h).unwrap_or(&0);
        let label = match h {
            2160 => "4K Ultra HD (2160p)".to_string(),
            1440 => "QHD (1440p)".to_string(),
            1080 => "Full HD (1080p)".to_string(),
            720 => "HD (720p)".to_string(),
            480 => "SD (480p)".to_string(),
            _ => format!("{h}p"),
        };
        formats.push(ProbedFormatItem {
            label,
            quality: format!("{h}p"),
            ext: "mp4".to_string(),
            size_bytes: sz,
            height: h,
        });
    }

    if best_audio_bytes > 0 || !formats.is_empty() {
        formats.push(ProbedFormatItem {
            label: "Audio Only (MP3)".to_string(),
            quality: "mp3".to_string(),
            ext: "mp3".to_string(),
            size_bytes: best_audio_bytes,
            height: 0,
        });
        formats.push(ProbedFormatItem {
            label: "Audio Only (M4A)".to_string(),
            quality: "m4a".to_string(),
            ext: "m4a".to_string(),
            size_bytes: best_audio_bytes,
            height: 0,
        });
    }

    Ok(ProbedMediaFormats { title, formats })
}

#[tauri::command]
pub async fn stop_media_download(
    state: State<'_, MediaEngineState>,
    task_id: String,
) -> Result<(), String> {
    if let Some(flag) = state.cancel_flags.lock().await.get(&task_id).cloned() {
        flag.store(true, Ordering::Relaxed);
    }
    let pid_opt = {
        let mut map = state.active_pids.lock().await;
        map.remove(&task_id)
    };
    if let Some(pid) = pid_opt {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = std::process::Command::new("kill")
                .args(["-9", &pid.to_string()])
                .spawn();
        }
    }
    Ok(())
}
