use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

use crate::downloader::strip_emojis_and_clean;
use crate::logger;
use crate::media_engine::{MediaEntry, MediaIndexResult};

pub const VISIONOS_USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const WEB_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const VISITOR_DATA_TTL_SECS: u64 = 1800;

/// Pure-Rust YouTube InnerTube engine (zero Python / zero PyInstaller cold-start).
/// Resolves YouTube videos in ~250-450ms and playlists in ~500ms over IPv4-matched connections.
pub struct NativeYouTubeEngine {
    client: reqwest::Client,
    visitor_data: Arc<Mutex<Option<(Instant, String)>>>,
}

impl NativeYouTubeEngine {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(15))
            .tcp_nodelay(true)
            .pool_max_idle_per_host(16)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            visitor_data: Arc::new(Mutex::new(None)),
        }
    }

    async fn get_visitor_data(&self, hint_video_id: Option<&str>) -> Option<String> {
        {
            let guard = self.visitor_data.lock().await;
            if let Some((at, ref vd)) = *guard {
                if at.elapsed().as_secs() < VISITOR_DATA_TTL_SECS && !vd.is_empty() {
                    return Some(vd.clone());
                }
            }
        }

        // Fast ~150ms lookup via YouTube sw.js_data or watch page
        let t0 = Instant::now();
        let mut found: Option<String> = None;

        if let Ok(resp) = self
            .client
            .get("https://www.youtube.com/sw.js_data")
            .header(reqwest::header::USER_AGENT, WEB_USER_AGENT)
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    if let Some(vd) = extract_visitor_data_from_sw_data(&body) {
                        found = Some(vd);
                    }
                }
            }
        }

        if found.is_none() {
            let probe_url = match hint_video_id {
                Some(vid) => format!("https://www.youtube.com/watch?v={vid}"),
                None => "https://www.youtube.com/".to_string(),
            };
            if let Ok(resp) = self
                .client
                .get(&probe_url)
                .header(reqwest::header::USER_AGENT, WEB_USER_AGENT)
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(body) = resp.text().await {
                        found = extract_json_string_field(&body, "visitorData");
                    }
                }
            }
        }

        if let Some(ref vd) = found {
            let mut guard = self.visitor_data.lock().await;
            *guard = Some((Instant::now(), vd.clone()));
            logger::debug(
                "native",
                None,
                format!(
                    "Cached YouTube visitorData ({} chars) [+{}]",
                    vd.len(),
                    logger::fmt_elapsed(t0.elapsed())
                ),
            );
        }
        found
    }

    /// Resolves a YouTube video via InnerTube VISIONOS player API into yt-dlp-compatible JSON
    /// so it plugs directly into `probe_cache`, multi-threaded Range downloads, and browser format probe.
    pub async fn resolve_video_json(&self, video_id: &str) -> Result<Value, String> {
        let t0 = Instant::now();
        let visitor_data = self.get_visitor_data(Some(video_id)).await;

        let payload = json!({
            "videoId": video_id,
            "contentCheckOk": true,
            "racyCheckOk": true,
            "context": {
                "client": {
                    "clientName": "VISIONOS",
                    "clientVersion": "0.1",
                    "deviceMake": "Apple",
                    "deviceModel": "RealityDevice14,1",
                    "osName": "visionOS",
                    "osVersion": "1.3.21O771",
                    "hl": "en",
                    "gl": "US"
                }
            }
        });

        let mut req = self
            .client
            .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
            .header(reqwest::header::USER_AGENT, VISIONOS_USER_AGENT)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(&payload);

        if let Some(ref vd) = visitor_data {
            req = req.header("X-Goog-Visitor-Id", vd);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("Native YouTube API request failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Native YouTube API HTTP {}", resp.status()));
        }

        let root: Value = resp
            .json()
            .await
            .map_err(|e| format!("Native YouTube API invalid JSON: {e}"))?;

        let play_status = root
            .pointer("/playabilityStatus/status")
            .and_then(|v| v.as_str())
            .unwrap_or("UNKNOWN");

        if play_status != "OK" {
            let reason = root
                .pointer("/playabilityStatus/reason")
                .and_then(|v| v.as_str())
                .unwrap_or(play_status);
            return Err(format!("PERMANENT_OR_FALLBACK:{play_status}: {reason}"));
        }

        let normalized = normalize_innertube_player_to_ytdlp_json(video_id, &root)
            .ok_or_else(|| "No direct stream URLs returned by native InnerTube API".to_string())?;

        let fmt_count = normalized
            .get("formats")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        logger::ok(
            "native",
            None,
            format!(
                "YouTube VISIONOS resolved id={video_id} formats={fmt_count} [+{}]",
                logger::fmt_elapsed(t0.elapsed())
            ),
        );
        Ok(normalized)
    }

    /// Indexes a YouTube playlist cleanly via InnerTube `browse` API in ~500ms (zero yt-dlp spawn).
    pub async fn index_playlist(
        &self,
        playlist_id: &str,
        source_url: &str,
    ) -> Result<MediaIndexResult, String> {
        let t0 = Instant::now();
        let browse_id = if playlist_id.starts_with("VL") {
            playlist_id.to_string()
        } else {
            format!("VL{playlist_id}")
        };

        let payload = json!({
            "browseId": browse_id,
            "context": {
                "client": {
                    "clientName": "WEB",
                    "clientVersion": "2.20250301.00.00",
                    "hl": "en",
                    "gl": "US"
                }
            }
        });

        let resp = self
            .client
            .post("https://www.youtube.com/youtubei/v1/browse?prettyPrint=false")
            .header(reqwest::header::USER_AGENT, WEB_USER_AGENT)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("Native playlist request failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Native playlist HTTP {}", resp.status()));
        }

        let root: Value = resp
            .json()
            .await
            .map_err(|e| format!("Native playlist invalid JSON: {e}"))?;

        let result = parse_innertube_playlist_json(&root, source_url)
            .ok_or_else(|| "No playable entries found in native playlist response".to_string())?;

        logger::ok(
            "native",
            None,
            format!(
                "PLAYLIST indexed natively \"{}\": {} playable entries [+{}]",
                result.title,
                result.entries.len(),
                logger::fmt_elapsed(t0.elapsed())
            ),
        );
        Ok(result)
    }
}

