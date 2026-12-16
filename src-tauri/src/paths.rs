use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub const APP_BUILD_VERSION: &str = "0.1.0-beta.1";
pub const APP_RELEASE_CHANNEL: &str = "Public Beta";
pub const GITHUB_REPO_SLUG: &str = "TeaAndCuriosity/ThreadLink";

pub fn current_exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Detect whether Thread Link should run in self-contained Portable mode.
/// Portable mode triggers when `--portable` is passed, when a `portable.flag` / `.portable` /
/// `portable.txt` marker file sits next to `ThreadLink.exe`, or when a `data/` folder exists
/// next to the executable.
pub fn is_portable_mode() -> bool {
    if std::env::args().any(|a| a.eq_ignore_ascii_case("--portable")) {
        return true;
    }
    let dir = current_exe_dir();
    if dir.join("portable.flag").exists()
        || dir.join(".portable").exists()
        || dir.join("portable.txt").exists()
        || dir.join("data").is_dir()
    {
        return true;
    }
    // Also treat builds inside a folder explicitly named "Portable" as portable.
    dir.file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_ascii_lowercase().contains("portable"))
        .unwrap_or(false)
}

/// Called once in `main()` before Tauri initializes WebView2 so portable builds store
/// `localStorage` and browser cache inside `<exe_dir>/data/webview2` instead of `%LOCALAPPDATA%`.
pub fn configure_portable_environment() {
    if !is_portable_mode() {
        return;
    }
    let data_root = current_exe_dir().join("data");
    let webview_dir = data_root.join("webview2");
    let _ = std::fs::create_dir_all(&webview_dir);
    if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_dir);
    }
}

/// Unified app data directory: `<exe_dir>/data` in Portable mode, OS `AppData` otherwise.
pub fn app_data_dir(app: &AppHandle) -> PathBuf {
    if is_portable_mode() {
        let dir = current_exe_dir().join("data");
        let _ = std::fs::create_dir_all(&dir);
        return dir;
    }
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| current_exe_dir().join("data"));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn settings_store_path(app: &AppHandle) -> PathBuf {
    app_data_dir(app).join("settings.json")
}

/// Detect whether the host OS is older than Windows 10 (e.g. Windows 7 / 8 / 8.1) by reading
/// `CurrentMajorVersionNumber` and `CurrentBuildNumber` from the Windows NT registry key.
#[cfg(target_os = "windows")]
pub fn windows_os_info() -> (String, bool) {
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let mut cmd = Command::new("reg");
    cmd.args([
        "query",
        r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion",
        "/v",
        "CurrentBuildNumber",
    ]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let build_num: u32 = cmd
        .output()
        .ok()
        .and_then(|out| {
            let s = String::from_utf8_lossy(&out.stdout);
            s.lines()
                .find(|l| l.contains("CurrentBuildNumber"))
                .and_then(|l| l.split_whitespace().last())
                .and_then(|n| n.parse::<u32>().ok())
        })
        .unwrap_or(19045);

    if build_num >= 22000 {
        (format!("Windows 11 (Build {build_num})"), false)
    } else if build_num >= 10240 {
        (format!("Windows 10 (Build {build_num})"), false)
    } else if build_num >= 9200 {
        (format!("Windows 8 / 8.1 (Build {build_num})"), true)
    } else {
        (format!("Windows 7 / Legacy (Build {build_num})"), true)
    }
}

#[cfg(not(target_os = "windows"))]
pub fn windows_os_info() -> (String, bool) {
    ("Desktop".to_string(), false)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRuntimeInfo {
    pub version: String,
    pub release_channel: String,
    pub is_portable: bool,
    pub edition: String,
    pub exe_dir: String,
    pub data_dir: String,
    pub os_label: String,
    pub is_legacy_windows: bool,
    pub repo_url: String,
}

#[tauri::command]
pub fn get_runtime_info(app: AppHandle) -> AppRuntimeInfo {
    let portable = is_portable_mode();
    let (os_label, is_legacy) = windows_os_info();
    let exe_dir = current_exe_dir();
    let data_dir = app_data_dir(&app);

    AppRuntimeInfo {
        version: APP_BUILD_VERSION.to_string(),
        release_channel: APP_RELEASE_CHANNEL.to_string(),
        is_portable: portable,
        edition: if portable {
            "Portable Edition".to_string()
        } else if is_legacy {
            "Legacy Setup Edition".to_string()
        } else {
            "Installer Edition".to_string()
        },
        exe_dir: exe_dir.to_string_lossy().to_string(),
        data_dir: data_dir.to_string_lossy().to_string(),
        os_label,
        is_legacy_windows: is_legacy,
        repo_url: format!("https://github.com/{GITHUB_REPO_SLUG}"),
    }
}
