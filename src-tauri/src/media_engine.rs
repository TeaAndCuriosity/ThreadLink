use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering},
    Arc,
};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{Mutex, Semaphore};

use crate::downloader::{strip_emojis_and_clean, DownloadProgressPayload};
use crate::logger;
use crate::native_media::{
    extract_youtube_playlist_id, extract_youtube_video_id, NativeYouTubeEngine,
};
use crate::transfer_utils::BandwidthLimiter;

const M_SEG_WAITING_HTTP: u8 = 0;
const M_SEG_STREAMING: u8 = 1;
const M_SEG_DONE: u8 = 2;
const M_SEG_FAILED: u8 = 3;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[cfg(target_os = "windows")]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x00004000;
#[cfg(target_os = "windows")]
const IDLE_PRIORITY_CLASS: u32 = 0x00000040;
#[cfg(target_os = "windows")]
const BG_SUBPROCESS_FLAGS: u32 = CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS;
#[cfg(target_os = "windows")]
const FFMPEG_LOW_CPU_FLAGS: u32 = CREATE_NO_WINDOW | IDLE_PRIORITY_CLASS;

fn is_permanent_unavailable_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("video unavailable")
        || lower.contains("this video is not available")
        || lower.contains("private video")
        || lower.contains("has been removed")
        || lower.contains("members-only")
        || lower.contains("sign in to confirm your age")
        || lower.contains("account associated with this video has been terminated")
        || lower.contains("copyright claim")
}

enum DirectResolveOutcome {
    Streams(Vec<ResolvedStream>),
    Fallback,
    PermanentError(String),
}

pub struct MediaEngineState {
    pub active_pids: Arc<Mutex<HashMap<String, u32>>>,
    pub cancel_flags: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    pub probe_cache: Arc<Mutex<HashMap<String, (Instant, Value)>>>,
    pub prewarming: Arc<Mutex<HashSet<String>>>,
    pub prewarm_sem: Arc<Semaphore>,
    pub ffmpeg_sem: Arc<Semaphore>,
    pub native_yt: Arc<NativeYouTubeEngine>,
    pub use_native_engine: Arc<AtomicBool>,
}

impl MediaEngineState {
    pub fn new() -> Self {
        Self {
            active_pids: Arc::new(Mutex::new(HashMap::new())),
            cancel_flags: Arc::new(Mutex::new(HashMap::new())),
            probe_cache: Arc::new(Mutex::new(HashMap::new())),
            prewarming: Arc::new(Mutex::new(HashSet::new())),
            prewarm_sem: Arc::new(Semaphore::new(2)),
            // Serialize FFmpeg encode/mux jobs to 1 at a time so multi-track playlists never spike CPU
            ffmpeg_sem: Arc::new(Semaphore::new(1)),
            native_yt: Arc::new(NativeYouTubeEngine::new()),
            use_native_engine: Arc::new(AtomicBool::new(true)),
        }
    }

    pub fn set_native_engine(&self, enabled: bool) {
        let prev = self.use_native_engine.swap(enabled, Ordering::Relaxed);
        if prev != enabled {
            logger::info(
                "engine",
                None,
                format!(
                    "Media engine switched to {}",
                    if enabled {
                        "ThreadLink Native (Recommended · Pure Rust)"
                    } else {
                        "yt-dlp Compatibility Engine"
                    }
                ),
            );
        }
    }

    pub fn is_native_enabled(&self) -> bool {
        self.use_native_engine.load(Ordering::Relaxed)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MediaFormatSpec {
    Audio {
        ext: &'static str,
        bitrate_kbps: Option<u32>,
    },
    Video {
        max_height: Option<u32>,
        container: &'static str,
    },
}

impl MediaFormatSpec {
    pub fn parse(quality: &str) -> Self {
        let q = quality.trim().to_ascii_lowercase();
        match q.as_str() {
            "mp3" => Self::Audio { ext: "mp3", bitrate_kbps: None },
            "mp3_320" | "mp3-320" => Self::Audio { ext: "mp3", bitrate_kbps: Some(320) },
            "mp3_192" | "mp3-192" => Self::Audio { ext: "mp3", bitrate_kbps: Some(192) },
            "m4a" | "aac" => Self::Audio { ext: "m4a", bitrate_kbps: None },
            "opus" => Self::Audio { ext: "opus", bitrate_kbps: None },
            "flac" => Self::Audio { ext: "flac", bitrate_kbps: None },
            "wav" => Self::Audio { ext: "wav", bitrate_kbps: None },
            "ogg" | "vorbis" => Self::Audio { ext: "ogg", bitrate_kbps: None },
            _ => {
                let (res_part, cont_part) = match q.split_once(':') {
                    Some((r, c)) => (r.trim(), c.trim()),
                    None => (q.as_str(), "mp4"),
                };
                let container = match cont_part {
                    "mkv" => "mkv",
                    "webm" => "webm",
                    _ => "mp4",
                };
                let max_height = if res_part.is_empty() || res_part == "best" {
                    None
                } else {
                    res_part.trim_end_matches('p').parse::<u32>().ok().filter(|&h| h >= 144)
                };
                Self::Video { max_height, container }
            }
        }
    }

    pub fn is_audio(&self) -> bool {
        matches!(self, Self::Audio { .. })
    }

    pub fn output_ext(&self) -> &'static str {
        match self {
            Self::Audio { ext, .. } => ext,
            Self::Video { container, .. } => container,
        }
    }
}

const PROBE_CACHE_TTL_SECS: u64 = 600;

fn normalize_probe_cache_key(raw: &str) -> String {
    raw.split('#').next().unwrap_or(raw).trim().to_string()
}

async fn get_cached_probe(
    cache: &Arc<Mutex<HashMap<String, (Instant, Value)>>>,
    url: &str,
) -> Option<Value> {
    let key = normalize_probe_cache_key(url);
    let mut guard = cache.lock().await;
    if let Some((at, val)) = guard.get(&key) {
        if at.elapsed().as_secs() < PROBE_CACHE_TTL_SECS {
            return Some(val.clone());
        }
    }
    guard.remove(&key);
    None
}

async fn put_cached_probe(
    cache: &Arc<Mutex<HashMap<String, (Instant, Value)>>>,
    url: &str,
    val: Value,
) {
    let key = normalize_probe_cache_key(url);
    let mut guard = cache.lock().await;
    if guard.len() >= 48 {
        guard.retain(|_, (at, _)| at.elapsed().as_secs() < PROBE_CACHE_TTL_SECS);
        if guard.len() >= 48 {
            guard.clear();
        }
    }
    guard.insert(key, (Instant::now(), val));
}

fn normalize_height(h32: u32) -> u32 {
    if h32 >= 2000 {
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
    }
}

fn parse_hls_heights(m3u8_text: &str) -> Vec<u32> {
    let mut set = Vec::new();
    for line in m3u8_text.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with("#EXT-X-STREAM-INF:") {
            continue;
        }
        if let Some(pos) = trimmed.find("RESOLUTION=") {
            let after = &trimmed[pos + 11..];
            let token = after.split([',', ' ', '\r']).next().unwrap_or("");
            if let Some((_, h_str)) = token.split_once('x') {
                if let Ok(h) = h_str.trim().parse::<u32>() {
                    let norm = normalize_height(h);
                    if !set.contains(&norm) {
                        set.push(norm);
                    }
                }
            }
        }
    }
    set.sort_by(|a, b| b.cmp(a));
    set
}

fn origin_from_referrer(referrer: &str) -> Option<String> {
    let trimmed = referrer.trim();
    let scheme_end = trimmed.find("://")?;
    let rest = &trimmed[scheme_end + 3..];
    let host_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..host_end];
    if authority.is_empty() {
        return None;
    }
    Some(format!("{}://{}", &trimmed[..scheme_end], authority))
}

fn clean_ytdlp_error(raw: &str) -> String {
    let raw_trimmed = raw.trim();
    let mut cleaned = raw_trimmed
        .replace("; please report this issue on https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template. Confirm you are on the latest version using yt-dlp -U", "")
        .replace("please report this issue on https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template. Confirm you are on the latest version using yt-dlp -U", "")
        .replace("Please report this issue on https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template. Confirm you are on the latest version using yt-dlp -U", "")
        .replace("DO NOT open issues for it", "")
        .trim()
        .to_string();
    if cleaned.is_empty() {
        cleaned = "Media download failed".to_string();
    }
    if cleaned != raw_trimmed {
        cleaned.push_str(" — Need help? Open an issue at github.com/TeaAndCuriosity/ThreadLink/issues");
    }
    cleaned
}

fn is_tls_or_network_reset(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("curl: (35)")
        || lower.contains("recv failure")
        || lower.contains("connection was reset")
        || lower.contains("sslerror")
        || lower.contains("tls")
        || lower.contains("timed out")
        || lower.contains("http error 403")
        || lower.contains("http error 412")
        || lower.contains("precondition failed")
        || lower.contains("cloudflare")
}

