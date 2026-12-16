use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub const APP_BUILD_VERSION: &str = "0.1.0-beta.2";
pub const APP_RELEASE_CHANNEL: &str = "Public Beta";
pub const GITHUB_REPO_SLUG: &str = "TeaAndCuriosity/ThreadLink";
pub const MS_STORE_URL: &str = "https://apps.microsoft.com/detail/9PFF8G3PQ4C0";
pub const MS_STORE_PROTOCOL_URL: &str = "ms-windows-store://pdp/?productid=9PFF8G3PQ4C0";

/// Detect whether Thread Link is running inside a Windows MSIX / Microsoft Store package.
/// Uses dynamic lookup of `GetCurrentPackageFullName` so Windows 7/8 builds never fail to load.
#[cfg(target_os = "windows")]
pub fn is_msix_store_mode() -> bool {
    type GetModuleHandleAFn = unsafe extern "system" fn(*const u8) -> *mut core::ffi::c_void;
    type GetProcAddressFn =
        unsafe extern "system" fn(*mut core::ffi::c_void, *const u8) -> *mut core::ffi::c_void;
    type GetCurrentPackageFullNameFn = unsafe extern "system" fn(*mut u32, *mut u16) -> i32;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleA(lpModuleName: *const u8) -> *mut core::ffi::c_void;
        fn GetProcAddress(
            hModule: *mut core::ffi::c_void,
            lpProcName: *const u8,
        ) -> *mut core::ffi::c_void;
    }

    let _unused: (GetModuleHandleAFn, GetProcAddressFn) = (GetModuleHandleA, GetProcAddress);
    let has_package = unsafe {
        let h_k32 = GetModuleHandleA(b"kernel32.dll\0".as_ptr());
        if !h_k32.is_null() {
            let proc = GetProcAddress(h_k32, b"GetCurrentPackageFullName\0".as_ptr());
            if !proc.is_null() {
                let func: GetCurrentPackageFullNameFn = core::mem::transmute(proc);
                let mut len: u32 = 0;
                let rc = func(&mut len, core::ptr::null_mut());
                // ERROR_INSUFFICIENT_BUFFER (122) or ERROR_SUCCESS (0) indicates an active MSIX identity
                rc == 122 || rc == 0
            } else {
                false
            }
        } else {
            false
        }
    };
    if has_package {
        return true;
    }

    let dir = current_exe_dir();
    let dir_str = dir.to_string_lossy().to_ascii_lowercase();
    dir.join("AppxManifest.xml").is_file()
        || (dir_str.contains("windowsapps") && dir_str.contains("threadlink"))
}

#[cfg(not(target_os = "windows"))]
pub fn is_msix_store_mode() -> bool {
    false
}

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
    if is_msix_store_mode() {
        return false;
    }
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

pub fn sanitize_task_id(task_id: &str) -> String {
    let cleaned: String = task_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    if cleaned.is_empty() {
        "task".to_string()
    } else {
        cleaned
    }
}

/// Root temporary staging directory for in-progress download parts.
/// Standard builds use C:\Users\<user>\AppData\Local\... so user destination folders stay clean;
/// Portable builds stay self-contained inside `<exe_dir>/data/temp`.
pub fn temp_root_dir(app: &AppHandle) -> PathBuf {
    let base = if is_portable_mode() {
        app_data_dir(app)
    } else {
        app.path()
            .app_local_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir().join("ThreadLink"))
    };
    let dir = base.join("temp");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn task_temp_dir(app: &AppHandle, task_id: &str) -> PathBuf {
    let dir = temp_root_dir(app).join(sanitize_task_id(task_id));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub async fn move_file_to_dest(
    src: &std::path::Path,
    dest: &std::path::Path,
) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Failed to create destination folder: {e}"))?;
    }
    let _ = tokio::fs::remove_file(dest).await;
    if tokio::fs::rename(src, dest).await.is_ok() {
        return Ok(());
    }
    tokio::fs::copy(src, dest)
        .await
        .map_err(|e| format!("Failed saving completed file to destination: {e}"))?;
    let _ = tokio::fs::remove_file(src).await;
    Ok(())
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
    pub is_store: bool,
    pub edition: String,
    pub exe_dir: String,
    pub data_dir: String,
    pub os_label: String,
    pub is_legacy_windows: bool,
    pub repo_url: String,
    pub store_url: String,
}

#[tauri::command]
pub fn get_runtime_info(app: AppHandle) -> AppRuntimeInfo {
    let store = is_msix_store_mode();
    let portable = is_portable_mode();
    let (os_label, is_legacy) = windows_os_info();
    let exe_dir = current_exe_dir();
    let data_dir = app_data_dir(&app);

    AppRuntimeInfo {
        version: APP_BUILD_VERSION.to_string(),
        release_channel: APP_RELEASE_CHANNEL.to_string(),
        is_portable: portable,
        is_store: store,
        edition: if store {
            "Microsoft Store".to_string()
        } else if portable {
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
        store_url: MS_STORE_URL.to_string(),
    }
}
