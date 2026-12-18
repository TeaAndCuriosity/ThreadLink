mod bridge;
mod clipboard;
mod downloader;
mod file_icons;
mod icon_packs;
mod logger;
mod media_engine;
mod native_media;
mod paths;
mod plugins;
mod settings;
mod transfer_utils;
mod updater;
mod window_state;

pub use paths::configure_portable_environment;
use logger::{get_log_info, log_client_event, open_logs_folder};
use paths::get_runtime_info;
use updater::{check_for_updates, consume_post_update_notice, download_and_install_update};

use bridge::{
    get_bridge_browsers, get_extension_paths, set_bridge_browsers, spawn_bridge_server,
    BridgeBrowserState,
};
use clipboard::{read_clipboard_text, spawn_playlist_monitor, write_clipboard_text};

use downloader::{
    ensure_category_folders, pause_download, probe_url, start_download, DownloadManagerState,
};
use file_icons::{get_file_type_icons, FileIconCache};
use icon_packs::{import_icon_pack, list_icon_packs, remove_icon_pack};
use media_engine::{
    check_media_tools, index_media_url, install_ytdlp, prewarm_media_urls, start_media_download,
    stop_media_download, MediaEngineState,
};
use transfer_utils::BandwidthLimiter;
use plugins::{
    browse_and_install_plugin, index_plugins_from_source, install_indexed_plugins,
    install_plugin_from_json, list_plugins, remove_plugin, toggle_plugin,
};
use serde::{Deserialize, Serialize};
use settings::{
    load_engine_config, load_settings, save_engine_config, save_settings as persist_settings,
    AppSettings, StoredEngineConfig, ThemePreference,
};
use std::path::PathBuf;
use tauri::menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DefaultPaths {
    download_dir: String,
}

#[tauri::command]
fn get_settings(app: AppHandle) -> AppSettings {
    load_settings(&app)
}

#[tauri::command]
fn save_settings(app: AppHandle, new_settings: AppSettings) -> Result<AppSettings, String> {
    persist_settings(&app, &new_settings)?;
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_always_on_top(new_settings.always_on_top);
    }
    Ok(new_settings)
}

#[tauri::command]
fn get_engine_config(app: AppHandle) -> Option<StoredEngineConfig> {
    load_engine_config(&app)
}

#[tauri::command]
fn save_engine_config_cmd(
    app: AppHandle,
    limiter: tauri::State<'_, BandwidthLimiter>,
    media_state: tauri::State<'_, MediaEngineState>,
    config: StoredEngineConfig,
) -> Result<(), String> {
    limiter.set_limit_kbps(config.speed_limit_kbps);
    media_state.set_native_engine(config.media_engine_mode != "ytdlp");
    save_engine_config(&app, &config)
}

#[tauri::command]
fn get_default_paths(app: AppHandle) -> DefaultPaths {
    let download_dir = app
        .path()
        .download_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("ThreadLink");

    DefaultPaths {
        download_dir: download_dir.to_string_lossy().to_string(),
    }
}

#[tauri::command]
async fn browse_folder(app: AppHandle, title: String) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title(&title)
        .pick_folder(move |folder| {
            let _ = tx.send(folder.map(|p| p.to_string()));
        });
    Ok(rx.recv().ok().flatten())
}