async fn run_ytdlp_dump_json_once(
    ytdlp: &str,
    url: &str,
    resolve_single: bool,
    force_ipv4: bool,
    impersonate: bool,
    timeout_secs: u64,
) -> Result<Value, String> {
    let mut args = vec![
        "--flat-playlist".to_string(),
        "--dump-single-json".to_string(),
        "--no-warnings".to_string(),
        "--ignore-errors".to_string(),
        "--socket-timeout".to_string(),
        "9".to_string(),
        "--extractor-retries".to_string(),
        "1".to_string(),
        "--skip-download".to_string(),
    ];
    if force_ipv4 {
        args.push("--force-ipv4".to_string());
    }
    if impersonate {
        args.push("--impersonate".to_string());
        args.push("chrome".to_string());
    }
    if resolve_single {
        args.push("--no-playlist".to_string());
    } else {
        args.push("--playlist-end".to_string());
        args.push("200".to_string());
    }
    args.push(url.to_string());

    let mut cmd = Command::new(ytdlp);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8:replace");

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = tokio::time::timeout(std::time::Duration::from_secs(timeout_secs), cmd.output())
        .await
        .map_err(|_| format!("Link check timed out after {timeout_secs}s."))?
        .map_err(|e| format!("Failed to launch yt-dlp: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let json_line = stdout
        .lines()
        .find(|l| l.trim_start().starts_with('{'))
        .ok_or_else(|| {
            let err_txt = String::from_utf8_lossy(&output.stderr);
            let clean_err = err_txt.trim();
            if clean_err.is_empty() {
                "No metadata returned".to_string()
            } else {
                clean_ytdlp_error(clean_err)
            }
        })?;

    serde_json::from_str::<Value>(json_line).map_err(|e| format!("Invalid JSON from yt-dlp: {e}"))
}

async fn run_ytdlp_dump_json(
    ytdlp: &str,
    url: &str,
    resolve_single: bool,
    timeout_secs: u64,
) -> Result<Value, String> {
    let t0 = Instant::now();
    logger::debug(
        "media",
        None,
        format!(
            "WAITING yt-dlp --dump-single-json (single={resolve_single}, timeout={timeout_secs}s) url={}",
            logger::short_url(url)
        ),
    );
    let first = run_ytdlp_dump_json_once(ytdlp, url, resolve_single, true, false, timeout_secs).await;
    match first {
        Ok(val) => {
            logger::debug(
                "media",
                None,
                format!("yt-dlp --dump-single-json OK [+{}]", logger::fmt_elapsed(t0.elapsed())),
            );
            Ok(val)
        }
        Err(first_err) => {
            logger::warn(
                "media",
                None,
                format!(
                    "yt-dlp --dump-single-json attempt 1 failed: {first_err} [+{}]",
                    logger::fmt_elapsed(t0.elapsed())
                ),
            );
            if is_tls_or_network_reset(&first_err) {
                logger::info(
                    "media",
                    None,
                    "RETRYING yt-dlp --dump-single-json with --impersonate chrome (no --force-ipv4)...",
                );
                let t1 = Instant::now();
                if let Ok(val) = run_ytdlp_dump_json_once(
                    ytdlp,
                    url,
                    resolve_single,
                    false,
                    true,
                    timeout_secs,
                )
                .await
                {
                    logger::ok(
                        "media",
                        None,
                        format!(
                            "yt-dlp --dump-single-json retry OK [+{}]",
                            logger::fmt_elapsed(t1.elapsed())
                        ),
                    );
                    return Ok(val);
                }
                if first_err.to_ascii_lowercase().contains("curl: (35)")
                    || first_err.to_ascii_lowercase().contains("connection was reset")
                {
                    return Err(format!(
                        "Connection reset by site or ISP/firewall (curl 35). If you can play this video in Chrome/Edge with a VPN or DoH, click Download Video directly from Chrome's player overlay.\n\nDetails: {first_err}"
                    ));
                }
            }
            Err(first_err)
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
    pub referrer: Option<String>,
    #[serde(default)]
    pub skip_existing_files: bool,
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

/// Fast native Rust metadata lookup via oEmbed, direct HLS .m3u8, or OpenGraph (<0.6s)
async fn try_fast_resolve_single(url: &str) -> Option<MediaIndexResult> {
    let lower_url = url.to_ascii_lowercase();
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36")
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .ok()?;

    if lower_url.contains(".m3u8") {
        if let Ok(resp) = client.get(url).send().await {
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    let heights = parse_hls_heights(&body);
                    let avail = if heights.is_empty() {
                        vec![1080, 720, 480, 360]
                    } else {
                        heights
                    };
                    let seg = url
                        .split('?')
                        .next()
                        .unwrap_or("video")
                        .rsplit('/')
                        .next()
                        .unwrap_or("Stream Video")
                        .replace(".m3u8", "");
                    let title = strip_emojis_and_clean(
                        if seg.is_empty() { "Stream Video" } else { &seg },
                        90,
                    );
                    return Some(MediaIndexResult {
                        kind: "video".to_string(),
                        title: title.clone(),
                        uploader: "HLS Stream".to_string(),
                        source_url: url.to_string(),
                        available_heights: avail,
                        entries: vec![MediaEntry {
                            id: "video_1".to_string(),
                            index: 1,
                            title,
                            url: url.to_string(),
                            duration_secs: 0,
                            thumbnail: String::new(),
                        }],
                    });
                }
            }
        }
    }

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

    let host = lower_url
        .split("://")
        .nth(1)
        .unwrap_or(&lower_url)
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("");

    let has_known_adult_or_mirror_host = [
        "pornhub",
        "xvideos",
        "xnxx",
        "xhamster",
        "redtube",
        "youporn",
        "spankbang",
        "eporner",
        "hqporner",
        "tube8",
        "txxx",
        "youjizz",
        "beeg",
        "motherless",
        "hanime",
        "javhd",
        "missav",
        "erome",
        "rule34video",
        "chaturbate",
        "stripchat",
    ]
    .iter()
    .any(|stem| {
        host.split('.').any(|label| {
            label == *stem
                || (matches!(*stem, "xvideos" | "xnxx" | "xhamster")
                    && label.starts_with(stem)
                    && label[stem.len()..].chars().all(|c| c.is_ascii_digit()))
        })
    });

    let has_video_hint = lower_html.contains("og:video")
        || lower_html.contains("<video")
        || lower_html.contains(".m3u8")
        || lower_html.contains(".mp4")
        || has_known_adult_or_mirror_host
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
    state: State<'_, MediaEngineState>,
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

    let index_t0 = Instant::now();
    let resolve_single = single_only.unwrap_or(!is_collection_url);
    let use_native = state.is_native_enabled();
    logger::info(
        "index",
        None,
        format!(
            "INDEX start mode={} engine={} url={}",
            if resolve_single { "single" } else { "playlist" },
            if use_native { "native" } else { "yt-dlp" },
            logger::short_url(&url)
        ),
    );

    // Pure-Rust ThreadLink Native YouTube playlist & video indexing (~350-500ms, zero yt-dlp spawn!)
    if use_native {
        if !resolve_single {
            if let Some(pl_id) = extract_youtube_playlist_id(&url) {
                match state.native_yt.index_playlist(&pl_id, &url).await {
                    Ok(pl_res) => return Ok(pl_res),
                    Err(err) => {
                        logger::warn(
                            "native",
                            None,
                            format!("Native playlist index fallback to yt-dlp: {err}"),
                        );
                    }
                }
            }
        } else if let Some(vid_id) = extract_youtube_video_id(&url) {
            if let Ok(val) = state.native_yt.resolve_video_json(&vid_id).await {
                put_cached_probe(&state.probe_cache, &url, val.clone()).await;
                let main_title = strip_emojis_and_clean(
                    val.get("title").and_then(|v| v.as_str()).unwrap_or("YouTube Video"),
                    90,
                );
                let uploader = strip_emojis_and_clean(
                    val.get("uploader").and_then(|v| v.as_str()).unwrap_or(""),
                    60,
                );
                let duration_secs = val.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0) as u64;
                let thumbnail = extract_thumbnail(&val);
                let mut heights: Vec<u32> = Vec::new();
                if let Some(formats) = val.get("formats").and_then(|v| v.as_array()) {
                    for f in formats {
                        let vcodec = f.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
                        if vcodec == "none" {
                            continue;
                        }
                        if let Some(h) = f.get("height").and_then(|v| v.as_u64()) {
                            if h >= 144 {
                                let norm = normalize_height(h as u32);
                                if !heights.contains(&norm) {
                                    heights.push(norm);
                                }
                            }
                        }
                    }
                    heights.sort_by(|a, b| b.cmp(a));
                }
                if heights.is_empty() {
                    heights = vec![1080, 720, 480, 360];
                }
                return Ok(MediaIndexResult {
                    kind: "video".to_string(),
                    title: main_title.clone(),
                    uploader,
                    source_url: url.clone(),
                    available_heights: heights,
                    entries: vec![MediaEntry {
                        id: vid_id,
                        index: 1,
                        title: main_title,
                        url,
                        duration_secs,
                        thumbnail,
                    }],
                });
            }
        }
    }

    if resolve_single {
        if let Some(fast) = try_fast_resolve_single(&url).await {
            logger::ok(
                "index",
                None,
                format!(
                    "INDEX fast-resolved title=\"{}\" heights={:?} [+{}]",
                    fast.title,
                    fast.available_heights,
                    logger::fmt_elapsed(index_t0.elapsed())
                ),
            );
            return Ok(fast);
        }
    }

    let ytdlp = match resolve_binary(&app, "yt-dlp.exe").or_else(|| resolve_binary(&app, "yt-dlp")) {
        Some(p) => p,
        None => install_ytdlp(app.clone()).await?,
    };

    let root = if resolve_single {
        if let Some(cached) = get_cached_probe(&state.probe_cache, &url).await {
            logger::debug("index", None, "INDEX probe cache HIT");
            cached
        } else {
            let fetched = run_ytdlp_dump_json(&ytdlp, &url, true, 22)
                .await
                .map_err(|e| {
                    logger::error("index", None, format!("INDEX failed: {e}"));
                    format!("Could not index URL: {e}")
                })?;
            if fetched.get("entries").is_none() {
                put_cached_probe(&state.probe_cache, &url, fetched.clone()).await;
            }
            fetched
        }
    } else {
        run_ytdlp_dump_json(&ytdlp, &url, false, 22)
            .await
            .map_err(|e| {
                logger::error("index", None, format!("PLAYLIST index failed: {e}"));
                format!("Could not index URL: {e}")
            })?
    };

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
        let skipped = arr.len().saturating_sub(entries.len());
        logger::ok(
            "index",
            None,
            format!(
                "PLAYLIST indexed \"{main_title}\": {} playable entries ({} skipped deleted/private/empty) [+{}]",
                entries.len(),
                skipped,
                logger::fmt_elapsed(index_t0.elapsed())
            ),
        );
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
                let vcodec = f.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
                if vcodec == "none" {
                    continue;
                }
                if let Some(h) = f.get("height").and_then(|v| v.as_u64()) {
                    let h32 = h as u32;
                    if h32 >= 144 {
                        let norm = normalize_height(h32);
                        if !available_heights.contains(&norm) {
                            available_heights.push(norm);
                        }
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

        logger::ok(
            "index",
            None,
            format!(
                "VIDEO indexed \"{main_title}\" heights={:?} [+{}]",
                available_heights,
                logger::fmt_elapsed(index_t0.elapsed())
            ),
        );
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
    let cleaned = strip_emojis_and_clean(name, 72);
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() {
        "media".to_string()
    } else {
        trimmed.to_string()
    }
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
    match MediaFormatSpec::parse(quality) {
        MediaFormatSpec::Audio { ext: "opus", .. } => {
            "bestaudio[ext=webm]/bestaudio[acodec*=opus]/bestaudio/best".to_string()
        }
        MediaFormatSpec::Audio { ext: "ogg", .. } => {
            "bestaudio[ext=ogg]/bestaudio[ext=webm]/bestaudio/best".to_string()
        }
        MediaFormatSpec::Audio { .. } => "bestaudio[ext=m4a]/bestaudio/best".to_string(),
        MediaFormatSpec::Video { max_height: None, container } => {
            if has_ffmpeg {
                match container {
                    "webm" => "bestvideo[ext=webm]+bestaudio[ext=webm]/bestvideo+bestaudio/best".to_string(),
                    "mkv" => "bestvideo+bestaudio/best".to_string(),
                    _ => "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best".to_string(),
                }
            } else {
                "best".to_string()
            }
        }
        MediaFormatSpec::Video { max_height: Some(h), container } => {
            if has_ffmpeg {
                match container {
                    "webm" => format!(
                        "bestvideo[height<={h}][ext=webm]+bestaudio[ext=webm]/bestvideo[height<={h}]+bestaudio/best[height<={h}]/bestvideo+bestaudio/best"
                    ),
                    "mkv" => format!(
                        "bestvideo[height<={h}]+bestaudio/best[height<={h}]/bestvideo+bestaudio/best"
                    ),
                    _ => format!(
                        "bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<={h}]+bestaudio/best[height<={h}]/bestvideo+bestaudio/best"
                    ),
                }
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

fn extract_root_headers(root: &Value) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if let Some(obj) = root.get("http_headers").and_then(|v| v.as_object()) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                out.push((k.clone(), s.to_string()));
            }
        }
    }
    out
}

fn pick_direct_streams_from_cached_root(
    root: &Value,
    quality: &str,
    has_ffmpeg: bool,
) -> Option<Vec<ResolvedStream>> {
    let spec = MediaFormatSpec::parse(quality);
    let root_headers = extract_root_headers(root);

    // Only reuse requested_formats from a cached generic probe when asking for default best MP4.
    if spec == (MediaFormatSpec::Video { max_height: None, container: "mp4" }) {
        if let Some(req_fmts) = root.get("requested_formats").and_then(|v| v.as_array()) {
            let mut streams = Vec::new();
            for f in req_fmts {
                if let Some(s) = extract_stream_from_json(f, &root_headers) {
                    streams.push(s);
                }
            }
            if !streams.is_empty() && streams.len() <= 2 && streams.iter().all(is_direct_range_protocol) {
                return Some(streams);
            }
        }
    }

    let arr = root.get("formats").and_then(|v| v.as_array())?;
    let is_native_yt = root.get("_tl_native").and_then(|v| v.as_bool()).unwrap_or(false);
    // On native YouTube (VISIONOS), Opus/WebM (itag 251) is 100% 403-free and higher quality (~140-160k)
    // for all transcoded audio formats (mp3/flac/wav/ogg/opus), while M4A keeps native m4a (itag 140) for 0ms copy!
    let prefer_opus = matches!(
        spec,
        MediaFormatSpec::Audio { ext: "opus" | "ogg", .. }
            | MediaFormatSpec::Video { container: "webm", .. }
    ) || (is_native_yt
        && matches!(
            spec,
            MediaFormatSpec::Audio {
                ext: "mp3" | "flac" | "wav",
                ..
            }
        ));
    let prefer_webm = matches!(spec, MediaFormatSpec::Video { container: "webm", .. });
    let mut best_audio: Option<(f64, ResolvedStream)> = None;
    let mut direct_videos: Vec<(u32, bool, bool, f64, ResolvedStream)> = Vec::new();

    for f in arr {
        let Some(stream) = extract_stream_from_json(f, &root_headers) else {
            continue;
        };
        if !is_direct_range_protocol(&stream) {
            continue;
        }
        let vcodec = f.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
        let acodec = f.get("acodec").and_then(|v| v.as_str()).unwrap_or("none");
        let tbr = f.get("tbr").and_then(|v| v.as_f64()).unwrap_or(0.0);

        if vcodec == "none" && acodec != "none" {
            let bonus = if prefer_opus {
                if stream.ext == "opus" || stream.ext == "webm" || acodec.contains("opus") {
                    1000.0
                } else {
                    0.0
                }
            } else if stream.ext == "m4a" {
                1000.0
            } else {
                0.0
            };
            let score = tbr + bonus;
            if best_audio.as_ref().map(|(bs, _)| score > *bs).unwrap_or(true) {
                best_audio = Some((score, stream));
            }
            continue;
        }

        if vcodec != "none" {
            let h = f.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let has_audio = acodec != "none";
            let matches_pref_ext = if prefer_webm {
                stream.ext == "webm"
            } else {
                stream.ext == "mp4"
            };
            direct_videos.push((h, has_audio, matches_pref_ext, tbr, stream));
        }
    }

    if spec.is_audio() {
        if let Some((_, a)) = best_audio {
            return Some(vec![a]);
        }
        return None;
    }

    let max_h = match spec {
        MediaFormatSpec::Video { max_height: Some(h), .. } => h,
        _ => u32::MAX,
    };

    // Only pick direct HTTP streams when ffmpeg can mux video+audio OR stream already contains audio
    direct_videos.retain(|(_, has_audio, _, _, _)| has_ffmpeg || *has_audio);
    let cap_h = max_h.saturating_add(40);
    let mut candidates: Vec<_> = direct_videos
        .iter()
        .filter(|(h, _, _, _, _)| *h == 0 || *h <= cap_h)
        .collect();
    if candidates.is_empty() {
        candidates = direct_videos.iter().collect();
    }

    let chosen = candidates.into_iter().max_by(|a, b| {
        a.0.cmp(&b.0)
            .then(a.2.cmp(&b.2))
            .then(a.1.cmp(&b.1))
            .then(a.3.partial_cmp(&b.3).unwrap_or(std::cmp::Ordering::Equal))
    })?;

    if chosen.1 {
        Some(vec![chosen.4.clone()])
    } else if let Some((_, a)) = best_audio {
        Some(vec![chosen.4.clone(), a])
    } else {
        None
    }
}

async fn resolve_direct_streams(
    task_id: &str,
    ytdlp: Option<&str>,
    native_yt: &NativeYouTubeEngine,
    use_native: bool,
    url: &str,
    quality: &str,
    has_ffmpeg: bool,
    probe_cache: &Arc<Mutex<HashMap<String, (Instant, Value)>>>,
    referrer: Option<&str>,
) -> DirectResolveOutcome {
    let t0 = Instant::now();
    let lower_url = url.to_ascii_lowercase();
    let base_url = lower_url.split('?').next().unwrap_or("");
    if base_url.ends_with(".m3u8") || lower_url.contains(".m3u8?") {
        // HLS playlists cannot use direct byte-range splitting; skip 20s dump-json and start HLS engine immediately
        logger::info(
            "media",
            Some(task_id),
            "resolve_direct_streams: HLS .m3u8 detected -> skipping direct range split, using yt-dlp HLS engine",
        );
        return DirectResolveOutcome::Fallback;
    }
    let is_direct_audio = ["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac"]
        .iter()
        .any(|ext| base_url.ends_with(&format!(".{ext}")));
    let is_direct_video = base_url.ends_with(".mp4")
        || base_url.ends_with(".m4v")
        || base_url.ends_with(".webm");
    let direct_ext = base_url.rsplit('.').next().unwrap_or("mp4");
    let can_handle_direct = if is_direct_video {
        has_ffmpeg || (quality != "mp3" && quality != "m4a")
    } else if is_direct_audio {
        has_ffmpeg || quality == direct_ext || quality == "best" || quality.is_empty()
    } else {
        false
    };
    let mut headers = Vec::new();
    if let Some(ref_url) = referrer.filter(|r| !r.trim().is_empty()) {
        headers.push(("Referer".to_string(), ref_url.trim().to_string()));
        if let Some(orig) = origin_from_referrer(ref_url) {
            headers.push(("Origin".to_string(), orig));
        }
    }
    let protocol = if lower_url.starts_with("http://") {
        "http".to_string()
    } else {
        "https".to_string()
    };

    if can_handle_direct {
        logger::info(
            "media",
            Some(task_id),
            format!("resolve_direct_streams: direct .{direct_ext} URL bypass (0ms)"),
        );
        return DirectResolveOutcome::Streams(vec![ResolvedStream {
            url: url.to_string(),
            ext: direct_ext.to_string(),
            filesize: 0,
            headers,
            protocol,
        }]);
    }

    // Fast Content-Type check for extensionless direct media URLs (e.g. Google/CDN signed /download?c= links)
    let is_known_webpage_extractor = [
        "youtube.com", "youtu.be", "vimeo.com", "dailymotion.com", "dai.ly",
        "twitch.tv", "tiktok.com", "soundcloud.com", "instagram.com", "facebook.com",
        "fb.watch", "twitter.com", "x.com", "reddit.com", "pornhub.", "xvideos",
        "xnxx", "xhamster", "redtube.", "youporn.", "spankbang.", "eporner.",
        "bilibili.com", "rumble.com", "kick.com",
    ]
    .iter()
    .any(|d| lower_url.contains(d));
    if !is_known_webpage_extractor && !base_url.ends_with(".mpd") {
        let ct_t0 = Instant::now();
        logger::debug(
            "media",
            Some(task_id),
            "WAITING extensionless Content-Type probe (timeout 5s)...",
        );
        if let Ok(probe_client) = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()
        {
            let hdrs = build_header_map(&headers);
            if let Ok(resp) = probe_client
                .get(url)
                .headers(hdrs)
                .header(reqwest::header::RANGE, "bytes=0-0")
                .send()
                .await
            {
                if resp.status().is_success() || resp.status().as_u16() == 206 {
                    let ct = resp
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .split(';')
                        .next()
                        .unwrap_or("")
                        .trim()
                        .to_ascii_lowercase();
                    if ct.starts_with("video/") || ct.starts_with("audio/") {
                        let mapped_ext = match ct.as_str() {
                            "audio/mpeg" | "audio/mp3" => "mp3",
                            "audio/mp4" | "audio/m4a" | "audio/x-m4a" => "m4a",
                            "audio/wav" | "audio/wave" | "audio/x-wav" => "wav",
                            "audio/ogg" => "ogg",
                            "audio/aac" => "aac",
                            "audio/flac" => "flac",
                            "video/webm" | "audio/webm" => "webm",
                            _ => "mp4",
                        };
                        if has_ffmpeg || (quality != "mp3" && quality != "m4a") || quality == mapped_ext {
                            logger::info(
                                "media",
                                Some(task_id),
                                format!(
                                    "resolve_direct_streams: direct Content-Type={ct} (.{mapped_ext}) [+{}]",
                                    logger::fmt_elapsed(ct_t0.elapsed())
                                ),
                            );
                            return DirectResolveOutcome::Streams(vec![ResolvedStream {
                                url: url.to_string(),
                                ext: mapped_ext.to_string(),
                                filesize: 0,
                                headers,
                                protocol,
                            }]);
                        }
                    }
                }
            }
        }
    }

    if let Some(cached_root) = get_cached_probe(probe_cache, url).await {
        if let Some(cached_streams) = pick_direct_streams_from_cached_root(&cached_root, quality, has_ffmpeg) {
            logger::info(
                "media",
                Some(task_id),
                format!(
                    "resolve_direct_streams: probe cache HIT ({} stream(s)) [+{}]",
                    cached_streams.len(),
                    logger::fmt_elapsed(t0.elapsed())
                ),
            );
            return DirectResolveOutcome::Streams(cached_streams);
        }
    }

    // Pure-Rust ThreadLink Native YouTube resolver (~300ms, zero Python spawn, zero 403!)
    if use_native {
        if let Some(vid_id) = extract_youtube_video_id(url) {
            match native_yt.resolve_video_json(&vid_id).await {
                Ok(root) => {
                    put_cached_probe(probe_cache, url, root.clone()).await;
                    if let Some(streams) =
                        pick_direct_streams_from_cached_root(&root, quality, has_ffmpeg)
                    {
                        let exts: Vec<&str> = streams.iter().map(|s| s.ext.as_str()).collect();
                        logger::ok(
                            "native",
                            Some(task_id),
                            format!(
                                "Native YouTube resolved {} direct stream(s) {exts:?} [+{}]",
                                streams.len(),
                                logger::fmt_elapsed(t0.elapsed())
                            ),
                        );
                        return DirectResolveOutcome::Streams(streams);
                    }
                }
                Err(err) => {
                    if err.contains("UNPLAYABLE") || err.contains("ERROR:") || is_permanent_unavailable_error(&err) {
                        logger::warn(
                            "native",
                            Some(task_id),
                            format!("Native YouTube playability notice ({err}) -> checking fallback"),
                        );
                    } else {
                        logger::warn(
                            "native",
                            Some(task_id),
                            format!("Native YouTube resolve failed ({err}) -> falling back to yt-dlp"),
                        );
                    }
                }
            }
        }
    }

    let Some(ytdlp) = ytdlp else {
        return DirectResolveOutcome::Fallback;
    };

    let selector = format_selector_for_quality(quality, has_ffmpeg);
    let is_yt = lower_url.contains("youtube.com") || lower_url.contains("youtu.be");
    let mut cmd_args = vec![
        "--dump-single-json".to_string(),
        "--no-warnings".to_string(),
        "--no-playlist".to_string(),
        "--socket-timeout".to_string(),
        "8".to_string(),
    ];
    if is_yt {
        cmd_args.push("--force-ipv4".to_string());
    } else {
        cmd_args.push("--impersonate".to_string());
        cmd_args.push("chrome".to_string());
    }
    if let Some(ref_url) = referrer.filter(|r| !r.trim().is_empty()) {
        cmd_args.push("--referer".to_string());
        cmd_args.push(ref_url.trim().to_string());
        if let Some(orig) = origin_from_referrer(ref_url) {
            cmd_args.push("--add-header".to_string());
            cmd_args.push(format!("Origin:{orig}"));
        }
    }
    cmd_args.push("-f".to_string());
    cmd_args.push(selector.clone());
    cmd_args.push(url.to_string());

    logger::info(
        "media",
        Some(task_id),
        format!(
            "WAITING yt-dlp stream resolver (-f \"{selector}\", timeout 20s)..."
        ),
    );
    let mut cmd = Command::new(ytdlp);
    cmd.args(&cmd_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8:replace");

    #[cfg(target_os = "windows")]
    cmd.creation_flags(BG_SUBPROCESS_FLAGS);

    let out = match tokio::time::timeout(std::time::Duration::from_secs(20), cmd.output()).await {
        Ok(Ok(o)) => o,
        Ok(Err(e)) => {
            logger::warn(
                "media",
                Some(task_id),
                format!("yt-dlp stream resolver spawn failed: {e}"),
            );
            return DirectResolveOutcome::Fallback;
        }
        Err(_) => {
            logger::warn(
                "media",
                Some(task_id),
                format!(
                    "yt-dlp stream resolver TIMED OUT after {} -> falling back to yt-dlp download",
                    logger::fmt_elapsed(t0.elapsed())
                ),
            );
            return DirectResolveOutcome::Fallback;
        }
    };
    if !out.status.success() {
        let err_s = clean_ytdlp_error(&String::from_utf8_lossy(&out.stderr));
        if is_permanent_unavailable_error(&err_s) {
            logger::error(
                "media",
                Some(task_id),
                format!(
                    "Permanent video unavailable error [+{}] -> failing fast without duplicate yt-dlp retry: {err_s}",
                    logger::fmt_elapsed(t0.elapsed())
                ),
            );
            return DirectResolveOutcome::PermanentError(err_s);
        }
        logger::warn(
            "media",
            Some(task_id),
            format!(
                "yt-dlp stream resolver exited {:?} ({}) [+{}] -> falling back to yt-dlp download",
                out.status.code(),
                if err_s.is_empty() { "no stderr" } else { &err_s },
                logger::fmt_elapsed(t0.elapsed())
            ),
        );
        return DirectResolveOutcome::Fallback;
    }

    let stdout = String::from_utf8_lossy(&out.stdout);
    let Some(json_line) = stdout.lines().find(|l| l.trim_start().starts_with('{')) else {
        return DirectResolveOutcome::Fallback;
    };
    let Ok(root) = serde_json::from_str::<Value>(json_line) else {
        return DirectResolveOutcome::Fallback;
    };
    // Cache full metadata JSON so resumes/retries or subsequent quality picks hit in 0ms
    put_cached_probe(probe_cache, url, root.clone()).await;

    let root_headers = extract_root_headers(&root);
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
        logger::info(
            "media",
            Some(task_id),
            format!(
                "resolve_direct_streams: got {} stream(s) [+{}] -> falling back to yt-dlp",
                streams.len(),
                logger::fmt_elapsed(t0.elapsed())
            ),
        );
        return DirectResolveOutcome::Fallback;
    }
    if !streams.iter().all(is_direct_range_protocol) {
        let protos: Vec<&str> = streams.iter().map(|s| s.protocol.as_str()).collect();
        logger::info(
            "media",
            Some(task_id),
            format!(
                "resolve_direct_streams: non-range protocol(s) {protos:?} [+{}] -> falling back to yt-dlp",
                logger::fmt_elapsed(t0.elapsed())
            ),
        );
        return DirectResolveOutcome::Fallback;
    }
    let exts: Vec<&str> = streams.iter().map(|s| s.ext.as_str()).collect();
    logger::ok(
        "media",
        Some(task_id),
        format!(
            "resolve_direct_streams: resolved {} direct stream(s) {exts:?} [+{}]",
            streams.len(),
            logger::fmt_elapsed(t0.elapsed())
        ),
    );
    DirectResolveOutcome::Streams(streams)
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
    limiter: BandwidthLimiter,
    url: String,
    headers: Vec<(String, String)>,
    part_path: PathBuf,
    start: u64,
    end: u64,
    cancel_flag: Arc<AtomicBool>,
    abort_flag: Arc<AtomicBool>,
    total_acc: Arc<AtomicU64>,
    seg_acc: Arc<AtomicU64>,
    seg_state: Arc<AtomicU8>,
    task_id: String,
    seg_label: String,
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
        seg_state.store(M_SEG_DONE, Ordering::Relaxed);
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
        if abort_flag.load(Ordering::Relaxed) {
            seg_state.store(M_SEG_FAILED, Ordering::Relaxed);
            return Err("Aborted after sibling HTTP error".to_string());
        }
        let sub_end = (cursor + SUB_CHUNK_BYTES - 1).min(end);
        let range_val = format!("bytes={cursor}-{sub_end}");

        let mut attempt = 0u8;
        loop {
            if cancel_flag.load(Ordering::Relaxed) {
                return Err("Stopped".to_string());
            }
            if abort_flag.load(Ordering::Relaxed) {
                seg_state.store(M_SEG_FAILED, Ordering::Relaxed);
                return Err("Aborted after sibling HTTP error".to_string());
            }
            seg_state.store(M_SEG_WAITING_HTTP, Ordering::Relaxed);
            let req_res = client
                .get(&url)
                .headers(hdrs.clone())
                .header(reqwest::header::RANGE, &range_val)
                .send()
                .await;

            match req_res {
                Ok(mut resp) if resp.status().is_success() || resp.status().as_u16() == 206 => {
                    seg_state.store(M_SEG_STREAMING, Ordering::Relaxed);
                    let mut got_this_req = 0u64;
                    let mut stream_err: Option<String> = None;
                    while let Some(chunk_res) = resp.chunk().await.transpose() {
                        if cancel_flag.load(Ordering::Relaxed) {
                            return Err("Stopped".to_string());
                        }
                        if abort_flag.load(Ordering::Relaxed) {
                            seg_state.store(M_SEG_FAILED, Ordering::Relaxed);
                            return Err("Aborted after sibling HTTP error".to_string());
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
                                limiter.consume(take).await;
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
                    logger::warn(
                        "media",
                        Some(&task_id),
                        format!(
                            "{seg_label} chunk incomplete (attempt {attempt}/3): {}",
                            stream_err.as_deref().unwrap_or("short read")
                        ),
                    );
                    if attempt >= 3 {
                        seg_state.store(M_SEG_FAILED, Ordering::Relaxed);
                        return Err(stream_err.unwrap_or_else(|| "Incomplete range chunk".to_string()));
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(200 * attempt as u64)).await;
                }
                Ok(resp) => {
                    let st = resp.status();
                    let code = st.as_u16();
                    // Fail fast on non-retryable auth/forbidden/gone errors so we never hammer CDNs or waste 3s
                    if matches!(code, 401 | 403 | 404 | 410) {
                        seg_state.store(M_SEG_FAILED, Ordering::Relaxed);
                        if !abort_flag.swap(true, Ordering::Relaxed) {
                            logger::warn(
                                "media",
                                Some(&task_id),
                                format!("{seg_label} HTTP {st} -> failing fast & aborting sibling segments"),
                            );
                        }
                        return Err(format!("HTTP {st}"));
                    }
                    attempt += 1;
                    logger::warn(
                        "media",
                        Some(&task_id),
                        format!("{seg_label} HTTP {st} (attempt {attempt}/3)"),
                    );
                    if attempt >= 3 {
                        seg_state.store(M_SEG_FAILED, Ordering::Relaxed);
                        return Err(format!("HTTP {st}"));
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(250 * attempt as u64)).await;
                }
                Err(e) => {
                    attempt += 1;
                    logger::warn(
                        "media",
                        Some(&task_id),
                        format!("{seg_label} network error (attempt {attempt}/3): {e}"),
                    );
                    if attempt >= 3 {
                        seg_state.store(M_SEG_FAILED, Ordering::Relaxed);
                        return Err(format!("Network error: {e}"));
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(250 * attempt as u64)).await;
                }
            }
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("Part flush error: {e}"))?;
    seg_state.store(M_SEG_DONE, Ordering::Relaxed);
    Ok(())
}

async fn download_whole_stream_to_file(
    client: reqwest::Client,
    limiter: BandwidthLimiter,
    stream: ResolvedStream,
    out_path: PathBuf,
    known_size: u64,
    supports_range: bool,
    cancel_flag: Arc<AtomicBool>,
    abort_flag: Arc<AtomicBool>,
    total_acc: Arc<AtomicU64>,
    task_id: String,
) -> Result<(), String> {
    if supports_range && known_size > 0 {
        let dummy_seg = Arc::new(AtomicU64::new(0));
        let dummy_state = Arc::new(AtomicU8::new(M_SEG_WAITING_HTTP));
        return download_range_to_part(
            client,
            limiter,
            stream.url,
            stream.headers,
            out_path,
            0,
            known_size - 1,
            cancel_flag,
            abort_flag,
            total_acc,
            dummy_seg,
            dummy_state,
            task_id,
            "audio".to_string(),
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
        limiter.consume(chunk.len()).await;
    }
    file.flush().await.map_err(|e| format!("Flush error: {e}"))?;
    Ok(())
}

async fn combine_part_files(part_paths: &[PathBuf], combined_path: &Path) -> Result<(), String> {
    if part_paths.len() == 1 {
        let _ = tokio::fs::remove_file(combined_path).await;
        if tokio::fs::rename(&part_paths[0], combined_path).await.is_ok() {
            return Ok(());
        }
    }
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

async fn run_ffmpeg_cmd(
    ffmpeg_sem: &Semaphore,
    task_id: &str,
    label: &str,
    ffmpeg: &str,
    args: &[&str],
) -> bool {
    let _permit = match ffmpeg_sem.acquire().await {
        Ok(p) => p,
        Err(_) => return false,
    };
    let t0 = Instant::now();
    logger::info("ffmpeg", Some(task_id), format!("WAITING ffmpeg ({label})..."));
    let mut cmd = Command::new(ffmpeg);
    // Cap FFmpeg worker threads to 2 and run at IDLE priority so CPU stays cool & responsive
    cmd.args(["-threads", "2"])
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(FFMPEG_LOW_CPU_FLAGS);
    match cmd.output().await {
        Ok(out) if out.status.success() => {
            logger::ok(
                "ffmpeg",
                Some(task_id),
                format!("ffmpeg ({label}) OK [+{}]", logger::fmt_elapsed(t0.elapsed())),
            );
            true
        }
        Ok(out) => {
            let err_tail = String::from_utf8_lossy(&out.stderr)
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("unknown error")
                .trim()
                .to_string();
            logger::warn(
                "ffmpeg",
                Some(task_id),
                format!(
                    "ffmpeg ({label}) FAILED (exit {:?}) [+{}]: {err_tail}",
                    out.status.code(),
                    logger::fmt_elapsed(t0.elapsed())
                ),
            );
            false
        }
        Err(e) => {
            logger::error("ffmpeg", Some(task_id), format!("ffmpeg ({label}) spawn error: {e}"));
            false
        }
    }
}

async fn try_multithreaded_media_download(
    app: &AppHandle,
    limiter: &BandwidthLimiter,
    ffmpeg_sem: &Semaphore,
    native_yt: &NativeYouTubeEngine,
    use_native: bool,
    ytdlp: Option<&str>,
    ffmpeg: Option<&str>,
    task_id: &str,
    url: &str,
    quality: &str,
    temp_dir: &Path,
    expected_path: &str,
    num_threads: usize,
    cancel_flag: Arc<AtomicBool>,
    probe_cache: &Arc<Mutex<HashMap<String, (Instant, Value)>>>,
    referrer: Option<&str>,
) -> Result<bool, String> {
    let mt_t0 = Instant::now();
    let spec = MediaFormatSpec::parse(quality);
    let streams = match resolve_direct_streams(
        task_id,
        ytdlp,
        native_yt,
        use_native,
        url,
        quality,
        ffmpeg.is_some(),
        probe_cache,
        referrer,
    )
    .await
    {
        DirectResolveOutcome::Streams(s) => s,
        DirectResolveOutcome::Fallback => return Ok(false), // Fallback to yt-dlp
        DirectResolveOutcome::PermanentError(msg) => return Err(format!("PERMANENT:{msg}")),
    };

    let needs_ffmpeg = streams.len() == 2
        || (spec.is_audio() && streams[0].ext != spec.output_ext())
        || (!spec.is_audio() && streams[0].ext != spec.output_ext());
    if needs_ffmpeg && ffmpeg.is_none() {
        logger::warn(
            "media",
            Some(task_id),
            "FFmpeg missing for mux/format conversion -> falling back to yt-dlp",
        );
        return Ok(false);
    }

    let is_googlevideo = streams[0].url.to_ascii_lowercase().contains("googlevideo.com");
    let mut client_builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .connect_timeout(std::time::Duration::from_secs(15))
        .tcp_nodelay(true);
    if is_googlevideo {
        // Match yt-dlp --force-ipv4 signed `ip=` parameter so dual-stack hosts never get HTTP 403
        client_builder = client_builder
            .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED));
    }
    let client = client_builder.build().map_err(|e| e.to_string())?;

    let probe_t0 = Instant::now();
    // Skip redundant Range bytes=0-0 probe on googlevideo.com when yt-dlp already gave exact filesize
    // (cuts googlevideo burst hits in half and saves 100-250ms per track).
    let (primary_total, primary_ranges) =
        if is_googlevideo && streams[0].filesize >= 512 * 1024 {
            (streams[0].filesize, true)
        } else {
            logger::debug("media", Some(task_id), "WAITING primary stream Range probe...");
            probe_stream_range(&client, &streams[0]).await
        };
    if !primary_ranges || primary_total < 512 * 1024 {
        logger::info(
            "media",
            Some(task_id),
            format!(
                "Primary stream range probe: size={} ranges={primary_ranges} [+{}] -> falling back to yt-dlp",
                logger::fmt_bytes(primary_total),
                logger::fmt_elapsed(probe_t0.elapsed())
            ),
        );
        return Ok(false); // Fallback to yt-dlp for tiny/non-ranged streams
    }

    let (audio_total, audio_ranges) = if streams.len() == 2 {
        if is_googlevideo && streams[1].filesize > 0 {
            (streams[1].filesize, true)
        } else {
            probe_stream_range(&client, &streams[1]).await
        }
    } else {
        (0, false)
    };

    let grand_total = primary_total.saturating_add(audio_total);
    // Adaptive connection count: avoid hammering googlevideo.com with 8 parallel connections
    // on tiny 4-6 MB audio files (which triggers HTTP 403 Forbidden rate limiting).
    let effective_threads: usize = if is_googlevideo {
        if primary_total < 10 * 1024 * 1024 {
            1
        } else {
            num_threads.min(4)
        }
    } else if primary_total < 4 * 1024 * 1024 {
        num_threads.min(2)
    } else if primary_total < 16 * 1024 * 1024 {
        num_threads.min(4)
    } else {
        num_threads
    }
    .max(1);

    logger::info(
        "media",
        Some(task_id),
        format!(
            "MODE direct multi-threaded ({}x, req={}x) primary={} audio={} total={} [probe +{}]",
            effective_threads,
            num_threads,
            logger::fmt_bytes(primary_total),
            logger::fmt_bytes(audio_total),
            logger::fmt_bytes(grand_total),
            logger::fmt_elapsed(probe_t0.elapsed())
        ),
    );

    let abort_flag = Arc::new(AtomicBool::new(false));
    let downloaded_total = Arc::new(AtomicU64::new(0));
    let segment_done: Vec<Arc<AtomicU64>> = (0..effective_threads)
        .map(|_| Arc::new(AtomicU64::new(0)))
        .collect();
    let segment_state: Vec<Arc<AtomicU8>> = (0..effective_threads)
        .map(|_| Arc::new(AtomicU8::new(M_SEG_WAITING_HTTP)))
        .collect();
    let mut segment_lengths = Vec::with_capacity(effective_threads);
    let mut part_paths = Vec::with_capacity(effective_threads);
    let mut handles = Vec::with_capacity(effective_threads);

    let seg_size = primary_total / effective_threads as u64;
    for i in 0..effective_threads {
        let start = i as u64 * seg_size;
        let end = if i == effective_threads - 1 {
            primary_total - 1
        } else {
            (i as u64 + 1) * seg_size - 1
        };
        segment_lengths.push(end - start + 1);
        let p_path = temp_dir.join(format!("p{i}.part"));
        part_paths.push(p_path.clone());

        let c = client.clone();
        let lim = limiter.clone();
        let u = streams[0].url.clone();
        let h = streams[0].headers.clone();
        let cf = cancel_flag.clone();
        let af = abort_flag.clone();
        let ta = downloaded_total.clone();
        let sa = segment_done[i].clone();
        let st = segment_state[i].clone();
        let tid_c = task_id.to_string();

        handles.push(tokio::spawn(async move {
            download_range_to_part(c, lim, u, h, p_path, start, end, cf, af, ta, sa, st, tid_c, format!("seg#{i}")).await
        }));
    }

    let audio_tmp_path = if streams.len() == 2 {
        Some(temp_dir.join(format!("audio.{}", streams[1].ext)))
    } else {
        None
    };

    let audio_handle = if let Some(ref a_path) = audio_tmp_path {
        let c = client.clone();
        let lim = limiter.clone();
        let s = streams[1].clone();
        let p = a_path.clone();
        let cf = cancel_flag.clone();
        let af = abort_flag.clone();
        let ta = downloaded_total.clone();
        let tid_c = task_id.to_string();
        Some(tokio::spawn(async move {
            download_whole_stream_to_file(c, lim, s, p, audio_total, audio_ranges, cf, af, ta, tid_c).await
        }))
    } else {
        None
    };

    let mut last_bytes = 0u64;
    let mut last_tick = Instant::now();
    let mut last_progress_log = Instant::now();
    let mut last_nonzero_at = Instant::now();
    let mut last_stall_log = Instant::now()
        .checked_sub(std::time::Duration::from_secs(10))
        .unwrap_or_else(Instant::now);

    loop {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;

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

        if delta > 0 {
            last_nonzero_at = Instant::now();
        }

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

        let stall_secs = last_nonzero_at.elapsed().as_secs_f64();
        if !(primary_done && audio_done) && stall_secs >= 3.0 && last_stall_log.elapsed().as_secs() >= 3 {
            last_stall_log = Instant::now();
            let mut waiting: Vec<String> = segment_state
                .iter()
                .enumerate()
                .filter_map(|(idx, st)| {
                    let s = st.load(Ordering::Relaxed);
                    if s == M_SEG_DONE {
                        return None;
                    }
                    let st_label = match s {
                        M_SEG_WAITING_HTTP => "waiting HTTP",
                        M_SEG_STREAMING => "streaming",
                        M_SEG_FAILED => "failed",
                        _ => "busy",
                    };
                    Some(format!("seg#{idx}({}% {st_label})", seg_pcts[idx]))
                })
                .collect();
            if !audio_done {
                waiting.push("audio(downloading)".to_string());
            }
            logger::warn(
                "media",
                Some(task_id),
                format!(
                    "STALLED {:.1}s (0 B/s) — waiting on: {}",
                    stall_secs,
                    if waiting.is_empty() {
                        "worker finish".to_string()
                    } else {
                        waiting.join(", ")
                    }
                ),
            );
        } else if last_progress_log.elapsed().as_secs() >= 2 && !(primary_done && audio_done) {
            last_progress_log = Instant::now();
            let pct = if grand_total > 0 {
                ((done_now * 100) / grand_total).min(100)
            } else {
                0
            };
            logger::info(
                "media",
                Some(task_id),
                format!(
                    "PROGRESS {}% ({}/{}) @ {} | segs={:?}",
                    pct,
                    logger::fmt_bytes(done_now),
                    logger::fmt_bytes(grand_total),
                    logger::fmt_speed(speed_bps),
                    seg_pcts
                ),
            );
        }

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
    for (idx, h) in handles.into_iter().enumerate() {
        match h.await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                logger::warn("media", Some(task_id), format!("Worker seg#{idx} failed: {e}"));
                worker_failed = true;
            }
            Err(e) => {
                logger::error("media", Some(task_id), format!("Worker seg#{idx} panicked: {e}"));
                worker_failed = true;
            }
        }
    }
    if let Some(ah) = audio_handle {
        match ah.await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                logger::warn("media", Some(task_id), format!("Audio stream worker failed: {e}"));
                worker_failed = true;
            }
            Err(e) => {
                logger::error("media", Some(task_id), format!("Audio stream worker panicked: {e}"));
                worker_failed = true;
            }
        }
    }

    if cancel_flag.load(Ordering::Relaxed) {
        return Err("Stopped".to_string());
    }

    if worker_failed {
        logger::warn(
            "media",
            Some(task_id),
            "Direct multi-threaded worker failed -> cleaning partial segments and falling back to yt-dlp",
        );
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
            segment_progress: vec![100; effective_threads],
            error: None,
        },
    );

    // Phase 3: Combine all p{i}.part segments and mux inside temp_dir before atomic move to destination
    let combine_t0 = Instant::now();
    logger::info(
        "media",
        Some(task_id),
        format!("COMBINE {} parts -> primary.{} ({})", part_paths.len(), streams[0].ext, logger::fmt_bytes(primary_total)),
    );
    let primary_combined = temp_dir.join(format!("primary.{}", streams[0].ext));
    if let Err(err) = combine_part_files(&part_paths, &primary_combined).await {
        logger::warn("media", Some(task_id), format!("COMBINE failed: {err} -> falling back to yt-dlp"));
        let _ = tokio::fs::remove_file(&primary_combined).await;
        if let Some(ref a_path) = audio_tmp_path {
            let _ = tokio::fs::remove_file(a_path).await;
        }
        return Ok(false);
    }
    logger::debug(
        "media",
        Some(task_id),
        format!("COMBINE OK [+{}]", logger::fmt_elapsed(combine_t0.elapsed())),
    );

    let out_ext = Path::new(expected_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp4");
    let staged_final = temp_dir.join(format!("final.{out_ext}"));
    let staged_str = staged_final.to_string_lossy().to_string();

    let final_ok = if let (Some(ref a_path), Some(ff)) = (&audio_tmp_path, ffmpeg) {
        let p_str = primary_combined.to_string_lossy().to_string();
        let a_str = a_path.to_string_lossy().to_string();
        match spec {
            MediaFormatSpec::Video { container: "mkv", .. } => {
                // MKV natively holds H.264/VP9/AV1 + AAC/Opus with instant lossless stream copy
                run_ffmpeg_cmd(
                    ffmpeg_sem,
                    task_id,
                    "mux mkv -c copy",
                    ff,
                    &["-y", "-i", &p_str, "-i", &a_str, "-c", "copy", &staged_str],
                )
                .await
            }
            MediaFormatSpec::Video { container: "webm", .. } => {
                let copied = run_ffmpeg_cmd(
                    ffmpeg_sem,
                    task_id,
                    "mux webm -c copy",
                    ff,
                    &["-y", "-i", &p_str, "-i", &a_str, "-c", "copy", &staged_str],
                )
                .await;
                if copied {
                    true
                } else {
                    run_ffmpeg_cmd(
                        ffmpeg_sem,
                        task_id,
                        "convert webm (vp9+opus)",
                        ff,
                        &[
                            "-y", "-i", &p_str, "-i", &a_str,
                            "-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-cpu-used", "4", "-row-mt", "1",
                            "-c:a", "libopus", "-b:a", "160k",
                            &staged_str,
                        ],
                    )
                    .await
                }
            }
            _ => {
                let copied = run_ffmpeg_cmd(
                    ffmpeg_sem,
                    task_id,
                    "mux mp4 -c copy",
                    ff,
                    &[
                        "-y", "-i", &p_str, "-i", &a_str,
                        "-c", "copy", "-movflags", "+faststart",
                        &staged_str,
                    ],
                )
                .await;
                if copied {
                    true
                } else {
                    let aac_mux = run_ffmpeg_cmd(
                        ffmpeg_sem,
                        task_id,
                        "mux mp4 -c:v copy -c:a aac",
                        ff,
                        &[
                            "-y", "-i", &p_str, "-i", &a_str,
                            "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
                            "-movflags", "+faststart",
                            &staged_str,
                        ],
                    )
                    .await;
                    if aac_mux {
                        true
                    } else {
                        run_ffmpeg_cmd(
                            ffmpeg_sem,
                            task_id,
                            "convert mp4 (h264+aac)",
                            ff,
                            &[
                                "-y", "-i", &p_str, "-i", &a_str,
                                "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                                "-c:a", "aac", "-b:a", "192k",
                                "-movflags", "+faststart",
                                &staged_str,
                            ],
                        )
                        .await
                    }
                }
            }
        }
    } else if streams[0].ext == out_ext {
        // Native exact format match -> instant zero-transcode rename!
        let _ = tokio::fs::remove_file(&staged_final).await;
        tokio::fs::rename(&primary_combined, &staged_final)
            .await
            .is_ok()
    } else if let MediaFormatSpec::Audio { ext, bitrate_kbps } = spec {
        if let Some(ff) = ffmpeg {
            let p_str = primary_combined.to_string_lossy().to_string();
            match ext {
                "mp3" => {
                    if let Some(br) = bitrate_kbps {
                        let br_arg = format!("{br}k");
                        run_ffmpeg_cmd(
                            ffmpeg_sem,
                            task_id,
                            "convert mp3 (cbr)",
                            ff,
                            &[
                                "-y", "-i", &p_str, "-vn",
                                "-c:a", "libmp3lame", "-b:a", &br_arg, "-compression_level", "5",
                                &staged_str,
                            ],
                        )
                        .await
                    } else {
                        run_ffmpeg_cmd(
                            ffmpeg_sem,
                            task_id,
                            "convert mp3 (fast vbr)",
                            ff,
                            &[
                                "-y", "-i", &p_str, "-vn",
                                "-c:a", "libmp3lame", "-q:a", "2", "-compression_level", "7",
                                &staged_str,
                            ],
                        )
                        .await
                    }
                }
                "m4a" => {
                    run_ffmpeg_cmd(
                        ffmpeg_sem,
                        task_id,
                        "convert m4a (aac)",
                        ff,
                        &["-y", "-i", &p_str, "-vn", "-c:a", "aac", "-b:a", "192k", &staged_str],
                    )
                    .await
                }
                "opus" => {
                    let copied = run_ffmpeg_cmd(
                        ffmpeg_sem,
                        task_id,
                        "extract opus (copy)",
                        ff,
                        &["-y", "-i", &p_str, "-vn", "-c:a", "copy", &staged_str],
                    )
                    .await;
                    if copied {
                        true
                    } else {
                        run_ffmpeg_cmd(
                            ffmpeg_sem,
                            task_id,
                            "convert opus",
                            ff,
                            &["-y", "-i", &p_str, "-vn", "-c:a", "libopus", "-b:a", "160k", &staged_str],
                        )
                        .await
                    }
                }
                "flac" => {
                    run_ffmpeg_cmd(
                        ffmpeg_sem,
                        task_id,
                        "convert flac (lossless)",
                        ff,
                        &["-y", "-i", &p_str, "-vn", "-c:a", "flac", "-compression_level", "5", &staged_str],
                    )
                    .await
                }
                "wav" => {
                    run_ffmpeg_cmd(
                        ffmpeg_sem,
                        task_id,
                        "convert wav (pcm)",
                        ff,
                        &["-y", "-i", &p_str, "-vn", "-c:a", "pcm_s16le", &staged_str],
                    )
                    .await
                }
                "ogg" => {
                    run_ffmpeg_cmd(
                        ffmpeg_sem,
                        task_id,
                        "convert ogg (vorbis)",
                        ff,
                        &["-y", "-i", &p_str, "-vn", "-c:a", "libvorbis", "-q:a", "6", &staged_str],
                    )
                    .await
                }
                _ => false,
            }
        } else {
            false
        }
    } else if let Some(ff) = ffmpeg {
        let p_str = primary_combined.to_string_lossy().to_string();
        match out_ext {
            "mkv" => {
                run_ffmpeg_cmd(
                    ffmpeg_sem,
                    task_id,
                    "remux mkv",
                    ff,
                    &["-y", "-i", &p_str, "-c", "copy", &staged_str],
                )
                .await
            }
            "webm" => {
                let copied = run_ffmpeg_cmd(
                    ffmpeg_sem,
                    task_id,
                    "remux webm",
                    ff,
                    &["-y", "-i", &p_str, "-c", "copy", &staged_str],
                )
                .await;
                if copied {
                    true
                } else {
                    run_ffmpeg_cmd(
                        ffmpeg_sem,
                        task_id,
                        "convert webm",
                        ff,
                        &[
                            "-y", "-i", &p_str,
                            "-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-cpu-used", "4", "-row-mt", "1",
                            "-c:a", "libopus", "-b:a", "160k",
                            &staged_str,
                        ],
                    )
                    .await
                }
            }
            _ => {
                let copied = run_ffmpeg_cmd(
                    ffmpeg_sem,
                    task_id,
                    "remux mp4",
                    ff,
                    &["-y", "-i", &p_str, "-c", "copy", "-movflags", "+faststart", &staged_str],
                )
                .await;
                if copied {
                    true
                } else {
                    run_ffmpeg_cmd(
                        ffmpeg_sem,
                        task_id,
                        "convert mp4",
                        ff,
                        &[
                            "-y", "-i", &p_str,
                            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                            "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
                            &staged_str,
                        ],
                    )
                    .await
                }
            }
        }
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
        logger::warn("media", Some(task_id), "FFmpeg / staging failed -> falling back to yt-dlp");
        let _ = tokio::fs::remove_file(&staged_final).await;
        return Ok(false);
    }

    let move_t0 = Instant::now();
    if let Err(err) = crate::paths::move_file_to_dest(&staged_final, Path::new(expected_path)).await {
        logger::warn("media", Some(task_id), format!("MOVE to destination failed: {err}"));
        return Ok(false);
    }
    let _ = tokio::fs::remove_dir_all(temp_dir).await;

    let disk_size = tokio::fs::metadata(expected_path)
        .await
        .map(|m| m.len())
        .unwrap_or(grand_total);
    let final_size = if disk_size > 0 { disk_size } else { grand_total };

    logger::ok(
        "media",
        Some(task_id),
        format!(
            "DONE (direct {}x) size={} move={} total={} saved=\"{}\"",
            effective_threads,
            logger::fmt_bytes(final_size),
            logger::fmt_elapsed(move_t0.elapsed()),
            logger::fmt_elapsed(mt_t0.elapsed()),
            expected_path
        ),
    );

    let _ = app.emit(
        "download://progress",
        DownloadProgressPayload {
            task_id: task_id.to_string(),
            downloaded_bytes: final_size,
            total_bytes: final_size,
            speed_bps: 0,
            status: "completed".to_string(),
            save_path: expected_path.to_string(),
            segment_progress: vec![100; effective_threads],
            error: None,
        },
    );

    Ok(true)
}

#[tauri::command]
pub async fn start_media_download(
    app: AppHandle,
    state: State<'_, MediaEngineState>,
    limiter: State<'_, BandwidthLimiter>,
    req: StartMediaDownloadRequest,
) -> Result<String, String> {
    let ytdlp = resolve_binary(&app, "yt-dlp.exe").or_else(|| resolve_binary(&app, "yt-dlp"));
    let use_native = state.is_native_enabled();
    if ytdlp.is_none() && (!use_native || extract_youtube_video_id(&req.url).is_none()) {
        return Err("yt-dlp is not installed".to_string());
    }
    let ffmpeg = resolve_binary(&app, "ffmpeg.exe").or_else(|| resolve_binary(&app, "ffmpeg"));

    let resolved_dir = if req.download_dir.starts_with("~/") || req.download_dir == "~" {
        app.path()
            .download_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("ThreadLink")
    } else {
        PathBuf::from(&req.download_dir)
    };

    let spec = MediaFormatSpec::parse(&req.quality);
    let is_audio = spec.is_audio();
    let target_dir = if req.organize_by_category {
        resolved_dir.join(if is_audio { "Rhythm" } else { "Videos" })
    } else {
        resolved_dir
    };

    tokio::fs::create_dir_all(&target_dir)
        .await
        .map_err(|e| format!("Failed to create output folder: {e}"))?;

    let clean_title = sanitize_filename(&req.title);
    let url_lower = req.url.to_ascii_lowercase();
    let url_path = url_lower.split('?').next().unwrap_or("");
    let ext_hint = if is_audio {
        spec.output_ext()
    } else if req.quality.eq_ignore_ascii_case("best") {
        if let Some(aext) = ["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac"]
            .into_iter()
            .find(|e| url_path.ends_with(&format!(".{e}")))
        {
            aext
        } else {
            spec.output_ext()
        }
    } else {
        spec.output_ext()
    };

    let mut target_path = target_dir.join(format!("{clean_title}.{ext_hint}"));
    if target_path.exists() {
        let existing_size = tokio::fs::metadata(&target_path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        if req.skip_existing_files && existing_size > 0 {
            let existing_str = target_path.to_string_lossy().to_string();
            logger::info(
                "media",
                Some(&req.task_id),
                format!(
                    "SKIPPED existing file ({}) \"{}\"",
                    logger::fmt_bytes(existing_size),
                    existing_str
                ),
            );
            let _ = app.emit(
                "download://progress",
                DownloadProgressPayload {
                    task_id: req.task_id.clone(),
                    downloaded_bytes: existing_size,
                    total_bytes: existing_size,
                    speed_bps: 0,
                    status: "completed".to_string(),
                    save_path: existing_str.clone(),
                    segment_progress: vec![100],
                    error: None,
                },
            );
            return Ok(existing_str);
        }
        if !req.skip_existing_files {
            for idx in 1..1000 {
                let candidate = target_dir.join(format!("{clean_title} ({idx}).{ext_hint}"));
                if !candidate.exists() {
                    target_path = candidate;
                    break;
                }
            }
        }
    }
    let expected_path = target_path.to_string_lossy().to_string();
    let final_stem = target_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&clean_title)
        .to_string();
    let temp_dir = crate::paths::task_temp_dir(&app, &req.task_id);
    // Keep staging path strictly ASCII & short so yt-dlp never hits Windows path/CP1252 issues;
    // final move renames cleanly to expected_path ({final_stem}.{ext}).
    let out_template = temp_dir
        .join("media.%(ext)s")
        .to_string_lossy()
        .to_string();

    let num_threads = req.threads.unwrap_or(8).clamp(1, 24) as usize;
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut flags = state.cancel_flags.lock().await;
        if flags.contains_key(&req.task_id) {
            logger::warn(
                "media",
                Some(&req.task_id),
                "Duplicate start_media_download ignored (task already running)",
            );
            return Ok(expected_path);
        }
        flags.insert(req.task_id.clone(), cancel_flag.clone());
    }

    let active_pids = state.active_pids.clone();
    let cancel_flags = state.cancel_flags.clone();
    let probe_cache = state.probe_cache.clone();
    let ffmpeg_sem = state.ffmpeg_sem.clone();
    let native_yt = state.native_yt.clone();
    let bw_limiter = limiter.inner().clone();
    let task_id = req.task_id.clone();
    let url = req.url.clone();
    let quality = req.quality.clone();
    let referrer = req.referrer.clone();
    let expected_ret = expected_path.clone();

    let job_title = final_stem.clone();
    tokio::spawn(async move {
        let media_t0 = Instant::now();
        logger::info(
            "media",
            Some(&task_id),
            format!(
                "START title=\"{}\" quality={} threads={} url={}",
                job_title,
                quality,
                num_threads,
                logger::short_url(&url)
            ),
        );
        // Immediate feedback tick so Live Transfer renders active state right away
        let _ = app.emit(
            "download://progress",
            DownloadProgressPayload {
                task_id: task_id.clone(),
                downloaded_bytes: 0,
                total_bytes: 0,
                speed_bps: 0,
                status: "downloading".to_string(),
                save_path: expected_path.clone(),
                segment_progress: vec![0; num_threads],
                error: None,
            },
        );

        // Attempt IDM-style parallel HTTP Range download inside temp_dir + part combiner + FFmpeg mux
        let mt_res = try_multithreaded_media_download(
            &app,
            &bw_limiter,
            &ffmpeg_sem,
            &native_yt,
            use_native,
            ytdlp.as_deref(),
            ffmpeg.as_deref(),
            &task_id,
            &url,
            &quality,
            &temp_dir,
            &expected_path,
            num_threads,
            cancel_flag.clone(),
            &probe_cache,
            referrer.as_deref(),
        )
        .await;

        match mt_res {
            Ok(true) => {
                let mut flags = cancel_flags.lock().await;
                flags.remove(&task_id);
                return;
            }
            Err(err_msg) if err_msg.starts_with("PERMANENT:") => {
                let clean_err = err_msg.trim_start_matches("PERMANENT:").to_string();
                let mut flags = cancel_flags.lock().await;
                flags.remove(&task_id);
                let _ = tokio::fs::remove_dir_all(&temp_dir).await;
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
                        error: Some(clean_err),
                    },
                );
                return;
            }
            Err(_) if cancel_flag.load(Ordering::Relaxed) => {
                logger::info("media", Some(&task_id), "PAUSED by user during direct download");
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
                logger::info(
                    "media",
                    Some(&task_id),
                    "MODE yt-dlp engine (HLS/m3u8 or fallback)",
                );
            }
        }

        let Some(ref ytdlp) = ytdlp else {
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
                    error: Some("yt-dlp is not installed for fallback extraction".to_string()),
                },
            );
            return;
        };

        let is_yt = url.to_ascii_lowercase().contains("youtube.com")
            || url.to_ascii_lowercase().contains("youtu.be");

        // Track cumulative size across video + audio merge phases cleanly
        let mut completed_stage_bytes = 0u64;
        let mut stage_downloaded = 0u64;
        let mut peak_cum_total = 0u64;
        let mut final_exit: Option<std::process::ExitStatus> = None;
        let mut final_stderr = String::new();

        let ref_header = referrer
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let origin_header = ref_header.as_deref().and_then(origin_from_referrer);

        for attempt in 0..3usize {
            if cancel_flag.load(Ordering::Relaxed) {
                break;
            }
            // YouTube:
            //   attempt 0 -> --force-ipv4 + --impersonate chrome (standard best audio/video)
            //   attempt 1 -> --force-ipv4 + youtube:player_client=android_vr (bypasses visionos HTTP 403)
            //   attempt 2 -> native transport without --force-ipv4 or --impersonate
            let (use_force_ipv4, use_impersonate, yt_player_client): (bool, bool, Option<&str>) =
                if is_yt {
                    match attempt {
                        0 => (true, true, None),
                        1 => (true, false, Some("android_vr")),
                        _ => (false, false, None),
                    }
                } else {
                    match attempt {
                        0 => (false, true, None),
                        1 => (false, false, None),
                        _ => (true, true, None),
                    }
                };

            let mut args: Vec<String> = vec![
                "--newline".to_string(),
                "--no-warnings".to_string(),
                "--no-playlist".to_string(),
                "--continue".to_string(),
                "--no-mtime".to_string(),
                "--encoding".to_string(),
                "utf-8".to_string(),
                "--socket-timeout".to_string(),
                "10".to_string(),
                "--concurrent-fragments".to_string(),
                num_threads.to_string(),
                "--http-chunk-size".to_string(),
                "4M".to_string(),
                "--progress-template".to_string(),
                "download:TL_PROG|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s".to_string(),
                "-o".to_string(),
                out_template.clone(),
            ];
            if use_force_ipv4 {
                args.push("--force-ipv4".to_string());
            }
            if use_impersonate {
                args.push("--impersonate".to_string());
                args.push("chrome".to_string());
            }
            if let Some(client_arg) = yt_player_client {
                args.push("--extractor-args".to_string());
                args.push(format!("youtube:player_client={client_arg}"));
            }
            if let Some(ref r) = ref_header {
                args.push("--referer".to_string());
                args.push(r.clone());
            }
            if let Some(ref orig) = origin_header {
                args.push("--add-header".to_string());
                args.push(format!("Origin:{orig}"));
            }

            if let Some(ref ff_path) = ffmpeg {
                args.push("--ffmpeg-location".to_string());
                args.push(ff_path.clone());
            }
            let limit_kbps = bw_limiter.limit_kbps();
            if limit_kbps > 0 {
                args.push("--limit-rate".to_string());
                args.push(format!("{limit_kbps}K"));
            }

            let ytdlp_spec = MediaFormatSpec::parse(&quality);
            match ytdlp_spec {
                MediaFormatSpec::Audio { ext, bitrate_kbps } => {
                    let ytdlp_audio_fmt = match ext {
                        "ogg" => "vorbis",
                        other => other,
                    };
                    args.extend([
                        "-x".to_string(),
                        "--audio-format".to_string(),
                        ytdlp_audio_fmt.to_string(),
                    ]);
                    if ext == "mp3" {
                        args.push("--audio-quality".to_string());
                        args.push(
                            bitrate_kbps
                                .map(|b| format!("{b}K"))
                                .unwrap_or_else(|| "2".to_string()),
                        );
                    }
                }
                MediaFormatSpec::Video { max_height, container } => {
                    if ffmpeg.is_some() {
                        let sel = format_selector_for_quality(&quality, true);
                        args.extend([
                            "-f".to_string(),
                            sel,
                            "--merge-output-format".to_string(),
                            container.to_string(),
                        ]);
                        if container != "mp4" || max_height.is_some() {
                            args.extend(["--remux-video".to_string(), container.to_string()]);
                        }
                    } else if let Some(h) = max_height {
                        args.extend(["-f".to_string(), format!("best[height<={h}]/best")]);
                    } else {
                        args.extend(["-f".to_string(), "best".to_string()]);
                    }
                }
            }

            args.push(url.clone());

            let mut cmd = Command::new(&ytdlp);
            cmd.args(&args)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .env("PYTHONUTF8", "1")
                .env("PYTHONIOENCODING", "utf-8:replace");

            #[cfg(target_os = "windows")]
            cmd.creation_flags(BG_SUBPROCESS_FLAGS);

            logger::info(
                "yt-dlp",
                Some(&task_id),
                format!(
                    "SPAWN attempt {}/3 (ipv4={use_force_ipv4}, impersonate={use_impersonate}, frags={num_threads}, quality={quality})",
                    attempt + 1
                ),
            );
            let Ok(mut child) = cmd.spawn() else {
                logger::error("yt-dlp", Some(&task_id), "Failed to spawn yt-dlp process");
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
                logger::debug("yt-dlp", Some(&task_id), format!("yt-dlp started PID={pid}"));
                let mut map = active_pids.lock().await;
                map.insert(task_id.clone(), pid);
            }

            let stderr_tid = task_id.clone();
            let stderr_handle = child.stderr.take().map(|stderr| {
                tokio::spawn(async move {
                    let mut reader = BufReader::new(stderr);
                    let mut buf = Vec::with_capacity(256);
                    let mut tail = std::collections::VecDeque::with_capacity(5);
                    loop {
                        buf.clear();
                        match reader.read_until(b'\n', &mut buf).await {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {
                                let line = String::from_utf8_lossy(&buf);
                                let t = line.trim();
                                if !t.is_empty() {
                                    logger::warn("yt-dlp", Some(&stderr_tid), format!("stderr: {t}"));
                                    if tail.len() >= 5 {
                                        tail.pop_front();
                                    }
                                    tail.push_back(t.to_string());
                                }
                            }
                        }
                    }
                    tail.into_iter().collect::<Vec<_>>().join(" | ")
                })
            });

            completed_stage_bytes = 0;
            stage_downloaded = 0;
            let mut stage_total = 0u64;
            peak_cum_total = 0;
            let mut last_emit_at = Instant::now()
                .checked_sub(std::time::Duration::from_secs(1))
                .unwrap_or_else(Instant::now);
            let mut last_prog_log = Instant::now();
            let mut last_activity_at = Instant::now();
            let mut last_stage = String::from("starting extractor / resolving formats");

            if let Some(stdout) = child.stdout.take() {
                // Read raw lines with lossy UTF-8 decoding so any non-UTF-8 byte from yt-dlp
                // never drops the stdout pipe or causes [Errno 22] Invalid argument in Python.
                let mut reader = BufReader::new(stdout);
                let mut buf = Vec::with_capacity(256);
                loop {
                    buf.clear();
                    let read_res = tokio::time::timeout(
                        std::time::Duration::from_secs(5),
                        reader.read_until(b'\n', &mut buf),
                    )
                    .await;
                    match read_res {
                        Err(_) => {
                            logger::warn(
                                "yt-dlp",
                                Some(&task_id),
                                format!(
                                    "WAITING {:.1}s with no output — current phase: {last_stage}",
                                    last_activity_at.elapsed().as_secs_f64()
                                ),
                            );
                            continue;
                        }
                        Ok(Ok(0)) | Ok(Err(_)) => break,
                        Ok(Ok(_)) => {
                            last_activity_at = Instant::now();
                            let line = String::from_utf8_lossy(&buf);
                            let trimmed = line.trim_end_matches(['\r', '\n']);
                            if let Some(rest) = trimmed.strip_prefix("TL_PROG|") {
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

                                    if stage_total > 0
                                        && stage_downloaded >= (stage_total * 9) / 10
                                        && dl < stage_downloaded / 4
                                        && stage_downloaded > 128 * 1024
                                    {
                                        completed_stage_bytes = completed_stage_bytes.saturating_add(stage_downloaded);
                                        stage_total = 0;
                                        stage_downloaded = 0;
                                        logger::info("yt-dlp", Some(&task_id), "Starting next stream stage (e.g. audio track)");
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
                                    last_stage = format!(
                                        "downloading ({}/{})",
                                        logger::fmt_bytes(cum_dl),
                                        logger::fmt_bytes(peak_cum_total)
                                    );

                                    if last_prog_log.elapsed().as_secs() >= 2 {
                                        last_prog_log = Instant::now();
                                        let pct = if peak_cum_total > 0 {
                                            ((cum_dl * 100) / peak_cum_total).min(99)
                                        } else {
                                            0
                                        };
                                        logger::info(
                                            "yt-dlp",
                                            Some(&task_id),
                                            format!(
                                                "PROGRESS {}% ({}/{}) @ {}",
                                                pct,
                                                logger::fmt_bytes(cum_dl),
                                                logger::fmt_bytes(peak_cum_total),
                                                logger::fmt_speed(spd)
                                            ),
                                        );
                                    }

                                    if last_emit_at.elapsed() >= std::time::Duration::from_millis(280) {
                                        last_emit_at = Instant::now();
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
                            } else if !trimmed.trim().is_empty() {
                                let clean = trimmed.trim();
                                last_stage = clean.to_string();
                                logger::debug("yt-dlp", Some(&task_id), clean);
                            }
                        }
                    }
                }
            }

            let exit = child.wait().await;
            final_stderr = match stderr_handle {
                Some(h) => h.await.unwrap_or_default(),
                None => String::new(),
            };
            {
                let mut map = active_pids.lock().await;
                map.remove(&task_id);
            }
            final_exit = exit.ok();
            let succeeded = final_exit.as_ref().map(|s| s.success()).unwrap_or(false);
            if succeeded || cancel_flag.load(Ordering::Relaxed) || !is_tls_or_network_reset(&final_stderr) {
                break;
            }
            logger::warn(
                "yt-dlp",
                Some(&task_id),
                format!(
                    "Attempt {}/3 hit network/TLS reset -> retrying with next transport profile...",
                    attempt + 1
                ),
            );
        }
        {
            let mut flags = cancel_flags.lock().await;
            flags.remove(&task_id);
        }

        let last_downloaded = completed_stage_bytes.saturating_add(stage_downloaded);
        let last_total = peak_cum_total.max(last_downloaded);

        match final_exit {
            Some(status) if status.success() => {
                let mut final_dest_path = expected_path.clone();
                let candidate_exact = temp_dir.join(format!("media.{ext_hint}"));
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

                let move_t0 = Instant::now();
                if let Some(src_file) = produced {
                    if let Some(src_ext) = src_file.extension().and_then(|e| e.to_str()) {
                        final_dest_path = target_dir
                            .join(format!("{final_stem}.{src_ext}"))
                            .to_string_lossy()
                            .to_string();
                    }
                    if let Err(err) = crate::paths::move_file_to_dest(
                        &src_file,
                        Path::new(&final_dest_path),
                    )
                    .await
                    {
                        logger::error("yt-dlp", Some(&task_id), format!("MOVE final file failed: {err}"));
                    }
                } else {
                    logger::warn("yt-dlp", Some(&task_id), "yt-dlp exited 0 but no output file was found in temp_dir");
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
                logger::ok(
                    "yt-dlp",
                    Some(&task_id),
                    format!(
                        "DONE size={} move={} total={} saved=\"{}\"",
                        logger::fmt_bytes(final_size),
                        logger::fmt_elapsed(move_t0.elapsed()),
                        logger::fmt_elapsed(media_t0.elapsed()),
                        final_dest_path
                    ),
                );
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
                let err_msg = if final_stderr.is_empty() {
                    "Media download failed or was stopped".to_string()
                } else {
                    clean_ytdlp_error(&final_stderr)
                };
                if is_stopped {
                    logger::info("yt-dlp", Some(&task_id), "PAUSED / STOPPED by user");
                } else {
                    logger::error(
                        "yt-dlp",
                        Some(&task_id),
                        format!(
                            "FAILED title=\"{job_title}\" [+{}]: {err_msg}",
                            logger::fmt_elapsed(media_t0.elapsed())
                        ),
                    );
                }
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

    // Fast-reject non-video YouTube browse pages (home, channels, search, feeds) in 0ms
    let lower_probe = url.to_ascii_lowercase();
    if lower_probe.contains("youtube.com") {
        let is_playable_yt = lower_probe.contains("/watch")
            || lower_probe.contains("/shorts/")
            || lower_probe.contains("/live/")
            || lower_probe.contains("/embed/")
            || lower_probe.contains("list=");
        if !is_playable_yt {
            return Ok(ProbedMediaFormats {
                title: String::new(),
                formats: Vec::new(),
            });
        }
    }

    // Fast native HLS .m3u8 master playlist parsing (works even on adult/CDN streams captured by Chrome)
    if url.to_ascii_lowercase().contains(".m3u8") {
        if let Ok(client) = reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36")
            .timeout(std::time::Duration::from_secs(6))
            .build()
        {
            if let Ok(resp) = client.get(url).send().await {
                if resp.status().is_success() {
                    if let Ok(body) = resp.text().await {
                        let heights = parse_hls_heights(&body);
                        if !heights.is_empty() {
                            let mut formats = Vec::new();
                            for h in heights {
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
                                    size_bytes: 0,
                                    height: h,
                                });
                            }
                            formats.push(ProbedFormatItem {
                                label: "Audio Only (MP3)".to_string(),
                                quality: "mp3".to_string(),
                                ext: "mp3".to_string(),
                                size_bytes: 0,
                                height: 0,
                            });
                            return Ok(ProbedMediaFormats {
                                title: "HLS Video Stream".to_string(),
                                formats,
                            });
                        }
                    }
                }
            }
        }
    }

    let state_opt = app.try_state::<MediaEngineState>();
    let root = if let Some(ref st) = state_opt {
        if let Some(cached) = get_cached_probe(&st.probe_cache, url).await {
            cached
        } else if st.is_native_enabled() && extract_youtube_video_id(url).is_some() {
            let vid = extract_youtube_video_id(url).unwrap();
            if let Ok(val) = st.native_yt.resolve_video_json(&vid).await {
                put_cached_probe(&st.probe_cache, url, val.clone()).await;
                val
            } else {
                let ytdlp = resolve_binary(app, "yt-dlp.exe")
                    .or_else(|| resolve_binary(app, "yt-dlp"))
                    .ok_or_else(|| "yt-dlp not available".to_string())?;
                let val = run_ytdlp_dump_json(&ytdlp, url, true, 16).await?;
                put_cached_probe(&st.probe_cache, url, val.clone()).await;
                val
            }
        } else {
            let ytdlp = resolve_binary(app, "yt-dlp.exe")
                .or_else(|| resolve_binary(app, "yt-dlp"))
                .ok_or_else(|| "yt-dlp not available".to_string())?;
            let val = run_ytdlp_dump_json(&ytdlp, url, true, 16).await?;
            put_cached_probe(&st.probe_cache, url, val.clone()).await;
            val
        }
    } else {
        let ytdlp = resolve_binary(app, "yt-dlp.exe")
            .or_else(|| resolve_binary(app, "yt-dlp"))
            .ok_or_else(|| "yt-dlp not available".to_string())?;
        run_ytdlp_dump_json(&ytdlp, url, true, 16).await?
    };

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
                .stdout(Stdio::null())
                .stderr(Stdio::null())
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

/// Lookahead pre-warmer: resolves upcoming queued playlist URLs into `probe_cache` in the background
/// (capped at 2 concurrent workers) so the next track starts downloading in 0ms instead of waiting 5-6s.
#[tauri::command]
pub async fn prewarm_media_urls(
    app: AppHandle,
    state: State<'_, MediaEngineState>,
    urls: Vec<String>,
) -> Result<(), String> {
    let use_native = state.is_native_enabled();
    let ytdlp_opt = resolve_binary(&app, "yt-dlp.exe").or_else(|| resolve_binary(&app, "yt-dlp"));

    for raw in urls.into_iter().take(3) {
        let url = raw.trim().to_string();
        if !url.starts_with("http://") && !url.starts_with("https://") {
            continue;
        }
        let lower = url.to_ascii_lowercase();
        if lower.contains(".m3u8") || lower.contains(".mpd") {
            continue;
        }
        if get_cached_probe(&state.probe_cache, &url).await.is_some() {
            continue;
        }
        let yt_vid = if use_native {
            extract_youtube_video_id(&url)
        } else {
            None
        };
        if yt_vid.is_none() && ytdlp_opt.is_none() {
            continue;
        }
        let key = normalize_probe_cache_key(&url);
        {
            let mut set = state.prewarming.lock().await;
            if set.contains(&key) {
                continue;
            }
            set.insert(key.clone());
        }

        let ytdlp_c = ytdlp_opt.clone();
        let native_c = state.native_yt.clone();
        let cache_c = state.probe_cache.clone();
        let prewarming_c = state.prewarming.clone();
        let sem_c = state.prewarm_sem.clone();

        tokio::spawn(async move {
            let _permit = match sem_c.acquire_owned().await {
                Ok(p) => p,
                Err(_) => {
                    prewarming_c.lock().await.remove(&key);
                    return;
                }
            };
            if get_cached_probe(&cache_c, &url).await.is_none() {
                let t0 = Instant::now();
                if let Some(vid) = yt_vid {
                    logger::debug(
                        "prewarm",
                        None,
                        format!("LOOKAHEAD native pre-resolving {}", logger::short_url(&url)),
                    );
                    if let Ok(val) = native_c.resolve_video_json(&vid).await {
                        put_cached_probe(&cache_c, &url, val).await;
                        logger::debug(
                            "prewarm",
                            None,
                            format!(
                                "LOOKAHEAD native cached OK [+{}] {}",
                                logger::fmt_elapsed(t0.elapsed()),
                                logger::short_url(&url)
                            ),
                        );
                        prewarming_c.lock().await.remove(&key);
                        return;
                    }
                }
                if let Some(ref ytdlp_bin) = ytdlp_c {
                    logger::debug(
                        "prewarm",
                        None,
                        format!("LOOKAHEAD yt-dlp pre-resolving {}", logger::short_url(&url)),
                    );
                    if let Ok(val) =
                        run_ytdlp_dump_json_once(ytdlp_bin, &url, true, true, false, 18).await
                    {
                        put_cached_probe(&cache_c, &url, val).await;
                        logger::debug(
                            "prewarm",
                            None,
                            format!(
                                "LOOKAHEAD yt-dlp cached OK [+{}] {}",
                                logger::fmt_elapsed(t0.elapsed()),
                                logger::short_url(&url)
                            ),
                        );
                    }
                }
            }
            prewarming_c.lock().await.remove(&key);
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_audio_and_video_format_specs() {
        assert_eq!(
            MediaFormatSpec::parse("mp3"),
            MediaFormatSpec::Audio { ext: "mp3", bitrate_kbps: None }
        );
        assert_eq!(
            MediaFormatSpec::parse("mp3_320"),
            MediaFormatSpec::Audio { ext: "mp3", bitrate_kbps: Some(320) }
        );
        assert_eq!(
            MediaFormatSpec::parse("m4a"),
            MediaFormatSpec::Audio { ext: "m4a", bitrate_kbps: None }
        );
        assert_eq!(
            MediaFormatSpec::parse("flac"),
            MediaFormatSpec::Audio { ext: "flac", bitrate_kbps: None }
        );
        assert_eq!(
            MediaFormatSpec::parse("wav"),
            MediaFormatSpec::Audio { ext: "wav", bitrate_kbps: None }
        );
        assert_eq!(
            MediaFormatSpec::parse("opus"),
            MediaFormatSpec::Audio { ext: "opus", bitrate_kbps: None }
        );
        assert_eq!(
            MediaFormatSpec::parse("ogg"),
            MediaFormatSpec::Audio { ext: "ogg", bitrate_kbps: None }
        );
        assert_eq!(
            MediaFormatSpec::parse("best"),
            MediaFormatSpec::Video { max_height: None, container: "mp4" }
        );
        assert_eq!(
            MediaFormatSpec::parse("1080p:mkv"),
            MediaFormatSpec::Video { max_height: Some(1080), container: "mkv" }
        );
        assert_eq!(
            MediaFormatSpec::parse("720p:webm"),
            MediaFormatSpec::Video { max_height: Some(720), container: "webm" }
        );
    }

    #[test]
    fn cached_root_picker_selects_audio_only_for_all_audio_formats() {
        let sample = serde_json::json!({
            "formats": [
                { "url": "https://cdn.example/v1080.mp4", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "height": 1080, "tbr": 3500.0, "protocol": "https" },
                { "url": "https://cdn.example/a128.m4a", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "tbr": 128.0, "protocol": "https" },
                { "url": "https://cdn.example/a160.webm", "ext": "webm", "vcodec": "none", "acodec": "opus", "tbr": 160.0, "protocol": "https" }
            ]
        });
        let mp3_streams = pick_direct_streams_from_cached_root(&sample, "mp3", true).unwrap();
        assert_eq!(mp3_streams.len(), 1);
        assert_eq!(mp3_streams[0].ext, "m4a");

        let flac_streams = pick_direct_streams_from_cached_root(&sample, "flac", true).unwrap();
        assert_eq!(flac_streams.len(), 1);
        assert_eq!(flac_streams[0].ext, "m4a");

        let opus_streams = pick_direct_streams_from_cached_root(&sample, "opus", true).unwrap();
        assert_eq!(opus_streams.len(), 1);
        assert_eq!(opus_streams[0].ext, "webm");

        let vid_streams = pick_direct_streams_from_cached_root(&sample, "1080p:mkv", true).unwrap();
        assert_eq!(vid_streams.len(), 2);
        assert_eq!(vid_streams[0].ext, "mp4");

        // Regression test: "best" (max_height = None -> u32::MAX) must never overflow on cap_h = max_h.saturating_add(40)
        let best_streams = pick_direct_streams_from_cached_root(&sample, "best", true).unwrap();
        assert_eq!(best_streams.len(), 2);
        assert_eq!(best_streams[0].ext, "mp4");
    }
}
