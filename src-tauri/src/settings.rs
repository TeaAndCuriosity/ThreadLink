use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

const SETTINGS_KEY: &str = "app_settings";
const ENGINE_CONFIG_KEY: &str = "download_engine_config";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ThemePreference {
    Dark,
    Light,
    System,
}

impl Default for ThemePreference {
    fn default() -> Self {
        Self::Light
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CornerStyle {
    Rounded,
    Sharp,
}

impl Default for CornerStyle {
    fn default() -> Self {
        Self::Rounded
    }
}

fn default_font_family() -> String {
    "Manrope".to_string()
}

fn default_icon_pack() -> String {
    "fluent".to_string()
}

fn default_accent_color() -> String {
    "blue".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default)]
    pub theme: ThemePreference,
    #[serde(default)]
    pub corner_style: CornerStyle,
    #[serde(default = "default_accent_color")]
    pub accent_color: String,
    #[serde(default)]
    pub always_on_top: bool,
    #[serde(default)]
    pub sidebar_default_collapsed: bool,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default = "default_icon_pack")]
    pub icon_pack: String,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default = "default_true")]
    pub beta_updates: bool,
    #[serde(default = "default_true")]
    pub clipboard_playlist_monitor: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: ThemePreference::Light,
            corner_style: CornerStyle::Rounded,
            accent_color: default_accent_color(),
            always_on_top: false,
            sidebar_default_collapsed: false,
            font_family: default_font_family(),
            icon_pack: default_icon_pack(),
            auto_check_updates: true,
            beta_updates: true,
            clipboard_playlist_monitor: true,
        }
    }
}

fn default_media_engine_mode() -> String {
    "native".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredEngineConfig {
    pub download_dir: String,
    pub threads_per_file: u8,
    pub max_concurrent_downloads: u8,
    pub speed_limit_kbps: u32,
    pub organize_by_category: bool,
    pub auto_verify_checksum: bool,
    pub auto_extract_archives: bool,
    pub skip_existing_files: bool,
    pub compact_mode: bool,
    pub show_animations: bool,
    pub bridge_port: u16,
    #[serde(default = "default_media_engine_mode")]
    pub media_engine_mode: String,
}

pub fn load_settings(app: &AppHandle) -> AppSettings {
    let store_path = crate::paths::settings_store_path(app);
    let Ok(store) = app.store(store_path) else {
        return AppSettings::default();
    };
    let Some(val) = store.get(SETTINGS_KEY) else {
        return AppSettings::default();
    };
    serde_json::from_value::<AppSettings>(val).unwrap_or_default()
}

pub fn save_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let store_path = crate::paths::settings_store_path(app);
    let store = app.store(store_path).map_err(|e| e.to_string())?;
    let val = serde_json::to_value(settings).map_err(|e| e.to_string())?;
    store.set(SETTINGS_KEY, val);
    store.save().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn load_engine_config(app: &AppHandle) -> Option<StoredEngineConfig> {
    let store_path = crate::paths::settings_store_path(app);
    let store = app.store(store_path).ok()?;
    let val = store.get(ENGINE_CONFIG_KEY)?;
    serde_json::from_value::<StoredEngineConfig>(val).ok()
}

pub fn save_engine_config(app: &AppHandle, config: &StoredEngineConfig) -> Result<(), String> {
    let store_path = crate::paths::settings_store_path(app);
    let store = app.store(store_path).map_err(|e| e.to_string())?;
    let val = serde_json::to_value(config).map_err(|e| e.to_string())?;
    store.set(ENGINE_CONFIG_KEY, val);
    store.save().map_err(|e| e.to_string())?;
    Ok(())
}
