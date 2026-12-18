use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

static LAST_INTERNAL_CLIP: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn internal_clip_slot() -> &'static Mutex<Option<String>> {
    LAST_INTERNAL_CLIP.get_or_init(|| Mutex::new(None))
}

#[tauri::command]
pub fn read_clipboard_text() -> Result<String, String> {
    read_native_clipboard()
}

#[tauri::command]
pub fn write_clipboard_text(text: String) -> Result<(), String> {
    if let Ok(mut guard) = internal_clip_slot().lock() {
        *guard = Some(text.trim().to_string());
    }
    write_native_clipboard(&text)
}

pub fn extract_playlist_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(r) = lower.strip_prefix("https://") {
        r
    } else if let Some(r) = lower.strip_prefix("http://") {
        r
    } else {
        return None;
    };
    let (authority, path_and_query) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, ""),
    };
    if authority.is_empty() || !authority.contains('.') || authority.contains('@') {
        return None;
    }
    let host = authority.split(':').next().unwrap_or("");

    let is_yt = host == "youtu.be"
        || host.ends_with(".youtu.be")
        || host == "youtube.com"
        || host.ends_with(".youtube.com");
    if is_yt {
        let has_list_param = path_and_query.contains("?list=") || path_and_query.contains("&list=");
        let is_playlist_path = path_and_query.starts_with("/playlist");
        if is_playlist_path || has_list_param {
            // Require a non-empty list ID
            if let Some(pos) = path_and_query
                .find("?list=")
                .or_else(|| path_and_query.find("&list="))
            {
                let after = &path_and_query[pos + 6..];
                let list_id = after.split(['&', '#']).next().unwrap_or("");
                if list_id.len() >= 2 {
                    return Some(trimmed.to_string());
                }
            }
        }
        return None;
    }

    if (host == "soundcloud.com" || host.ends_with(".soundcloud.com"))
        && path_and_query.contains("/sets/")
    {
        return Some(trimmed.to_string());
    }
    if (host == "vimeo.com" || host.ends_with(".vimeo.com"))
        && (path_and_query.contains("/showcase/") || path_and_query.contains("/album/"))
    {
        return Some(trimmed.to_string());
    }
    if (host == "dailymotion.com" || host.ends_with(".dailymotion.com"))
        && path_and_query.contains("/playlist/")
    {
        return Some(trimmed.to_string());
    }
    if (host == "bilibili.com" || host.ends_with(".bilibili.com"))
        && (path_and_query.contains("/medialist/") || path_and_query.contains("/lists/"))
    {
        return Some(trimmed.to_string());
    }
    if host.ends_with(".bandcamp.com") && path_and_query.contains("/album/") {
        return Some(trimmed.to_string());
    }

    None
}

#[cfg(target_os = "windows")]
fn clipboard_sequence_number() -> u32 {
    #[link(name = "user32")]
    extern "system" {
        fn GetClipboardSequenceNumber() -> u32;
    }
    unsafe { GetClipboardSequenceNumber() }
}

#[cfg(not(target_os = "windows"))]
fn clipboard_sequence_number() -> u32 {
    0
}