#[tauri::command]
fn open_folder_path(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    #[cfg(target_os = "windows")]
    {
        if target.is_file() {
            std::process::Command::new("explorer")
                .args(["/select,", &target.to_string_lossy()])
                .spawn()
                .map_err(|e| e.to_string())?;
            return Ok(());
        }
    }
    let dir = if target.is_file() {
        target.parent().unwrap_or(&target).to_path_buf()
    } else {
        target
    };
    if !dir.exists() {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn open_file_path(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err("File not found on disk".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &target.to_string_lossy()])
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn open_with_dialog(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err("File not found on disk".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32.exe")
            .args([
                "shell32.dll,OpenAs_RunDLL",
                target.to_string_lossy().as_ref(),
            ])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn rename_downloaded_file(old_path: String, new_name: String) -> Result<String, String> {
    let src = PathBuf::from(&old_path);
    let clean_name = new_name.trim();
    if clean_name.is_empty() {
        return Err("File name cannot be empty".to_string());
    }
    let parent = src
        .parent()
        .ok_or_else(|| "Invalid file path".to_string())?;
    let dest = if clean_name.contains('\\') || clean_name.contains('/') {
        PathBuf::from(clean_name)
    } else {
        parent.join(clean_name)
    };
    if let Some(dest_parent) = dest.parent() {
        let _ = std::fs::create_dir_all(dest_parent);
    }
    if src.exists() && src != dest {
        std::fs::rename(&src, &dest).map_err(|e| e.to_string())?;
    }
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
fn move_downloaded_file(old_path: String, target_dir: String) -> Result<String, String> {
    let src = PathBuf::from(old_path.trim());
    if !src.is_file() {
        return Err("Source file no longer exists on disk".to_string());
    }
    let file_name = src
        .file_name()
        .ok_or_else(|| "Invalid source file name".to_string())?;
    let dest_dir = PathBuf::from(target_dir.trim());
    std::fs::create_dir_all(&dest_dir)
        .map_err(|e| format!("Could not create target folder: {e}"))?;
    let dest = dest_dir.join(file_name);
    if src == dest {
        return Ok(dest.to_string_lossy().to_string());
    }
    // Try fast atomic rename first; fall back to copy + remove across different drives (e.g. C: -> D:)
    if std::fs::rename(&src, &dest).is_err() {
        std::fs::copy(&src, &dest)
            .map_err(|e| format!("Could not move file: {e}"))?;
        let _ = std::fs::remove_file(&src);
    }
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
fn inspect_saved_files(paths: Vec<String>) -> std::collections::HashMap<String, u64> {
    let mut out = std::collections::HashMap::new();
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p = PathBuf::from(trimmed);
        if p.is_file() {
            if let Ok(meta) = std::fs::metadata(&p) {
                if meta.len() > 0 {
                    out.insert(raw, meta.len());
                }
            }
        }
    }
    out
}

#[tauri::command]
fn delete_downloaded_files(paths: Vec<String>) -> Result<usize, String> {
    let mut deleted = 0usize;
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p = PathBuf::from(trimmed);
        if p.is_file() {
            std::fs::remove_file(&p)
                .map_err(|e| format!("Could not delete '{}': {e}", p.display()))?;
            deleted += 1;
        }
    }
    Ok(deleted)
}

#[tauri::command]
async fn cleanup_task_temp(
    app: AppHandle,
    dl_state: tauri::State<'_, DownloadManagerState>,
    media_state: tauri::State<'_, MediaEngineState>,
    task_id: String,
    partial_path: Option<String>,
) -> Result<(), String> {
    if let Some(flag) = dl_state.active_flags.lock().await.get(&task_id).cloned() {
        flag.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    if let Some(flag) = media_state.cancel_flags.lock().await.get(&task_id).cloned() {
        flag.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    let pid_opt = {
        let mut map = media_state.active_pids.lock().await;
        map.remove(&task_id)
    };
    if let Some(pid) = pid_opt {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .creation_flags(0x0800_0000)
                .status();
        }
    }

    // Small settle delay so worker file handles close before removing temp parts
    tokio::time::sleep(std::time::Duration::from_millis(140)).await;

    let temp_dir = paths::task_temp_dir(&app, &task_id);
    if temp_dir.exists() {
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    if let Some(raw_p) = partial_path {
        let trimmed = raw_p.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                let _ = std::fs::remove_file(&p);
            }
            if let Some(parent) = p.parent() {
                let legacy_prefix = format!(
                    ".tl_{}_",
                    task_id
                        .chars()
                        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                        .collect::<String>()
                );
                if let Ok(entries) = std::fs::read_dir(parent) {
                    for ent in entries.flatten() {
                        let name = ent.file_name().to_string_lossy().to_string();
                        if name.starts_with(&legacy_prefix) {
                            let _ = std::fs::remove_file(ent.path());
                        }
                    }
                }
            }
        }
    }

    Ok(())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://")
        && !url.starts_with("http://")
        && !url.starts_with("ms-windows-store://")
    {
        return Err("Only http/https or Microsoft Store URLs are allowed".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &url])
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn open_options_window(app: AppHandle) -> Result<(), String> {
    open_subwindow(
        app,
        "options".to_string(),
        "Thread Link Options".to_string(),
        780.0,
        520.0,
        560.0,
        380.0,
        true,
    )
    .await
}

fn theme_window_background(app: &AppHandle) -> Color {
    match load_settings(app).theme {
        ThemePreference::Dark => Color(32, 32, 32, 255),
        ThemePreference::Light | ThemePreference::System => Color(243, 243, 243, 255),
    }
}

#[tauri::command]
async fn open_subwindow(
    app: AppHandle,
    label: String,
    title: String,
    width: f64,
    height: f64,
    min_width: f64,
    min_height: f64,
    resizable: bool,
) -> Result<(), String> {
    if label == "media-picker" {
        if let Some(add_win) = app.get_webview_window("add-url") {
            let _ = add_win.close();
        }
    }

    if let Some(existing) = app.get_webview_window(&label) {
        let is_popup = label == "confirm-download"
            || label == "details"
            || label == "download-complete"
            || label == "media-picker"
            || label == "update-check";
        if is_popup {
            let _ = existing.set_always_on_top(true);
        }
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        if label == "details" {
            if let Some(confirm_win) = app.get_webview_window("confirm-download") {
                let _ = confirm_win.close();
            }
        }
        if label == "download-complete" {
            if let Some(details_win) = app.get_webview_window("details") {
                let _ = details_win.close();
            }
        }
        if is_popup {
            let w = existing.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(220)).await;
                let _ = w.set_always_on_top(false);
            });
        }
        return Ok(());
    }

    let saved_logical =
        window_state::resolve_saved_subwindow_logical(&app, &label, min_width, min_height, resizable);

    let (init_w, init_h) = saved_logical
        .and_then(|(_, _, sz)| sz)
        .unwrap_or((width, height));

    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::default())
        .title(&title)
        .inner_size(init_w, init_h)
        .min_inner_size(min_width, min_height)
        .resizable(resizable)
        .decorations(false)
        .devtools(false)
        .browser_accelerator_keys(false)
        .zoom_hotkeys_enabled(false)
        .general_autofill_enabled(false)
        .background_color(theme_window_background(&app))
        .visible(false);

    if let Some((sx, sy, _)) = saved_logical {
        builder = builder.position(sx, sy);
    }

    let win = builder.build().map_err(|e| e.to_string())?;

    if saved_logical.is_none() {
        window_state::position_subwindow(&app, &win, &label, min_width, min_height, resizable);
    }

    // SubWindowShell calls `reveal_current_window` once React finishes mounting DOM + theme styles
    // so subwindows never flash an empty white WebView2 screen before content renders.
    // Re-lookup by label (instead of holding a stale HWND handle) so we never PostMessage a closed window.
    let fallback_app = app.clone();
    let fallback_label = label.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
        if let Some(w) = fallback_app.get_webview_window(&fallback_label) {
            if !w.is_visible().unwrap_or(true) {
                let _ = w.show();
                let _ = w.set_focus();
            }
        }
    });

    Ok(())
}

