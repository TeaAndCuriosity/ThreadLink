use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IconPackManifest {
    pub id: String,
    pub name: String,
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(default = "default_author")]
    pub author: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub icons: HashMap<String, String>,
}

fn default_version() -> String {
    "1.0.0".to_string()
}

fn default_author() -> String {
    "Custom".to_string()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IconPackListResponse {
    pub packs_dir: String,
    pub packs: Vec<IconPackManifest>,
}

fn icon_packs_dir(app: &AppHandle) -> PathBuf {
    crate::paths::app_data_dir(app).join("icon-packs")
}

fn sanitize_pack_id(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_matches('.')
        .to_string()
}

fn encode_base64(input: &[u8]) -> String {
    const LUT: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = *chunk.get(1).unwrap_or(&0) as usize;
        let b2 = *chunk.get(2).unwrap_or(&0) as usize;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(LUT[(n >> 18) & 63] as char);
        out.push(LUT[(n >> 12) & 63] as char);
        out.push(if chunk.len() > 1 { LUT[(n >> 6) & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { LUT[n & 63] as char } else { '=' });
    }
    out
}

fn collect_zip_icons(dir: &Path, icons: &mut HashMap<String, String>) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                collect_zip_icons(&p, icons);
                continue;
            }
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let mime = match ext.as_str() {
                "svg" => Some("image/svg+xml"),
                "png" => Some("image/png"),
                "ico" => Some("image/x-icon"),
                _ => None,
            };
            if let Some(m) = mime {
                if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                    if let Ok(bytes) = std::fs::read(&p) {
                        if bytes.len() <= 256 * 1024 {
                            icons.insert(
                                stem.to_string(),
                                format!("data:{m};base64,{}", encode_base64(&bytes)),
                            );
                        }
                    }
                }
            }
        }
    }
}

#[tauri::command]
pub fn list_icon_packs(app: AppHandle) -> IconPackListResponse {
    let dir = icon_packs_dir(&app);
    let _ = std::fs::create_dir_all(&dir);

    let mut packs = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let candidate = if path.is_dir() {
                let p = path.join("pack.json");
                if p.exists() { Some(p) } else { None }
            } else if matches!(
                path.extension().and_then(|e| e.to_str()),
                Some("json" | "tlpack")
            ) {
                Some(path)
            } else {
                None
            };
            if let Some(mp) = candidate {
                if let Ok(raw) = std::fs::read_to_string(mp) {
                    if let Ok(pack) = serde_json::from_str::<IconPackManifest>(&raw) {
                        if !pack.id.trim().is_empty() && !pack.name.trim().is_empty() {
                            packs.push(pack);
                        }
                    }
                }
            }
        }
    }
    packs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    IconPackListResponse {
        packs_dir: dir.to_string_lossy().to_string(),
        packs,
    }
}

#[tauri::command]
pub async fn import_icon_pack(app: AppHandle) -> Result<Option<IconPackManifest>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title("Import ThreadLink Icon Pack (.zip or .json)")
        .add_filter("ThreadLink Icon Pack", &["zip", "json", "tlpack"])
        .pick_file(move |picked| {
            let _ = tx.send(picked.map(|p| p.to_string()));
        });

    let Some(file_path) = rx.recv().ok().flatten() else {
        return Ok(None);
    };

    let src = PathBuf::from(&file_path);
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let mut manifest = if ext == "zip" {
        let stem = src
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("custom_pack");
        let tmp_dir = std::env::temp_dir().join(format!(
            "tl_pack_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let status = std::process::Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-Command",
                    &format!(
                        "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
                        src.to_string_lossy().replace('\'', "''"),
                        tmp_dir.to_string_lossy().replace('\'', "''")
                    ),
                ])
                .creation_flags(0x0800_0000)
                .status()
                .map_err(|e| format!("Failed to unpack zip: {e}"))?;
            if !status.success() {
                let _ = std::fs::remove_dir_all(&tmp_dir);
                return Err("Could not extract icon pack zip archive".to_string());
            }
        }

        let pack_json = tmp_dir.join("pack.json");
        let mut built = if pack_json.exists() {
            let raw = std::fs::read_to_string(&pack_json).map_err(|e| e.to_string())?;
            serde_json::from_str::<IconPackManifest>(&raw)
                .map_err(|e| format!("Invalid pack.json inside zip: {e}"))?
        } else {
            IconPackManifest {
                id: sanitize_pack_id(stem),
                name: stem.replace(['_', '-'], " "),
                version: "1.0.0".to_string(),
                author: "Imported Zip".to_string(),
                description: "Custom imported icon pack".to_string(),
                icons: HashMap::new(),
            }
        };
        collect_zip_icons(&tmp_dir, &mut built.icons);
        let _ = std::fs::remove_dir_all(&tmp_dir);
        built
    } else {
        let raw = std::fs::read_to_string(&src)
            .map_err(|e| format!("Could not read icon pack file: {e}"))?;
        serde_json::from_str::<IconPackManifest>(&raw)
            .map_err(|e| format!("Invalid icon pack manifest: {e}"))?
    };

    let safe_id = sanitize_pack_id(&manifest.id);
    if safe_id.is_empty() || manifest.name.trim().is_empty() {
        return Err("Icon pack must have a valid id and name".to_string());
    }
    manifest.id = safe_id.clone();

    let dir = icon_packs_dir(&app);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let target = dir.join(format!("{safe_id}.json"));
    let out = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    std::fs::write(&target, out).map_err(|e| e.to_string())?;

    Ok(Some(manifest))
}

#[tauri::command]
pub fn remove_icon_pack(app: AppHandle, id: String) -> Result<(), String> {
    let safe_id = sanitize_pack_id(&id);
    if safe_id.is_empty() {
        return Ok(());
    }
    let dir = icon_packs_dir(&app);
    let direct = dir.join(format!("{safe_id}.json"));
    if direct.exists() {
        std::fs::remove_file(direct).map_err(|e| e.to_string())?;
    }
    let folder = dir.join(&safe_id);
    if folder.is_dir() {
        std::fs::remove_dir_all(folder).map_err(|e| e.to_string())?;
    }
    Ok(())
}
