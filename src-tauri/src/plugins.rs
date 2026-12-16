use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(default = "default_author")]
    pub author: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_kind")]
    pub kind: String,
    #[serde(default)]
    pub domains: Vec<String>,
    #[serde(default)]
    pub entry: String,
    #[serde(default)]
    pub source: String,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginIndexResult {
    pub source_label: String,
    pub plugins: Vec<PluginManifest>,
}

fn default_version() -> String {
    "1.0.0".to_string()
}

fn default_author() -> String {
    "Community".to_string()
}

fn default_kind() -> String {
    "resolver".to_string()
}

fn default_enabled() -> bool {
    true
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginListResponse {
    pub plugins_dir: String,
    pub plugins: Vec<PluginManifest>,
}

fn plugins_dir(app: &AppHandle) -> PathBuf {
    crate::paths::app_data_dir(app).join("plugins")
}

fn sanitize_plugin_id(raw: &str) -> String {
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

fn find_plugin_file(dir: &PathBuf, id: &str) -> Option<PathBuf> {
    let safe = sanitize_plugin_id(id);
    if safe.is_empty() {
        return None;
    }
    let direct = dir.join(format!("{safe}.json"));
    if direct.exists() {
        return Some(direct);
    }
    let nested = dir.join(&safe).join("manifest.json");
    if nested.exists() {
        return Some(nested);
    }
    // Scan files matching manifest.id cleanly
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("json") {
                if let Ok(raw) = std::fs::read_to_string(&p) {
                    if let Ok(m) = serde_json::from_str::<PluginManifest>(&raw) {
                        if m.id == id {
                            return Some(p);
                        }
                    }
                }
            }
        }
    }
    None
}

#[tauri::command]
pub fn list_plugins(app: AppHandle) -> PluginListResponse {
    let dir = plugins_dir(&app);
    let _ = std::fs::create_dir_all(&dir);

    let mut plugins = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let manifest_path = if path.is_dir() {
                let candidate = path.join("manifest.json");
                if candidate.exists() {
                    Some(candidate)
                } else {
                    None
                }
            } else if path.extension().and_then(|e| e.to_str()) == Some("json")
                || path.extension().and_then(|e| e.to_str()) == Some("tlplugin")
            {
                Some(path)
            } else {
                None
            };

            if let Some(mp) = manifest_path {
                if let Ok(raw) = std::fs::read_to_string(&mp) {
                    if let Ok(m) = serde_json::from_str::<PluginManifest>(&raw) {
                        if !m.id.trim().is_empty() && !m.name.trim().is_empty() {
                            plugins.push(m);
                        }
                    }
                }
            }
        }
    }

    plugins.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    PluginListResponse {
        plugins_dir: dir.to_string_lossy().to_string(),
        plugins,
    }
}

#[tauri::command]
pub fn install_plugin_from_json(
    app: AppHandle,
    raw_json: String,
) -> Result<PluginManifest, String> {
    let mut manifest: PluginManifest = serde_json::from_str(&raw_json)
        .map_err(|e| format!("Invalid plugin manifest JSON: {e}"))?;
    if manifest.id.trim().is_empty() || manifest.name.trim().is_empty() {
        return Err("Plugin manifest must include non-empty 'id' and 'name'".to_string());
    }
    let safe_id = sanitize_plugin_id(&manifest.id);
    if safe_id.is_empty() {
        return Err("Invalid plugin id".to_string());
    }
    manifest.id = safe_id.clone();

    let dir = plugins_dir(&app);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let target = dir.join(format!("{safe_id}.json"));
    let out = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    std::fs::write(&target, out).map_err(|e| e.to_string())?;

    Ok(manifest)
}

#[tauri::command]
pub async fn browse_and_install_plugin(app: AppHandle) -> Result<Option<PluginManifest>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title("Install ThreadLink Plugin Manifest")
        .add_filter("ThreadLink Plugin", &["json", "tlplugin"])
        .pick_file(move |picked| {
            let _ = tx.send(picked.map(|p| p.to_string()));
        });

    let Some(file_path) = rx.recv().ok().flatten() else {
        return Ok(None);
    };

    let raw = std::fs::read_to_string(&file_path)
        .map_err(|e| format!("Could not read plugin file: {e}"))?;
    let installed = install_plugin_from_json(app, raw)?;
    Ok(Some(installed))
}