pub fn extract_youtube_video_id(raw_url: &str) -> Option<String> {
    let trimmed = raw_url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !lower.contains("youtube.com") && !lower.contains("youtu.be") {
        return None;
    }

    let after_scheme = trimmed.split("://").nth(1)?;
    let (host_port, rest) = match after_scheme.find('/') {
        Some(idx) => (&after_scheme[..idx], &after_scheme[idx..]),
        None => (after_scheme, ""),
    };
    let host = host_port
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();

    let candidate = if host == "youtu.be" || host.ends_with(".youtu.be") {
        rest.trim_start_matches('/')
            .split(['/', '?', '#', '&'])
            .next()
            .unwrap_or("")
    } else if host == "youtube.com" || host.ends_with(".youtube.com") {
        let (path, query) = match rest.split_once('?') {
            Some((p, q)) => (p, q.split('#').next().unwrap_or("")),
            None => (rest.split('#').next().unwrap_or(rest), ""),
        };
        if path == "/watch" || path == "/watch/" {
            query
                .split('&')
                .find_map(|pair| pair.strip_prefix("v="))
                .unwrap_or("")
        } else if let Some(after) = path
            .strip_prefix("/shorts/")
            .or_else(|| path.strip_prefix("/embed/"))
            .or_else(|| path.strip_prefix("/live/"))
        {
            after.split(['/', '?', '#']).next().unwrap_or("")
        } else {
            ""
        }
    } else {
        ""
    };

    if is_valid_yt_video_id(candidate) {
        Some(candidate.to_string())
    } else {
        None
    }
}

