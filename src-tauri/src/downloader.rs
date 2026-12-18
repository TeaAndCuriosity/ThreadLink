use reqwest::header::{ACCEPT_RANGES, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE, RANGE};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering},
    Arc,
};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::fs::OpenOptions;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Mutex;

use crate::logger;
use crate::transfer_utils::{maybe_extract_archive, verify_downloaded_file, BandwidthLimiter};

const SEG_WAITING_HTTP: u8 = 0;
const SEG_STREAMING: u8 = 1;
const SEG_DONE: u8 = 2;
const SEG_FAILED: u8 = 3;

pub struct DownloadManagerState {
    pub client: reqwest::Client,
    pub active_flags: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl DownloadManagerState {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .user_agent("ThreadLink/0.1.0 (Windows; Multi-Threaded Downloader)")
            .connect_timeout(std::time::Duration::from_secs(15))
            .tcp_nodelay(true)
            .pool_max_idle_per_host(24)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            active_flags: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UrlProbeResult {
    pub url: String,
    pub file_name: String,
    pub total_bytes: u64,
    pub supports_ranges: bool,
    pub mime_type: String,
    pub category: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartDownloadRequest {
    pub task_id: String,
    pub url: String,
    pub file_name: String,
    pub download_dir: String,
    pub threads: u8,
    pub organize_by_category: bool,
    pub skip_existing_files: bool,
    #[serde(default)]
    pub auto_verify_checksum: bool,
    #[serde(default)]
    pub auto_extract_archives: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressPayload {
    pub task_id: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed_bps: u64,
    pub status: String,
    pub save_path: String,
    pub segment_progress: Vec<u8>,
    pub error: Option<String>,
}

pub fn strip_emojis_and_clean(input: &str, max_chars: usize) -> String {
    let mut cleaned = String::with_capacity(input.len());
    let mut last_was_space = false;

    for c in input.chars() {
        let code = c as u32;
        let is_emoji_or_invisible = matches!(
            code,
            0x1F000..=0x1FAFF
                | 0x2600..=0x27BF
                | 0x2300..=0x23FF
                | 0x2B00..=0x2BFF
                | 0xFE00..=0xFE0F
                | 0x200B..=0x200F
                | 0x20E3
                | 0xFEFF
                | 0xE0020..=0xE007F
        );
        if is_emoji_or_invisible || c.is_control() {
            continue;
        }
        let mapped = match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => ' ',
            _ => c,
        };
        if mapped.is_whitespace() {
            if !last_was_space && !cleaned.is_empty() {
                cleaned.push(' ');
                last_was_space = true;
            }
        } else {
            cleaned.push(mapped);
            last_was_space = false;
        }
    }

    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        return "download".to_string();
    }
    if max_chars > 0 && trimmed.chars().count() > max_chars {
        trimmed.chars().take(max_chars).collect::<String>().trim().to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn clean_filename_preserving_ext(file_name: &str, max_stem_chars: usize) -> String {
    let path = Path::new(file_name);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.trim())
        .filter(|e| !e.is_empty() && e.len() <= 10 && e.chars().all(|c| c.is_ascii_alphanumeric()));
    let stem = if ext.is_some() {
        path.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(file_name)
    } else {
        file_name
    };
    let clean_stem = strip_emojis_and_clean(stem, max_stem_chars);
    match ext {
        Some(e) => format!("{clean_stem}.{e}"),
        None => clean_stem,
    }
}

fn infer_file_name_from_url(url: &str) -> String {
    let without_query = url.split('?').next().unwrap_or(url);
    let segment = without_query.rsplit('/').next().unwrap_or("").trim();
    if segment.is_empty() {
        "download.bin".to_string()
    } else {
        clean_filename_preserving_ext(&segment.replace("%20", " "), 90)
    }
}

fn parse_content_disposition_filename(header_val: &str) -> Option<String> {
    for part in header_val.split(';') {
        let trimmed = part.trim();
        if let Some(rest) = trimmed.strip_prefix("filename=") {
            let cleaned = rest.trim_matches('"').trim_matches('\'').trim();
            if !cleaned.is_empty() {
                return Some(cleaned.to_string());
            }
        }
    }
    None
}

pub fn categorize_filename(file_name: &str) -> String {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "exe" | "msi" | "msix" | "msixbundle" | "appx" | "appxbundle" | "msp" | "msu"
        | "dmg" | "pkg" | "app" | "deb" | "rpm" | "appimage" | "snap" | "flatpak" | "apk"
        | "xapk" | "apks" | "ipa" | "bat" | "cmd" | "ps1" | "vbs" | "sh" | "run" | "bin"
        | "jar" | "com" | "scr" | "sys" | "dll" | "inf" | "reg" | "vsix" | "crx" | "xpi" => {
            "programs".to_string()
        }
        "zip" | "7z" | "rar" | "tar" | "gz" | "tgz" | "bz2" | "tbz2" | "xz" | "txz" | "zst"
        | "lz" | "lz4" | "lzma" | "cab" | "arj" | "lzh" | "lha" | "ace" | "z" | "iso" | "img"
        | "nrg" | "mdf" | "cue" | "vhd" | "vhdx" | "vmdk" | "wim" | "esd" | "swm" | "cpio"
        | "xar" | "sit" | "sitx" | "egg" | "alz" => "archive".to_string(),
        "pdf" | "doc" | "docx" | "docm" | "dot" | "dotx" | "rtf" | "odt" | "ott" | "wps"
        | "pages" | "xls" | "xlsx" | "xlsm" | "xlsb" | "ods" | "numbers" | "csv" | "tsv"
        | "ppt" | "pptx" | "pptm" | "pps" | "ppsx" | "odp" | "key" | "txt" | "md"
        | "markdown" | "log" | "tex" | "epub" | "mobi" | "azw" | "azw3" | "fb2" | "djvu"
        | "cbr" | "cbz" | "chm" | "xps" | "oxps" | "json" | "xml" | "yaml" | "yml" | "ini"
        | "cfg" | "toml" | "sql" | "html" | "htm" | "mhtml" | "srt" | "vtt" | "ass" | "sub"
        | "ics" | "vcf" => "documents".to_string(),
        "mp4" | "m4v" | "mkv" | "webm" | "mov" | "avi" | "wmv" | "flv" | "f4v" | "mpg"
        | "mpeg" | "m2v" | "m2ts" | "mts" | "ts" | "vob" | "ogv" | "3gp" | "3g2" | "asf"
        | "rm" | "rmvb" | "divx" | "xvid" | "mxf" | "dv" | "hevc" | "h264" | "h265" | "av1"
        | "y4m" | "nut" | "wtv" | "dvr-ms" => "videos".to_string(),
        "png" | "jpg" | "jpeg" | "jpe" | "jfif" | "webp" | "gif" | "svg" | "svgz" | "bmp"
        | "dib" | "ico" | "icns" | "cur" | "tif" | "tiff" | "heic" | "heif" | "avif" | "jxl"
        | "psd" | "psb" | "ai" | "eps" | "cdr" | "xcf" | "raw" | "cr2" | "cr3" | "nef"
        | "arw" | "dng" | "orf" | "rw2" | "pef" | "raf" | "srw" | "hdr" | "exr" | "tga"
        | "dds" | "pcx" | "ppm" | "pgm" | "pbm" | "qoi" => "pictures".to_string(),
        "mp3" | "flac" | "wav" | "wave" | "aac" | "m4a" | "m4b" | "m4r" | "ogg" | "oga"
        | "opus" | "wma" | "aiff" | "aif" | "aifc" | "alac" | "ape" | "wv" | "mpc" | "ac3"
        | "dts" | "eac3" | "amr" | "awb" | "mid" | "midi" | "kar" | "mod" | "xm" | "it"
        | "s3m" | "dsf" | "dff" | "ra" | "ram" | "spx" | "caf" | "au" | "snd" | "mka"
        | "m3u" | "m3u8" | "pls" => "rhythm".to_string(),
        _ => "other".to_string(),
    }
}

fn category_folder_name(cat: &str) -> &'static str {
    match cat {
        "programs" => "Programs",
        "archive" => "Archive",
        "documents" => "Documents",
        "videos" => "Videos",
        "pictures" => "Pictures",
        "rhythm" => "Rhythm",
        _ => "Other",
    }
}

pub fn ensure_category_folders(base_dir: &Path) {
    let folders = [
        "Programs",
        "Archive",
        "Documents",
        "Videos",
        "Pictures",
        "Rhythm",
        "Other",
    ];
    for folder in folders {
        let _ = std::fs::create_dir_all(base_dir.join(folder));
    }
}

fn resolve_target_path(
    base_dir: &str,
    file_name: &str,
    organize_by_category: bool,
    skip_existing: bool,
) -> PathBuf {
    let mut dir = PathBuf::from(base_dir);
    if organize_by_category {
        let cat = categorize_filename(file_name);
        dir = dir.join(category_folder_name(&cat));
    }
    let candidate = dir.join(file_name);
    if skip_existing || !candidate.exists() {
        return candidate;
    }

    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");

    for idx in 1..1000 {
        let next_name = if ext.is_empty() {
            format!("{stem} ({idx})")
        } else {
            format!("{stem} ({idx}).{ext}")
        };
        let next_path = dir.join(next_name);
        if !next_path.exists() {
            return next_path;
        }
    }
    candidate
}

#[tauri::command]
pub async fn probe_url(
    state: State<'_, DownloadManagerState>,
    url: String,
) -> Result<UrlProbeResult, String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("URL must start with http:// or https://".to_string());
    }

    let probe_started = Instant::now();
    logger::debug("probe", None, format!("HEAD {}", logger::short_url(&url)));

    let resp = state
        .client
        .head(&url)
        .send()
        .await
        .map_err(|e| {
            let msg = format!("Failed to reach URL: {e}");
            logger::warn(
                "probe",
                None,
                format!("HEAD failed ({}) [+{}]", e, logger::fmt_elapsed(probe_started.elapsed())),
            );
            msg
        })?;

    let mut total_bytes = resp
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);

    let mut supports_ranges = resp
        .headers()
        .get(ACCEPT_RANGES)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.eq_ignore_ascii_case("bytes"))
        .unwrap_or(false);

    let mime_type = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .split(';')
        .next()
        .unwrap_or("application/octet-stream")
        .trim()
        .to_string();

    let header_name = resp
        .headers()
        .get(CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_disposition_filename);

    // Fallback Range probe: many CDNs (GitHub, Cloudflare, R2) omit Accept-Ranges or Content-Length on HEAD
    if !supports_ranges || total_bytes == 0 || !resp.status().is_success() {
        if let Ok(range_resp) = state
            .client
            .get(&url)
            .header(RANGE, "bytes=0-0")
            .send()
            .await
        {
            if range_resp.status().as_u16() == 206 {
                supports_ranges = true;
                if let Some(cr) = range_resp.headers().get("content-range") {
                    if let Ok(cr_str) = cr.to_str() {
                        if let Some(total_str) = cr_str.rsplit('/').next() {
                            if let Ok(parsed) = total_str.trim().parse::<u64>() {
                                total_bytes = parsed;
                            }
                        }
                    }
                }
            }
        }
    }

    let file_name = header_name
        .map(|n| clean_filename_preserving_ext(&n, 90))
        .unwrap_or_else(|| infer_file_name_from_url(&url));
    let mut category = categorize_filename(&file_name);
    if category == "other" {
        let m = mime_type.to_ascii_lowercase();
        if m.starts_with("video/") {
            category = "videos".to_string();
        } else if m.starts_with("audio/") {
            category = "rhythm".to_string();
        } else if m.starts_with("image/") {
            category = "pictures".to_string();
        } else if m == "application/pdf" || m.starts_with("text/plain") {
            category = "documents".to_string();
        } else if m.contains("zip") || m.contains("compressed") || m.contains("tar") {
            category = "archive".to_string();
        } else if m.contains("msdownload") || m.contains("msi") || m.contains("executable") {
            category = "programs".to_string();
        }
    }

    logger::info(
        "probe",
        None,
        format!(
            "Resolved file=\"{}\" size={} ranges={} mime={} cat={} [+{}]",
            file_name,
            logger::fmt_bytes(total_bytes),
            supports_ranges,
            mime_type,
            category,
            logger::fmt_elapsed(probe_started.elapsed())
        ),
    );

    Ok(UrlProbeResult {
        url,
        file_name,
        total_bytes,
        supports_ranges,
        mime_type,
        category,
    })
}