#[tauri::command]
fn close_subwindow(app: AppHandle, label: String) {
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.close();
    }
}

#[tauri::command]
fn minimize_to_manager(app: AppHandle, from_label: Option<String>) {
    if let Some(lbl) = from_label {
        if lbl != "main" {
            if let Some(sub) = app.get_webview_window(&lbl) {
                let _ = sub.close();
            }
        }
    }
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.unminimize();
        let _ = main_win.show();
        let _ = main_win.set_focus();
    }
}

#[tauri::command]
fn reveal_current_window(app: AppHandle, win: tauri::WebviewWindow) {
    let label = win.label().to_string();
    let is_popup = label == "confirm-download"
        || label == "details"
        || label == "download-complete"
        || label == "media-picker"
        || label == "update-check";
    if is_popup {
        let _ = win.set_always_on_top(true);
    }
    let _ = win.show();
    let _ = win.set_focus();
    if label == "details" {
        if let Some(confirm_win) = app.get_webview_window("confirm-download") {
            let _ = confirm_win.close();
        }
    }
    if label == "download-complete" {
        if let Some(details_win) = app.get_webview_window("details") {
            let _ = details_win.close();
        }
    }
    if is_popup {
        let app_c = app.clone();
        let label_c = label.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(220)).await;
            if let Some(w) = app_c.get_webview_window(&label_c) {
                let _ = w.set_always_on_top(false);
            }
        });
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PrepareFolderResult {
    resolved_dir: String,
    existed: bool,
    created: bool,
    used_fallback: bool,
    original_missing: Option<String>,
}