pub fn extract_youtube_playlist_id(raw_url: &str) -> Option<String> {
    let trimmed = raw_url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !lower.contains("youtube.com") && !lower.contains("youtu.be") {
        return None;
    }
    let query = trimmed.split_once('?')?.1.split('#').next().unwrap_or("");
    let list_val = query
        .split('&')
        .find_map(|pair| pair.strip_prefix("list="))?
        .trim();
    if list_val.len() >= 10
        && list_val
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        Some(list_val.to_string())
    } else {
        None
    }
}

fn is_valid_yt_video_id(id: &str) -> bool {
    id.len() == 11
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn extract_json_string_field(text: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\":\"");
    let pos = text.find(&needle)?;
    let after = &text[pos + needle.len()..];
    let end = after.find('"')?;
    let val = &after[..end];
    if val.is_empty() {
        None
    } else {
        Some(val.to_string())
    }
}

fn extract_visitor_data_from_sw_data(body: &str) -> Option<String> {
    // sw.js_data begins with ")]}'\n" followed by a JSON array containing visitorData at [0][2][0][0][13]
    let json_start = body.find('[')?;
    let val: Value = serde_json::from_str(&body[json_start..]).ok()?;
    let vd = val
        .pointer("/0/2/0/0/13")
        .and_then(|v| v.as_str())
        .filter(|s| s.len() >= 10)?;
    Some(vd.to_string())
}

fn parse_mime_ext_and_codecs(mime_type: &str) -> (String, String, String) {
    // Example: `video/mp4; codecs="avc1.640028"` or `audio/webm; codecs="opus"`
    let lower = mime_type.to_ascii_lowercase();
    let media_part = lower.split(';').next().unwrap_or("").trim();
    let is_audio = media_part.starts_with("audio/");
    let is_video = media_part.starts_with("video/");

    let ext = match media_part {
        "audio/mp4" => "m4a",
        "audio/webm" => "webm",
        "audio/ogg" => "ogg",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/3gpp" => "3gp",
        _ if is_audio => "m4a",
        _ => "mp4",
    }
    .to_string();

    let codecs = if let Some(cpos) = lower.find("codecs=") {
        let after = lower[cpos + 7..].trim();
        after
            .trim_matches('"')
            .trim_matches('\'')
            .split('"')
            .next()
            .unwrap_or("")
            .trim()
            .to_string()
    } else {
        String::new()
    };

    if is_audio {
        let acodec = if codecs.is_empty() {
            ext.clone()
        } else {
            codecs
        };
        (ext, "none".to_string(), acodec)
    } else if is_video {
        let parts: Vec<&str> = codecs
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        if parts.len() >= 2 {
            (ext, parts[0].to_string(), parts[1].to_string())
        } else {
            let vcodec = parts.first().copied().unwrap_or("avc1").to_string();
            (ext, vcodec, "none".to_string())
        }
    } else {
        (ext, "none".to_string(), "none".to_string())
    }
}