#[tauri::command]
pub async fn start_download(
    app: AppHandle,
    state: State<'_, DownloadManagerState>,
    limiter: State<'_, BandwidthLimiter>,
    req: StartDownloadRequest,
) -> Result<String, String> {
    let resolved_dir = if req.download_dir.starts_with("~/") || req.download_dir == "~" {
        let base = app
            .path()
            .download_dir()
            .unwrap_or_else(|_| PathBuf::from("."));
        base.join("ThreadLink").to_string_lossy().to_string()
    } else {
        req.download_dir.clone()
    };

    let clean_name = clean_filename_preserving_ext(&req.file_name, 90);
    let target_path = resolve_target_path(
        &resolved_dir,
        &clean_name,
        req.organize_by_category,
        req.skip_existing_files,
    );

    if let Some(parent) = target_path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Could not create download directory: {e}"))?;
    }

    let save_path_str = target_path.to_string_lossy().to_string();
    if req.skip_existing_files && target_path.exists() {
        let size = tokio::fs::metadata(&target_path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        let _ = app.emit(
            "download://progress",
            DownloadProgressPayload {
                task_id: req.task_id.clone(),
                downloaded_bytes: size,
                total_bytes: size,
                speed_bps: 0,
                status: "completed".to_string(),
                save_path: save_path_str.clone(),
                segment_progress: vec![100],
                error: None,
            },
        );
        return Ok(save_path_str);
    }

    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut map = state.active_flags.lock().await;
        if map.contains_key(&req.task_id) {
            logger::warn(
                "download",
                Some(&req.task_id),
                "Duplicate start_download ignored (task already running)",
            );
            return Ok(save_path_str);
        }
        map.insert(req.task_id.clone(), cancel_flag.clone());
    }

    let client = state.client.clone();
    let active_flags = state.active_flags.clone();
    let bw_limiter = limiter.inner().clone();
    let task_id = req.task_id.clone();
    let url = req.url.clone();
    let threads = req.threads.clamp(1, 24);
    let auto_verify = req.auto_verify_checksum;
    let auto_extract = req.auto_extract_archives;
    let save_path_ret = save_path_str.clone();

    tokio::spawn(async move {
        let result = run_download_job(
            app.clone(),
            client,
            bw_limiter,
            task_id.clone(),
            url,
            target_path,
            threads,
            auto_verify,
            auto_extract,
            cancel_flag.clone(),
        )
        .await;

        {
            let mut map = active_flags.lock().await;
            map.remove(&task_id);
        }

        if let Err(err_msg) = result {
            let status = if cancel_flag.load(Ordering::Relaxed) {
                logger::info("download", Some(&task_id), "PAUSED by user");
                "paused"
            } else {
                logger::error("download", Some(&task_id), format!("FAILED: {err_msg}"));
                "failed"
            };
            let _ = app.emit(
                "download://progress",
                DownloadProgressPayload {
                    task_id,
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    speed_bps: 0,
                    status: status.to_string(),
                    save_path: save_path_str,
                    segment_progress: vec![],
                    error: if status == "failed" {
                        Some(err_msg)
                    } else {
                        None
                    },
                },
            );
        }
    });

    Ok(save_path_ret)
}