#[tauri::command]
fn prepare_save_folder(
    path: String,
    fallback_dir: String,
) -> Result<PrepareFolderResult, String> {
    let trimmed = path.trim();
    let target = PathBuf::from(trimmed);
    if !trimmed.is_empty() && target.exists() && target.is_dir() {
        return Ok(PrepareFolderResult {
            resolved_dir: trimmed.to_string(),
            existed: true,
            created: false,
            used_fallback: false,
            original_missing: None,
        });
    }

    if !trimmed.is_empty() && std::fs::create_dir_all(&target).is_ok() {
        return Ok(PrepareFolderResult {
            resolved_dir: trimmed.to_string(),
            existed: false,
            created: true,
            used_fallback: false,
            original_missing: Some(trimmed.to_string()),
        });
    }

    let fb_trimmed = fallback_dir.trim();
    let fb_path = PathBuf::from(fb_trimmed);
    std::fs::create_dir_all(&fb_path)
        .map_err(|e| format!("Could not create default folder {}: {}", fb_trimmed, e))?;

    Ok(PrepareFolderResult {
        resolved_dir: fb_trimmed.to_string(),
        existed: false,
        created: true,
        used_fallback: true,
        original_missing: if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        },
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EntryMenuCategory {
    id: String,
    label: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EntryContextMenuPayload {
    can_open_single_file: bool,
    has_folder: bool,
    single_selected: bool,
    selected_count: usize,
    can_resume_any: bool,
    can_pause_any: bool,
    can_enqueue_any: bool,
    can_dequeue_any: bool,
    double_click_action: String,
    categories: Vec<EntryMenuCategory>,
}

#[tauri::command]
fn show_entry_context_menu(
    app: AppHandle,
    window: tauri::WebviewWindow,
    payload: EntryContextMenuPayload,
) -> Result<(), String> {
    let open_item = MenuItemBuilder::with_id("ctx:open", "Open")
        .enabled(payload.can_open_single_file)
        .build(&app)
        .map_err(|e| e.to_string())?;
    let open_with_item = MenuItemBuilder::with_id("ctx:open_with", "Open with...")
        .enabled(payload.can_open_single_file)
        .build(&app)
        .map_err(|e| e.to_string())?;
    let open_folder_item = MenuItemBuilder::with_id("ctx:open_folder", "Open folder")
        .enabled(payload.has_folder)
        .build(&app)
        .map_err(|e| e.to_string())?;

    let rename_item = MenuItemBuilder::with_id("ctx:rename", "Move/Rename\tCtrl+M")
        .enabled(payload.single_selected)
        .build(&app)
        .map_err(|e| e.to_string())?;

    let has_selection = payload.selected_count > 0;

    let mut cat_sub = SubmenuBuilder::new(&app, "Move to category").enabled(has_selection);
    for cat in &payload.categories {
        let item = MenuItemBuilder::with_id(format!("ctx:move_cat:{}", cat.id), &cat.label)
            .enabled(has_selection)
            .build(&app)
            .map_err(|e| e.to_string())?;
        cat_sub = cat_sub.item(&item);
    }
    let move_cat_menu = cat_sub.build().map_err(|e| e.to_string())?;

    let redownload_item = MenuItemBuilder::with_id("ctx:redownload", "Redownload")
        .enabled(has_selection)
        .build(&app)
        .map_err(|e| e.to_string())?;
    let resume_item = MenuItemBuilder::with_id("ctx:resume", "Resume Download")
        .enabled(payload.can_resume_any)
        .build(&app)
        .map_err(|e| e.to_string())?;
    let stop_item = MenuItemBuilder::with_id("ctx:stop", "Stop Download")
        .enabled(payload.can_pause_any)
        .build(&app)
        .map_err(|e| e.to_string())?;

    let refresh_item = MenuItemBuilder::with_id("ctx:refresh_url", "Refresh download address")
        .enabled(payload.single_selected)
        .build(&app)
        .map_err(|e| e.to_string())?;
    let copy_label = if payload.selected_count > 1 {
        "Copy links"
    } else {
        "Copy link"
    };
    let copy_item = MenuItemBuilder::with_id("ctx:copy_link", copy_label)
        .enabled(has_selection)
        .build(&app)
        .map_err(|e| e.to_string())?;

    let remove_label = if payload.selected_count > 1 {
        format!("Remove ({})", payload.selected_count)
    } else {
        "Remove".to_string()
    };
    let remove_item = MenuItemBuilder::with_id("ctx:remove", remove_label)
        .enabled(has_selection)
        .build(&app)
        .map_err(|e| e.to_string())?;

    let queue_main = MenuItemBuilder::with_id("ctx:queue_main", "Main Queue")
        .enabled(payload.can_enqueue_any)
        .build(&app)
        .map_err(|e| e.to_string())?;
    let queue_start = MenuItemBuilder::with_id("ctx:queue_start", "Start Immediately")
        .enabled(payload.can_enqueue_any)
        .build(&app)
        .map_err(|e| e.to_string())?;
    let queue_menu = SubmenuBuilder::new(&app, "Add to download queue")
        .enabled(payload.can_enqueue_any)
        .item(&queue_main)
        .item(&queue_start)
        .build()
        .map_err(|e| e.to_string())?;

    let dequeue_item = MenuItemBuilder::with_id("ctx:dequeue", "Delete from queue")
        .enabled(payload.can_dequeue_any)
        .build(&app)
        .map_err(|e| e.to_string())?;

    let dbl_details = CheckMenuItemBuilder::with_id("ctx:dbl:details", "Show Live Transfer")
        .checked(payload.double_click_action == "details")
        .build(&app)
        .map_err(|e| e.to_string())?;
    let dbl_open_file = CheckMenuItemBuilder::with_id("ctx:dbl:open_file", "Open File")
        .checked(payload.double_click_action == "open_file")
        .build(&app)
        .map_err(|e| e.to_string())?;
    let dbl_open_folder = CheckMenuItemBuilder::with_id("ctx:dbl:open_folder", "Open Folder")
        .checked(payload.double_click_action == "open_folder")
        .build(&app)
        .map_err(|e| e.to_string())?;
    let dbl_menu = SubmenuBuilder::new(&app, "On Double click")
        .item(&dbl_details)
        .item(&dbl_open_file)
        .item(&dbl_open_folder)
        .build()
        .map_err(|e| e.to_string())?;

    let properties_item = MenuItemBuilder::with_id("ctx:properties", "Properties")
        .enabled(payload.single_selected)
        .build(&app)
        .map_err(|e| e.to_string())?;

    let menu = MenuBuilder::new(&app)
        .item(&open_item)
        .item(&open_with_item)
        .item(&open_folder_item)
        .separator()
        .item(&rename_item)
        .item(&move_cat_menu)
        .separator()
        .item(&redownload_item)
        .item(&resume_item)
        .item(&stop_item)
        .separator()
        .item(&refresh_item)
        .item(&copy_item)
        .separator()
        .item(&remove_item)
        .separator()
        .item(&queue_menu)
        .item(&dequeue_item)
        .separator()
        .item(&dbl_menu)
        .separator()
        .item(&properties_item)
        .build()
        .map_err(|e| e.to_string())?;

    window.popup_menu(&menu).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn exit_application(app: AppHandle) {
    logger::info("app", None, "Application exit requested");
    if let Some(flag) = app.try_state::<window_state::AppExitingFlag>() {
        flag.mark_exiting();
    }
    app.exit(0);
}

fn restore_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(DownloadManagerState::new())
        .manage(MediaEngineState::new())
        .manage(BandwidthLimiter::new(0))
        .manage(FileIconCache::new())
        .manage(window_state::AppExitingFlag::new())
        .on_window_event(window_state::handle_window_event)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if let Some(action) = id.strip_prefix("ctx:") {
                let _ = app.emit("context-menu://action", action.to_string());
                return;
            }
            match id {
                "tray:show" => restore_main_window(app),
                "tray:add-url" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = open_subwindow(
                            app_c,
                            "add-url".to_string(),
                            "Add New Download".to_string(),
                            520.0,
                            340.0,
                            440.0,
                            300.0,
                            false,
                        )
                        .await;
                    });
                }
                "tray:options" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = open_options_window(app_c).await;
                    });
                }
                "tray:exit" => {
                    if let Some(flag) = app.try_state::<window_state::AppExitingFlag>() {
                        flag.mark_exiting();
                    }
                    app.exit(0);
                }
                _ => {}
            }
        })
        .setup(|app| {
            logger::init(app.handle());
            app.manage(window_state::WindowStateStore::load(app.handle()));
            app.manage(BridgeBrowserState::load(app.handle()));
            let cfg = load_settings(app.handle());
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_background_color(Some(theme_window_background(app.handle())));
                let _ = win.set_always_on_top(cfg.always_on_top);
                window_state::restore_or_center_main(app.handle(), &win);
            }
            if let Ok(dl_dir) = app.path().download_dir() {
                ensure_category_folders(&dl_dir.join("ThreadLink"));
            }
            let engine_cfg = load_engine_config(app.handle());
            if let Some(ref cfg) = engine_cfg {
                if let Some(lim) = app.try_state::<BandwidthLimiter>() {
                    lim.set_limit_kbps(cfg.speed_limit_kbps);
                }
                if let Some(ms) = app.try_state::<MediaEngineState>() {
                    ms.set_native_engine(cfg.media_engine_mode != "ytdlp");
                }
            }
            let bridge_port = engine_cfg.map(|c| c.bridge_port).unwrap_or(47321);
            spawn_bridge_server(app.handle().clone(), bridge_port);
            spawn_playlist_monitor(app.handle().clone());

            // System Tray icon ("Show hidden icons") so closing the main window keeps downloads
            // and browser capture running silently in the background.
            let show_item =
                MenuItemBuilder::with_id("tray:show", "Show Thread Link").build(app)?;
            let add_item =
                MenuItemBuilder::with_id("tray:add-url", "Add URL...").build(app)?;
            let opts_item =
                MenuItemBuilder::with_id("tray:options", "Options...").build(app)?;
            let exit_item =
                MenuItemBuilder::with_id("tray:exit", "Exit Thread Link").build(app)?;
            let tray_menu = MenuBuilder::new(app)
                .item(&show_item)
                .item(&add_item)
                .item(&opts_item)
                .separator()
                .item(&exit_item)
                .build()?;

            let mut tray_builder = tauri::tray::TrayIconBuilder::with_id("main-tray")
                .tooltip("Thread Link — Running in background")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
                    match event {
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                        | TrayIconEvent::DoubleClick {
                            button: MouseButton::Left,
                            ..
                        } => {
                            restore_main_window(tray.app_handle());
                        }
                        _ => {}
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            get_engine_config,
            save_engine_config_cmd,
            get_default_paths,
            browse_folder,
            open_folder_path,
            open_file_path,
            open_with_dialog,
            rename_downloaded_file,
            move_downloaded_file,
            inspect_saved_files,
            prepare_save_folder,
            show_entry_context_menu,
            delete_downloaded_files,
            cleanup_task_temp,
            open_external_url,
            probe_url,
            start_download,
            pause_download,
            open_options_window,
            open_subwindow,
            close_subwindow,
            minimize_to_manager,
            reveal_current_window,
            get_file_type_icons,
            get_bridge_browsers,
            set_bridge_browsers,
            get_extension_paths,
            read_clipboard_text,
            write_clipboard_text,
            list_plugins,
            install_plugin_from_json,
            browse_and_install_plugin,
            index_plugins_from_source,
            install_indexed_plugins,
            toggle_plugin,
            remove_plugin,
            list_icon_packs,
            import_icon_pack,
            remove_icon_pack,
            check_media_tools,
            install_ytdlp,
            index_media_url,
            prewarm_media_urls,
            start_media_download,
            stop_media_download,
            get_runtime_info,
            get_log_info,
            open_logs_folder,
            log_client_event,
            check_for_updates,
            consume_post_update_notice,
            download_and_install_update,
            exit_application,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Thread Link");
}