#[tauri::command]
pub fn toggle_plugin(app: AppHandle, id: String, enabled: bool) -> Result<(), String> {
    let dir = plugins_dir(&app);
    let target = find_plugin_file(&dir, &id)
        .ok_or_else(|| format!("Plugin '{id}' not found"))?;
    let raw = std::fs::read_to_string(&target).map_err(|e| e.to_string())?;
    let mut manifest: PluginManifest = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    manifest.enabled = enabled;
    let out = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    std::fs::write(&target, out).map_err(|e| e.to_string())?;
    Ok(())
}

fn parse_manifests_from_json(raw: &str, default_source: &str) -> Vec<PluginManifest> {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let mut out = Vec::new();

    let mut try_push = |v: &Value| {
        if let Ok(mut m) = serde_json::from_value::<PluginManifest>(v.clone()) {
            let safe = sanitize_plugin_id(&m.id);
            if !safe.is_empty() && !m.name.trim().is_empty() {
                m.id = safe;
                if m.source.trim().is_empty() {
                    m.source = default_source.to_string();
                }
                out.push(m);
            }
        }
    };

    if let Some(arr) = val.as_array() {
        for item in arr {
            try_push(item);
        }
    } else if let Some(arr) = val.get("plugins").and_then(|v| v.as_array()) {
        for item in arr {
            try_push(item);
        }
    } else if val.is_object() {
        try_push(&val);
    }

    out
}

fn scan_local_plugin_path(path: &Path, depth: u8, source_label: &str, out: &mut Vec<PluginManifest>) {
    if depth > 2 {
        return;
    }
    if path.is_file() {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "json" || ext == "tlplugin" {
            if let Ok(raw) = std::fs::read_to_string(path) {
                for m in parse_manifests_from_json(&raw, source_label) {
                    if !out.iter().any(|existing| existing.id == m.id) {
                        out.push(m);
                    }
                }
            }
        }
        return;
    }

    if path.is_dir() {
        if let Ok(entries) = std::fs::read_dir(path) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    scan_local_plugin_path(&p, depth + 1, source_label, out);
                } else if p.is_dir() && depth < 2 {
                    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    if !name.starts_with('.') && name != "node_modules" && name != "target" {
                        scan_local_plugin_path(&p, depth + 1, source_label, out);
                    }
                }
            }
        }
    }
}

fn parse_github_repo_url(url: &str) -> Option<(String, String, String, String)> {
    let trimmed = url.trim().trim_end_matches('/');
    let rest = trimmed
        .strip_prefix("https://github.com/")
        .or_else(|| trimmed.strip_prefix("http://github.com/"))?;
    let parts: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() < 2 {
        return None;
    }
    let owner = parts[0].to_string();
    let repo = parts[1].trim_end_matches(".git").to_string();
    if parts.len() >= 4 && parts[2] == "tree" {
        let branch = parts[3].to_string();
        let subpath = if parts.len() > 4 {
            parts[4..].join("/")
        } else {
            String::new()
        };
        return Some((owner, repo, branch, subpath));
    }
    if parts.len() >= 4 && parts[2] == "blob" {
        return None; // Handled as raw file URL
    }
    Some((owner, repo, String::new(), String::new()))
}

fn normalize_github_blob_url(url: &str) -> String {
    let trimmed = url.trim();
    if let Some(rest) = trimmed
        .strip_prefix("https://github.com/")
        .or_else(|| trimmed.strip_prefix("http://github.com/"))
    {
        let parts: Vec<&str> = rest.split('/').collect();
        if parts.len() >= 5 && parts[2] == "blob" {
            let owner = parts[0];
            let repo = parts[1];
            let branch = parts[3];
            let file_path = parts[4..].join("/");
            return format!("https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{file_path}");
        }
    }
    trimmed.to_string()
}