pub fn spawn_playlist_monitor(app: AppHandle) {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        return;
    }

    #[cfg(target_os = "windows")]
    tauri::async_runtime::spawn(async move {
        // Snapshot the sequence number at launch so pre-existing clipboard contents never auto-popup on boot
        let mut last_seq = clipboard_sequence_number();
        let mut last_emitted: Option<(String, std::time::Instant)> = None;

        loop {
            tokio::time::sleep(std::time::Duration::from_millis(450)).await;
            let seq = clipboard_sequence_number();
            if seq == 0 || seq == last_seq {
                continue;
            }
            last_seq = seq;

            let Ok(text) = read_native_clipboard() else {
                continue;
            };
            let trimmed = text.trim();

            // Skip links that ThreadLink itself just copied via "Copy URL"
            if let Ok(mut guard) = internal_clip_slot().lock() {
                if guard.as_deref() == Some(trimmed) {
                    *guard = None;
                    continue;
                }
            }

            let Some(playlist_url) = extract_playlist_url(trimmed) else {
                continue;
            };

            // Avoid re-triggering on identical duplicate clipboard writes within 12s
            if let Some((ref prev_url, prev_at)) = last_emitted {
                if prev_url == &playlist_url && prev_at.elapsed().as_secs() < 12 {
                    continue;
                }
            }
            last_emitted = Some((playlist_url.clone(), std::time::Instant::now()));

            crate::logger::info(
                "clip",
                None,
                format!(
                    "Detected copied playlist link -> prompting Download Video / Playlist: {}",
                    crate::logger::short_url(&playlist_url)
                ),
            );
            let _ = app.emit("clipboard://playlist-url", playlist_url);
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn read_native_clipboard() -> Result<String, String> {
    Ok(String::new())
}

#[cfg(not(target_os = "windows"))]
fn write_native_clipboard(_text: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
fn read_native_clipboard() -> Result<String, String> {
    use std::ffi::c_void;
    use std::ptr::null_mut;

    const CF_UNICODETEXT: u32 = 13;

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(hwnd_new_owner: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn GetClipboardData(u_format: u32) -> *mut c_void;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalLock(h_mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(h_mem: *mut c_void) -> i32;
        fn GlobalSize(h_mem: *mut c_void) -> usize;
    }

    unsafe {
        if OpenClipboard(null_mut()) == 0 {
            return Err("Could not open system clipboard".to_string());
        }

        let handle = GetClipboardData(CF_UNICODETEXT);
        if handle.is_null() {
            CloseClipboard();
            return Ok(String::new());
        }

        let ptr = GlobalLock(handle) as *const u16;
        if ptr.is_null() {
            CloseClipboard();
            return Ok(String::new());
        }

        let max_u16 = GlobalSize(handle) / 2;
        let slice = std::slice::from_raw_parts(ptr, max_u16);
        let end = slice.iter().position(|&c| c == 0).unwrap_or(max_u16);
        let text = String::from_utf16_lossy(&slice[..end]);

        GlobalUnlock(handle);
        CloseClipboard();
        Ok(text)
    }
}

#[cfg(target_os = "windows")]
fn write_native_clipboard(text: &str) -> Result<(), String> {
    use std::ffi::c_void;
    use std::ptr::null_mut;

    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(hwnd_new_owner: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(u_format: u32, h_mem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(u_flags: u32, dw_bytes: usize) -> *mut c_void;
        fn GlobalLock(h_mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(h_mem: *mut c_void) -> i32;
        fn GlobalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let byte_len = wide.len() * 2;

    unsafe {
        if OpenClipboard(null_mut()) == 0 {
            return Err("Could not open system clipboard".to_string());
        }
        EmptyClipboard();

        let hmem = GlobalAlloc(GMEM_MOVEABLE, byte_len);
        if hmem.is_null() {
            CloseClipboard();
            return Err("Clipboard allocation failed".to_string());
        }

        let dst = GlobalLock(hmem) as *mut u16;
        if dst.is_null() {
            GlobalFree(hmem);
            CloseClipboard();
            return Err("Clipboard lock failed".to_string());
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), dst, wide.len());
        GlobalUnlock(hmem);

        if SetClipboardData(CF_UNICODETEXT, hmem).is_null() {
            GlobalFree(hmem);
            CloseClipboard();
            return Err("Failed to set clipboard data".to_string());
        }

        CloseClipboard();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_only_safe_playlist_urls() {
        assert!(extract_playlist_url("https://www.youtube.com/playlist?list=PLKIR83tEuSMqdYkHynWf5s3Msdc5nAr9d").is_some());
        assert!(extract_playlist_url("https://www.youtube.com/watch?v=KSrHXypnbd8&list=PLKIR83tEuSMqdYkHynWf5s3Msdc5nAr9d").is_some());
        assert!(extract_playlist_url("https://music.youtube.com/playlist?list=OLAK5uy_abc123").is_some());
        assert!(extract_playlist_url("https://soundcloud.com/artist/sets/my-mix").is_some());
        assert!(extract_playlist_url("https://www.youtube.com/watch?v=KSrHXypnbd8").is_none());
        assert!(extract_playlist_url("MySecretPassword123!").is_none());
        assert!(extract_playlist_url("https://user:pass@youtube.com/playlist?list=PL1234").is_none());
        assert!(extract_playlist_url("https://www.youtube.com/playlist?list=PL123\nextra line").is_none());
    }
}