fn normalize_innertube_player_to_ytdlp_json(video_id: &str, root: &Value) -> Option<Value> {
    let details = root.get("videoDetails")?;
    let title = details
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("YouTube Video");
    let uploader = details
        .get("author")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let duration = details
        .get("lengthSeconds")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .or_else(|| details.get("lengthSeconds").and_then(|v| v.as_f64()))
        .unwrap_or(0.0);
    let thumbnail = details
        .pointer("/thumbnail/thumbnails")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let streaming = root.get("streamingData")?;
    let mut normalized_formats: Vec<Value> = Vec::new();

    for list_key in ["adaptiveFormats", "formats"] {
        let is_muxed_list = list_key == "formats";
        let Some(arr) = streaming.get(list_key).and_then(|v| v.as_array()) else {
            continue;
        };
        for f in arr {
            let Some(url) = f.get("url").and_then(|v| v.as_str()) else {
                continue;
            };
            if !url.starts_with("http://") && !url.starts_with("https://") {
                continue;
            }
            let mime = f
                .get("mimeType")
                .and_then(|v| v.as_str())
                .unwrap_or("video/mp4");
            let (ext, vcodec, mut acodec) = parse_mime_ext_and_codecs(mime);
            if is_muxed_list && acodec == "none" && vcodec != "none" {
                acodec = "mp4a.40.2".to_string();
            }

            let height = f.get("height").and_then(|v| v.as_u64()).unwrap_or(0);
            let bitrate = f
                .get("averageBitrate")
                .or_else(|| f.get("bitrate"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let tbr = bitrate / 1000.0;
            let filesize = f
                .get("contentLength")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<u64>().ok())
                .or_else(|| f.get("contentLength").and_then(|v| v.as_u64()))
                .unwrap_or(0);
            let itag = f.get("itag").and_then(|v| v.as_u64()).unwrap_or(0);

            normalized_formats.push(json!({
                "format_id": itag.to_string(),
                "url": url,
                "ext": ext,
                "vcodec": vcodec,
                "acodec": acodec,
                "height": height,
                "tbr": tbr,
                "filesize": filesize,
                "protocol": "https",
                "http_headers": {
                    "User-Agent": VISIONOS_USER_AGENT
                }
            }));
        }
    }

    if normalized_formats.is_empty() {
        return None;
    }

    Some(json!({
        "id": video_id,
        "title": title,
        "uploader": uploader,
        "duration": duration,
        "thumbnail": thumbnail,
        "http_headers": {
            "User-Agent": VISIONOS_USER_AGENT
        },
        "formats": normalized_formats,
        "_tl_native": true
    }))
}

fn parse_duration_text(text: &str) -> u64 {
    let clean = text.trim();
    let parts: Vec<u64> = clean
        .split(':')
        .filter_map(|p| p.trim().parse::<u64>().ok())
        .collect();
    match parts.as_slice() {
        [m, s] => m * 60 + s,
        [h, m, s] => h * 3600 + m * 60 + s,
        _ => 0,
    }
}

fn collect_playlist_entries(
    val: &Value,
    seen: &mut HashSet<String>,
    out: &mut Vec<MediaEntry>,
) {
    match val {
        Value::Object(map) => {
            // 1. Modern 2026 YouTube `lockupViewModel`
            if let Some(lvm) = map.get("lockupViewModel").and_then(|v| v.as_object()) {
                let vid = lvm
                    .get("contentId")
                    .and_then(|v| v.as_str())
                    .or_else(|| {
                        lvm.get("rendererContext")
                            .and_then(|r| r.pointer("/commandContext/onTap/innertubeCommand/watchEndpoint/videoId"))
                            .and_then(|v| v.as_str())
                    })
                    .or_else(|| {
                        // Also check thumbnail animationActivationTargetId
                        lvm.get("contentImage")
                            .and_then(|c| c.pointer("/thumbnailViewModel/overlays/0/thumbnailBottomOverlayViewModel/badges/0/thumbnailBadgeViewModel/animationActivationTargetId"))
                            .and_then(|v| v.as_str())
                    });

                if let Some(video_id) = vid.filter(|id| is_valid_yt_video_id(id)) {
                    let raw_title = lvm
                        .get("metadata")
                        .and_then(|m| m.pointer("/lockupMetadataViewModel/title/content"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    if !raw_title.is_empty()
                        && raw_title != "[Deleted video]"
                        && raw_title != "[Private video]"
                        && seen.insert(video_id.to_string())
                    {
                        let thumb = lvm
                            .get("contentImage")
                            .and_then(|c| c.pointer("/thumbnailViewModel/image/sources"))
                            .and_then(|v| v.as_array())
                            .and_then(|arr| arr.last())
                            .and_then(|s| s.get("url"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let dur_text = lvm
                            .get("contentImage")
                            .and_then(|c| c.pointer("/thumbnailViewModel/overlays/0/thumbnailBottomOverlayViewModel/badges/0/thumbnailBadgeViewModel/text"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let idx = out.len() + 1;
                        out.push(MediaEntry {
                            id: video_id.to_string(),
                            index: idx,
                            title: strip_emojis_and_clean(raw_title, 90),
                            url: format!("https://www.youtube.com/watch?v={video_id}"),
                            duration_secs: parse_duration_text(dur_text),
                            thumbnail: thumb,
                        });
                    }
                }
            }

            // 2. Classic `playlistVideoRenderer`
            if let Some(pvr) = map.get("playlistVideoRenderer").and_then(|v| v.as_object()) {
                if let Some(video_id) = pvr
                    .get("videoId")
                    .and_then(|v| v.as_str())
                    .filter(|id| is_valid_yt_video_id(id))
                {
                    let raw_title = pvr
                        .get("title")
                        .and_then(|t| {
                            t.pointer("/runs/0/text")
                                .or_else(|| t.get("simpleText"))
                                .and_then(|v| v.as_str())
                        })
                        .unwrap_or("");
                    if !raw_title.is_empty()
                        && raw_title != "[Deleted video]"
                        && raw_title != "[Private video]"
                        && seen.insert(video_id.to_string())
                    {
                        let thumb = pvr
                            .get("thumbnail")
                            .and_then(|t| t.get("thumbnails"))
                            .and_then(|v| v.as_array())
                            .and_then(|arr| arr.last())
                            .and_then(|s| s.get("url"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let duration_secs = pvr
                            .get("lengthSeconds")
                            .and_then(|v| v.as_str())
                            .and_then(|s| s.parse::<u64>().ok())
                            .or_else(|| {
                                pvr.get("lengthText")
                                    .and_then(|lt| lt.get("simpleText"))
                                    .and_then(|v| v.as_str())
                                    .map(parse_duration_text)
                            })
                            .unwrap_or(0);
                        let idx = out.len() + 1;
                        out.push(MediaEntry {
                            id: video_id.to_string(),
                            index: idx,
                            title: strip_emojis_and_clean(raw_title, 90),
                            url: format!("https://www.youtube.com/watch?v={video_id}"),
                            duration_secs,
                            thumbnail: thumb,
                        });
                    }
                }
            }

            for v in map.values() {
                collect_playlist_entries(v, seen, out);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_playlist_entries(item, seen, out);
            }
        }
        _ => {}
    }
}

fn parse_innertube_playlist_json(root: &Value, source_url: &str) -> Option<MediaIndexResult> {
    let mut seen = HashSet::new();
    let mut entries = Vec::new();
    collect_playlist_entries(root, &mut seen, &mut entries);
    if entries.is_empty() {
        return None;
    }

    let raw_title = root
        .pointer("/metadata/playlistMetadataRenderer/title")
        .and_then(|v| v.as_str())
        .or_else(|| {
            root.pointer("/header/playlistHeaderRenderer/title/simpleText")
                .and_then(|v| v.as_str())
        })
        .unwrap_or("YouTube Playlist");

    let raw_uploader = root
        .pointer("/header/playlistHeaderRenderer/ownerText/runs/0/text")
        .and_then(|v| v.as_str())
        .or_else(|| {
            root.pointer("/header/pageHeaderRenderer/content/pageHeaderViewModel/metadata/contentMetadataViewModel/metadataRows/0/metadataParts/0/text/content")
                .and_then(|v| v.as_str())
        })
        .unwrap_or("");

    let uploader = if raw_uploader.trim().is_empty() {
        String::new()
    } else {
        strip_emojis_and_clean(raw_uploader, 60)
    };

    Some(MediaIndexResult {
        kind: "playlist".to_string(),
        title: strip_emojis_and_clean(raw_title, 90),
        uploader,
        source_url: source_url.to_string(),
        available_heights: vec![2160, 1440, 1080, 720, 480, 360],
        entries,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_youtube_video_and_playlist_ids() {
        assert_eq!(
            extract_youtube_video_id("https://www.youtube.com/watch?v=vNlpgORSV7k&list=PL123"),
            Some("vNlpgORSV7k".to_string())
        );
        assert_eq!(
            extract_youtube_video_id("https://youtu.be/KSrHXypnbd8?si=abc"),
            Some("KSrHXypnbd8".to_string())
        );
        assert_eq!(
            extract_youtube_video_id("https://www.youtube.com/shorts/IE4gZ9smLkk"),
            Some("IE4gZ9smLkk".to_string())
        );
        assert_eq!(
            extract_youtube_video_id("https://www.youtube.com/playlist?list=PLKIR83tEuSMqdYkHynWf5s3Msdc5nAr9d"),
            None
        );
        assert_eq!(
            extract_youtube_playlist_id("https://www.youtube.com/playlist?list=PLKIR83tEuSMqdYkHynWf5s3Msdc5nAr9d"),
            Some("PLKIR83tEuSMqdYkHynWf5s3Msdc5nAr9d".to_string())
        );
    }

    #[test]
    fn normalizes_visionos_player_response_and_parses_lockup_playlist() {
        let player = json!({
            "playabilityStatus": { "status": "OK" },
            "videoDetails": {
                "title": "Test Song",
                "author": "Artist",
                "lengthSeconds": "240",
                "thumbnail": { "thumbnails": [{ "url": "https://i.ytimg.com/vi/KSrHXypnbd8/hqdefault.jpg" }] }
            },
            "streamingData": {
                "adaptiveFormats": [
                    {
                        "itag": 137,
                        "url": "https://rr1.googlevideo.com/videoplayback?itag=137",
                        "mimeType": "video/mp4; codecs=\"avc1.640028\"",
                        "height": 1080,
                        "bitrate": 2400000,
                        "contentLength": "30000000"
                    },
                    {
                        "itag": 251,
                        "url": "https://rr1.googlevideo.com/videoplayback?itag=251",
                        "mimeType": "audio/webm; codecs=\"opus\"",
                        "bitrate": 140000,
                        "contentLength": "4600000"
                    }
                ]
            }
        });
        let norm = normalize_innertube_player_to_ytdlp_json("KSrHXypnbd8", &player).unwrap();
        let fmts = norm["formats"].as_array().unwrap();
        assert_eq!(fmts.len(), 2);
        assert_eq!(fmts[0]["ext"], "mp4");
        assert_eq!(fmts[0]["height"], 1080);
        assert_eq!(fmts[1]["ext"], "webm");
        assert_eq!(fmts[1]["vcodec"], "none");
        assert_eq!(fmts[1]["acodec"], "opus");

        let pl_json = json!({
            "metadata": { "playlistMetadataRenderer": { "title": "Nostalgia" } },
            "contents": [
                {
                    "lockupViewModel": {
                        "contentId": "KSrHXypnbd8",
                        "contentImage": {
                            "thumbnailViewModel": {
                                "image": { "sources": [{ "url": "https://i.ytimg.com/vi/KSrHXypnbd8/hqdefault.jpg" }] },
                                "overlays": [{ "thumbnailBottomOverlayViewModel": { "badges": [{ "thumbnailBadgeViewModel": { "text": "5:18" } }] } }]
                            }
                        },
                        "metadata": { "lockupMetadataViewModel": { "title": { "content": "Touch Me" } } }
                    }
                }
            ]
        });
        let pl = parse_innertube_playlist_json(&pl_json, "https://www.youtube.com/playlist?list=PL123").unwrap();
        assert_eq!(pl.title, "Nostalgia");
        assert_eq!(pl.entries.len(), 1);
        assert_eq!(pl.entries[0].title, "Touch Me");
        assert_eq!(pl.entries[0].duration_secs, 318);
    }
}