#[tauri::command]
pub async fn index_plugins_from_source(source: String) -> Result<PluginIndexResult, String> {
    let trimmed = source.trim().trim_matches('"').to_string();
    if trimmed.is_empty() {
        return Err("Enter a GitHub URL, manifest URL, or local folder path".to_string());
    }

    // 1. Local file or folder path
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        let path = PathBuf::from(&trimmed);
        if !path.exists() {
            return Err(format!("Local path not found: {trimmed}"));
        }
        let mut found = Vec::new();
        scan_local_plugin_path(&path, 0, &trimmed, &mut found);
        if found.is_empty() {
            return Err("No valid ThreadLink plugin manifests (.json or .tlplugin) found at that location.".to_string());
        }
        found.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        return Ok(PluginIndexResult {
            source_label: trimmed,
            plugins: found,
        });
    }

    let client = reqwest::Client::builder()
        .user_agent("ThreadLink/0.1.0 (Plugin Indexer)")
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    // 2. GitHub Repository / Directory URL via GitHub Contents API
    if let Some((owner, repo, branch, subpath)) = parse_github_repo_url(&trimmed) {
        let mut api_url = if subpath.is_empty() {
            format!("https://api.github.com/repos/{owner}/{repo}/contents")
        } else {
            format!("https://api.github.com/repos/{owner}/{repo}/contents/{subpath}")
        };
        if !branch.is_empty() {
            api_url.push_str(&format!("?ref={branch}"));
        }

        let resp = client
            .get(&api_url)
            .send()
            .await
            .map_err(|e| format!("Could not reach GitHub API: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("GitHub returned HTTP {} for that repository.", resp.status()));
        }

        let items: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid GitHub response: {e}"))?;
        let mut candidate_urls: Vec<String> = Vec::new();

        if let Some(arr) = items.as_array() {
            for item in arr {
                let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let lower = name.to_ascii_lowercase();
                if kind == "file" && (lower.ends_with(".json") || lower.ends_with(".tlplugin")) {
                    if let Some(dl) = item.get("download_url").and_then(|v| v.as_str()) {
                        candidate_urls.push(dl.to_string());
                    }
                } else if kind == "dir" && !name.starts_with('.') {
                    if let Some(sub_api) = item.get("url").and_then(|v| v.as_str()) {
                        if let Ok(sub_resp) = client.get(sub_api).send().await {
                            if sub_resp.status().is_success() {
                                if let Ok(Value::Array(sub_arr)) = sub_resp.json::<Value>().await {
                                    for sub in sub_arr {
                                        let sn = sub.get("name").and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();
                                        if sn == "manifest.json" || sn.ends_with(".tlplugin") || sn == "plugin.json" {
                                            if let Some(dl) = sub.get("download_url").and_then(|v| v.as_str()) {
                                                candidate_urls.push(dl.to_string());
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        let mut found = Vec::new();
        let src_tag = format!("github:{owner}/{repo}");
        for dl_url in candidate_urls.into_iter().take(25) {
            if let Ok(r) = client.get(&dl_url).send().await {
                if r.status().is_success() {
                    if let Ok(txt) = r.text().await {
                        for m in parse_manifests_from_json(&txt, &src_tag) {
                            if !found.iter().any(|x: &PluginManifest| x.id == m.id) {
                                found.push(m);
                            }
                        }
                    }
                }
            }
        }

        if found.is_empty() {
            return Err(format!("No ThreadLink plugin manifests found in {owner}/{repo}."));
        }
        found.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        return Ok(PluginIndexResult {
            source_label: format!("{owner}/{repo}"),
            plugins: found,
        });
    }

    // 3. Direct HTTP/HTTPS URL (raw GitHub file, plugins.json index, or single .tlplugin/.json)
    let fetch_url = normalize_github_blob_url(&trimmed);
    let resp = client
        .get(&fetch_url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch plugin URL: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Remote URL returned HTTP {}.", resp.status()));
    }
    let body = resp
        .text()
        .await
        .map_err(|e| format!("Could not read response body: {e}"))?;
    let mut found = parse_manifests_from_json(&body, &trimmed);
    if found.is_empty() {
        return Err("URL did not contain any valid ThreadLink plugin manifests.".to_string());
    }
    found.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(PluginIndexResult {
        source_label: trimmed,
        plugins: found,
    })
}

#[tauri::command]
pub fn install_indexed_plugins(
    app: AppHandle,
    plugins: Vec<PluginManifest>,
) -> Result<Vec<PluginManifest>, String> {
    let dir = plugins_dir(&app);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut saved = Vec::new();
    for mut m in plugins {
        let safe_id = sanitize_plugin_id(&m.id);
        if safe_id.is_empty() || m.name.trim().is_empty() {
            continue;
        }
        m.id = safe_id.clone();
        let target = dir.join(format!("{safe_id}.json"));
        let out = serde_json::to_string_pretty(&m).map_err(|e| e.to_string())?;
        std::fs::write(&target, out).map_err(|e| e.to_string())?;
        saved.push(m);
    }
    Ok(saved)
}

#[tauri::command]
pub fn remove_plugin(app: AppHandle, id: String) -> Result<(), String> {
    let dir = plugins_dir(&app);
    if let Some(target) = find_plugin_file(&dir, &id) {
        if target.file_name().and_then(|n| n.to_str()) == Some("manifest.json") {
            if let Some(folder) = target.parent() {
                std::fs::remove_dir_all(folder).map_err(|e| e.to_string())?;
                return Ok(());
            }
        }
        std::fs::remove_file(target).map_err(|e| e.to_string())?;
    }
    Ok(())
}