async fn run_download_job(
    app: AppHandle,
    client: reqwest::Client,
    limiter: BandwidthLimiter,
    task_id: String,
    url: String,
    target_path: PathBuf,
    threads: u8,
    auto_verify: bool,
    auto_extract: bool,
    cancel_flag: Arc<AtomicBool>,
) -> Result<(), String> {
    let save_path_str = target_path.to_string_lossy().to_string();
    let job_started = Instant::now();
    logger::info(
        "download",
        Some(&task_id),
        format!(
            "START threads={} file=\"{}\" url={}",
            threads,
            target_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&save_path_str),
            logger::short_url(&url)
        ),
    );

    // Probe server for content length & range support
    let probe_t0 = Instant::now();
    logger::debug("download", Some(&task_id), "WAITING for HTTP HEAD probe...");
    let head_resp = client.head(&url).send().await.ok();
    let head_status = head_resp.as_ref().map(|r| r.status().as_u16()).unwrap_or(0);
    let mut total_bytes = head_resp
        .as_ref()
        .and_then(|r| r.headers().get(CONTENT_LENGTH))
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let mut supports_ranges = head_resp
        .as_ref()
        .and_then(|r| r.headers().get(ACCEPT_RANGES))
        .and_then(|v| v.to_str().ok())
        .map(|s| s.eq_ignore_ascii_case("bytes"))
        .unwrap_or(false);
    let mut content_md5 = head_resp
        .as_ref()
        .and_then(|r| r.headers().get("content-md5"))
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string());

    // Fallback Range probe for CDNs/servers that omit Accept-Ranges or Content-Length on HEAD
    if !supports_ranges || total_bytes == 0 {
        logger::debug(
            "download",
            Some(&task_id),
            format!(
                "HEAD status={head_status} size={} ranges={supports_ranges} -> WAITING for Range bytes=0-0 fallback...",
                logger::fmt_bytes(total_bytes)
            ),
        );
        if let Ok(range_resp) = client.get(&url).header(RANGE, "bytes=0-0").send().await {
            if content_md5.is_none() {
                content_md5 = range_resp
                    .headers()
                    .get("content-md5")
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.trim().to_string());
            }
            if range_resp.status().as_u16() == 206 {
                supports_ranges = true;
                if total_bytes == 0 {
                    if let Some(cr) = range_resp.headers().get("content-range") {
                        if let Ok(cr_str) = cr.to_str() {
                            if let Some(total_str) = cr_str.rsplit('/').next() {
                                if let Ok(parsed) = total_str.trim().parse::<u64>() {
                                    total_bytes = parsed;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    logger::info(
        "download",
        Some(&task_id),
        format!(
            "PROBE ready: size={} ranges={} [+{}]",
            logger::fmt_bytes(total_bytes),
            supports_ranges,
            logger::fmt_elapsed(probe_t0.elapsed())
        ),
    );

    let temp_dir = crate::paths::task_temp_dir(&app, &task_id);

    // Use multi-threaded segmented download into temp_dir when ranges are supported and file >= 512 KB
    if supports_ranges && total_bytes >= 512 * 1024 && threads > 1 {
        let num_threads = threads as usize;
        logger::info(
            "download",
            Some(&task_id),
            format!(
                "MODE multi-threaded ({}x connections, seg~={})",
                num_threads,
                logger::fmt_bytes(total_bytes / num_threads as u64)
            ),
        );
        let segment_size = total_bytes / num_threads as u64;
        let downloaded_total = Arc::new(AtomicU64::new(0));
        let segment_done: Vec<Arc<AtomicU64>> = (0..num_threads)
            .map(|_| Arc::new(AtomicU64::new(0)))
            .collect();
        let segment_state: Vec<Arc<AtomicU8>> = (0..num_threads)
            .map(|_| Arc::new(AtomicU8::new(SEG_WAITING_HTTP)))
            .collect();
        let mut segment_lengths = Vec::with_capacity(num_threads);
        let mut part_paths = Vec::with_capacity(num_threads);

        let mut handles = Vec::with_capacity(num_threads);
        for i in 0..num_threads {
            let start = i as u64 * segment_size;
            let end = if i == num_threads - 1 {
                total_bytes - 1
            } else {
                (i as u64 + 1) * segment_size - 1
            };
            let seg_len = end - start + 1;
            segment_lengths.push(seg_len);

            let p = temp_dir.join(format!("p{i}.part"));
            part_paths.push(p.clone());

            let c = client.clone();
            let lim = limiter.clone();
            let u = url.clone();
            let flag = cancel_flag.clone();
            let total_acc = downloaded_total.clone();
            let seg_acc = segment_done[i].clone();
            let seg_st = segment_state[i].clone();
            let tid_c = task_id.clone();

            handles.push(tokio::spawn(async move {
                download_segment(c, lim, u, p, start, end, flag, total_acc, seg_acc, seg_st, tid_c, i).await
            }));
        }

        let started = Instant::now();
        let mut last_bytes = 0u64;
        let mut last_tick = Instant::now();
        let mut last_progress_log = Instant::now();
        let mut last_nonzero_at = Instant::now();
        let mut last_stall_log = Instant::now()
            .checked_sub(std::time::Duration::from_secs(10))
            .unwrap_or_else(Instant::now);

        loop {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            let done_now = downloaded_total.load(Ordering::Relaxed);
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

            let all_finished = handles.iter().all(|h| h.is_finished());
            if cancel_flag.load(Ordering::Relaxed) {
                return Err("Paused".to_string());
            }

            let stall_secs = last_nonzero_at.elapsed().as_secs_f64();
            if !all_finished && stall_secs >= 3.0 && last_stall_log.elapsed().as_secs() >= 3 {
                last_stall_log = Instant::now();
                let waiting: Vec<String> = segment_state
                    .iter()
                    .enumerate()
                    .filter_map(|(idx, st)| {
                        let s = st.load(Ordering::Relaxed);
                        if s == SEG_DONE {
                            return None;
                        }
                        let st_label = match s {
                            SEG_WAITING_HTTP => "waiting HTTP",
                            SEG_STREAMING => "streaming",
                            SEG_FAILED => "failed",
                            _ => "busy",
                        };
                        Some(format!("seg#{idx}({}% {st_label})", seg_pcts[idx]))
                    })
                    .collect();
                logger::warn(
                    "download",
                    Some(&task_id),
                    format!(
                        "STALLED {:.1}s (0 B/s) — waiting on: {}",
                        stall_secs,
                        if waiting.is_empty() {
                            "worker cleanup".to_string()
                        } else {
                            waiting.join(", ")
                        }
                    ),
                );
            } else if last_progress_log.elapsed().as_secs() >= 2 && !all_finished {
                last_progress_log = Instant::now();
                let pct = if total_bytes > 0 {
                    ((done_now * 100) / total_bytes).min(100)
                } else {
                    0
                };
                logger::info(
                    "download",
                    Some(&task_id),
                    format!(
                        "PROGRESS {}% ({}/{}) @ {} | segs={:?}",
                        pct,
                        logger::fmt_bytes(done_now),
                        logger::fmt_bytes(total_bytes),
                        logger::fmt_speed(speed_bps),
                        seg_pcts
                    ),
                );
            }

            let _ = app.emit(
                "download://progress",
                DownloadProgressPayload {
                    task_id: task_id.clone(),
                    downloaded_bytes: done_now,
                    total_bytes,
                    speed_bps,
                    status: "downloading".to_string(),
                    save_path: save_path_str.clone(),
                    segment_progress: seg_pcts,
                    error: None,
                },
            );

            if all_finished {
                break;
            }
        }

        for h in handles {
            h.await
                .map_err(|e| format!("Worker panic: {e}"))?
                .map_err(|e| e)?;
        }

        // Assemble completed segments directly to destination path and clean temp_dir
        let assemble_t0 = Instant::now();
        logger::info(
            "download",
            Some(&task_id),
            format!("ASSEMBLE combining {} parts -> \"{}\"", part_paths.len(), save_path_str),
        );
        if let Some(parent) = target_path.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| format!("Cannot create destination folder: {e}"))?;
        }
        let assemble_res: Result<(), String> = async {
            let mut out = tokio::fs::File::create(&target_path)
                .await
                .map_err(|e| format!("Cannot create destination file: {e}"))?;
            let mut buf = vec![0u8; 256 * 1024];
            for p in &part_paths {
                let mut part = tokio::fs::File::open(p)
                    .await
                    .map_err(|e| format!("Cannot open completed part: {e}"))?;
                loop {
                    let n = part
                        .read(&mut buf)
                        .await
                        .map_err(|e| format!("Part read error: {e}"))?;
                    if n == 0 {
                        break;
                    }
                    out.write_all(&buf[..n])
                        .await
                        .map_err(|e| format!("Destination write error: {e}"))?;
                }
            }
            out.flush()
                .await
                .map_err(|e| format!("Destination flush error: {e}"))?;
            Ok(())
        }
        .await;

        if let Err(err) = assemble_res {
            let _ = tokio::fs::remove_file(&target_path).await;
            return Err(err);
        }
        let _ = tokio::fs::remove_dir_all(&temp_dir).await;

        if auto_verify {
            verify_downloaded_file(&task_id, &target_path, total_bytes, content_md5.as_deref())
                .await?;
        }
        if auto_extract {
            let _ = maybe_extract_archive(&task_id, &target_path).await;
        }

        let avg_speed =
            (total_bytes as f64 / started.elapsed().as_secs_f64().max(0.1)) as u64;
        logger::ok(
            "download",
            Some(&task_id),
            format!(
                "DONE size={} avg={} assemble={} total={} saved=\"{}\"",
                logger::fmt_bytes(total_bytes),
                logger::fmt_speed(avg_speed),
                logger::fmt_elapsed(assemble_t0.elapsed()),
                logger::fmt_elapsed(job_started.elapsed()),
                save_path_str
            ),
        );
        let _ = app.emit(
            "download://progress",
            DownloadProgressPayload {
                task_id,
                downloaded_bytes: total_bytes,
                total_bytes,
                speed_bps: avg_speed,
                status: "completed".to_string(),
                save_path: save_path_str,
                segment_progress: vec![100; num_threads],
                error: None,
            },
        );
        return Ok(());
    }

    // Single-stream fallback inside temp_dir (supports resume when server supports Range)
    logger::info(
        "download",
        Some(&task_id),
        format!(
            "MODE single-stream (reason: ranges={supports_ranges}, size={}, threads={threads})",
            logger::fmt_bytes(total_bytes)
        ),
    );
    let stream_part = temp_dir.join("stream.part");
    let existing_single = tokio::fs::metadata(&stream_part)
        .await
        .map(|m| m.len())
        .unwrap_or(0);

    let mut req_builder = client.get(&url);
    if supports_ranges && existing_single > 0 {
        req_builder = req_builder.header(RANGE, format!("bytes={existing_single}-"));
    }

    logger::debug("download", Some(&task_id), "WAITING for single-stream HTTP GET...");
    let mut resp = req_builder
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Server returned HTTP {}", resp.status()));
    }
    if content_md5.is_none() {
        content_md5 = resp
            .headers()
            .get("content-md5")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().to_string());
    }

    let is_resumed_206 = resp.status().as_u16() == 206 && existing_single > 0;
    if total_bytes == 0 {
        if let Some(cl) = resp.content_length() {
            total_bytes = if is_resumed_206 {
                existing_single + cl
            } else {
                cl
            };
        }
    }

    let mut file = if is_resumed_206 {
        OpenOptions::new()
            .create(true)
            .write(true)
            .append(true)
            .open(&stream_part)
            .await
            .map_err(|e| format!("Cannot resume stream file: {e}"))?
    } else {
        OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&stream_part)
            .await
            .map_err(|e| format!("Cannot create temp stream file: {e}"))?
    };

    let mut downloaded = if is_resumed_206 { existing_single } else { 0u64 };
    let mut last_emit = Instant::now();
    let mut last_log = Instant::now();
    let mut last_bytes = downloaded;

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Stream read error: {e}"))?
    {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("Paused".to_string());
        }
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Disk write error: {e}"))?;
        downloaded += chunk.len() as u64;
        limiter.consume(chunk.len()).await;

        if last_emit.elapsed().as_millis() >= 250 {
            let elapsed = last_emit.elapsed().as_secs_f64().max(0.05);
            let speed_bps = ((downloaded.saturating_sub(last_bytes)) as f64 / elapsed) as u64;
            let pct = if total_bytes > 0 {
                ((downloaded * 100) / total_bytes).min(100) as u8
            } else {
                0
            };
            if last_log.elapsed().as_secs() >= 2 {
                last_log = Instant::now();
                logger::info(
                    "download",
                    Some(&task_id),
                    format!(
                        "PROGRESS {}% ({}/{}) @ {} (single-stream)",
                        pct,
                        logger::fmt_bytes(downloaded),
                        logger::fmt_bytes(total_bytes),
                        logger::fmt_speed(speed_bps)
                    ),
                );
            }
            let _ = app.emit(
                "download://progress",
                DownloadProgressPayload {
                    task_id: task_id.clone(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    speed_bps,
                    status: "downloading".to_string(),
                    save_path: save_path_str.clone(),
                    segment_progress: vec![pct],
                    error: None,
                },
            );
            last_emit = Instant::now();
            last_bytes = downloaded;
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("Flush error: {e}"))?;
    drop(file);

    let move_t0 = Instant::now();
    crate::paths::move_file_to_dest(&stream_part, &target_path).await?;
    let _ = tokio::fs::remove_dir_all(&temp_dir).await;

    if auto_verify {
        verify_downloaded_file(&task_id, &target_path, total_bytes, content_md5.as_deref()).await?;
    }
    if auto_extract {
        let _ = maybe_extract_archive(&task_id, &target_path).await;
    }

    let final_total = total_bytes.max(downloaded);
    logger::ok(
        "download",
        Some(&task_id),
        format!(
            "DONE (single-stream) size={} move={} total={} saved=\"{}\"",
            logger::fmt_bytes(final_total),
            logger::fmt_elapsed(move_t0.elapsed()),
            logger::fmt_elapsed(job_started.elapsed()),
            save_path_str
        ),
    );
    let _ = app.emit(
        "download://progress",
        DownloadProgressPayload {
            task_id,
            downloaded_bytes: downloaded,
            total_bytes: final_total,
            speed_bps: 0,
            status: "completed".to_string(),
            save_path: save_path_str,
            segment_progress: vec![100],
            error: None,
        },
    );

    Ok(())
}

async fn download_segment(
    client: reqwest::Client,
    limiter: BandwidthLimiter,
    url: String,
    part_path: PathBuf,
    start: u64,
    end: u64,
    cancel_flag: Arc<AtomicBool>,
    total_acc: Arc<AtomicU64>,
    seg_acc: Arc<AtomicU64>,
    seg_state: Arc<AtomicU8>,
    task_id: String,
    seg_idx: usize,
) -> Result<(), String> {
    let seg_t0 = Instant::now();
    let expected_len = end.saturating_sub(start) + 1;
    let mut written = tokio::fs::metadata(&part_path)
        .await
        .map(|m| m.len())
        .unwrap_or(0)
        .min(expected_len);

    if written > 0 {
        total_acc.fetch_add(written, Ordering::Relaxed);
        seg_acc.fetch_add(written, Ordering::Relaxed);
    }
    if written >= expected_len {
        seg_state.store(SEG_DONE, Ordering::Relaxed);
        return Ok(());
    }

    let mut file = if written > 0 {
        OpenOptions::new()
            .create(true)
            .write(true)
            .append(true)
            .open(&part_path)
            .await
            .map_err(|e| format!("Segment resume open failed: {e}"))?
    } else {
        OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&part_path)
            .await
            .map_err(|e| format!("Segment file create failed: {e}"))?
    };

    let mut attempt = 0u8;
    while written < expected_len {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("Paused".to_string());
        }
        seg_state.store(SEG_WAITING_HTTP, Ordering::Relaxed);
        let resume_start = start + written;
        let range_header = format!("bytes={resume_start}-{end}");
        let req_res = client.get(&url).header(RANGE, range_header).send().await;

        match req_res {
            Ok(mut resp) if resp.status().is_success() || resp.status().as_u16() == 206 => {
                seg_state.store(SEG_STREAMING, Ordering::Relaxed);
                let mut stream_err: Option<String> = None;
                while let Some(chunk_res) = resp.chunk().await.transpose() {
                    if cancel_flag.load(Ordering::Relaxed) {
                        return Err("Paused".to_string());
                    }
                    match chunk_res {
                        Ok(chunk) => {
                            let remaining = expected_len.saturating_sub(written);
                            if remaining == 0 {
                                break;
                            }
                            let take = (chunk.len() as u64).min(remaining) as usize;
                            file.write_all(&chunk[..take])
                                .await
                                .map_err(|e| format!("Segment write failed: {e}"))?;
                            written += take as u64;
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
                if written >= expected_len {
                    break;
                }
                attempt += 1;
                logger::warn(
                    "download",
                    Some(&task_id),
                    format!(
                        "seg#{seg_idx} incomplete ({}/{}), retrying ({attempt}/3): {}",
                        logger::fmt_bytes(written),
                        logger::fmt_bytes(expected_len),
                        stream_err.as_deref().unwrap_or("short read")
                    ),
                );
                if attempt >= 3 {
                    seg_state.store(SEG_FAILED, Ordering::Relaxed);
                    return Err(stream_err.unwrap_or_else(|| "Incomplete segment read".to_string()));
                }
                tokio::time::sleep(std::time::Duration::from_millis(250 * attempt as u64)).await;
            }
            Ok(resp) => {
                let st = resp.status();
                let code = st.as_u16();
                if matches!(code, 401 | 403 | 404 | 410) {
                    seg_state.store(SEG_FAILED, Ordering::Relaxed);
                    logger::warn("download", Some(&task_id), format!("seg#{seg_idx} returned HTTP {st}"));
                    return Err(format!("Segment HTTP {st}"));
                }
                attempt += 1;
                logger::warn(
                    "download",
                    Some(&task_id),
                    format!("seg#{seg_idx} returned HTTP {st} (attempt {attempt}/3)"),
                );
                if attempt >= 3 {
                    seg_state.store(SEG_FAILED, Ordering::Relaxed);
                    return Err(format!("Segment HTTP {st}"));
                }
                tokio::time::sleep(std::time::Duration::from_millis(300 * attempt as u64)).await;
            }
            Err(e) => {
                attempt += 1;
                logger::warn(
                    "download",
                    Some(&task_id),
                    format!("seg#{seg_idx} HTTP error (attempt {attempt}/3): {e}"),
                );
                if attempt >= 3 {
                    seg_state.store(SEG_FAILED, Ordering::Relaxed);
                    return Err(format!("Segment request failed: {e}"));
                }
                tokio::time::sleep(std::time::Duration::from_millis(300 * attempt as u64)).await;
            }
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("Segment flush failed: {e}"))?;
    seg_state.store(SEG_DONE, Ordering::Relaxed);
    logger::debug(
        "download",
        Some(&task_id),
        format!(
            "seg#{seg_idx} finished {} [+{}]",
            logger::fmt_bytes(written),
            logger::fmt_elapsed(seg_t0.elapsed())
        ),
    );
    Ok(())
}

#[tauri::command]
pub async fn pause_download(
    state: State<'_, DownloadManagerState>,
    task_id: String,
) -> Result<(), String> {
    let map = state.active_flags.lock().await;
    if let Some(flag) = map.get(&task_id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}
