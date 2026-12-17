use crate::paths::{
    app_data_dir, current_exe_dir, is_msix_store_mode, is_portable_mode, windows_os_info,
    APP_BUILD_VERSION, GITHUB_REPO_SLUG, MS_STORE_PROTOCOL_URL,
};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
    size: u64,
    browser_download_url: String,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    draft: bool,
    prerelease: bool,
    published_at: Option<String>,
    html_url: String,
    assets: Vec<GithubAsset>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub update_available: bool,
    pub latest_version: String,
    pub release_name: String,
    pub tag_name: String,
    pub is_prerelease: bool,
    pub published_at: String,
    pub release_notes: String,
    pub html_url: String,
    pub asset_name: Option<String>,
    pub asset_size: u64,
    pub download_url: Option<String>,
    pub edition: String,
    pub is_store: bool,
    pub store_url: String,
    pub requires_reinstall: bool,
    pub extension_updated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostUpdateNotice {
    pub previous_version: String,
    pub version: String,
    pub release_name: String,
    pub release_notes: String,
    pub extension_updated: bool,
    pub requires_reinstall: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressPayload {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SemVer {
    major: u64,
    minor: u64,
    patch: u64,
    pre: Vec<PreId>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PreId {
    Num(u64),
    Text(String),
}

impl Ord for PreId {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (PreId::Num(a), PreId::Num(b)) => a.cmp(b),
            (PreId::Num(_), PreId::Text(_)) => Ordering::Less,
            (PreId::Text(_), PreId::Num(_)) => Ordering::Greater,
            (PreId::Text(a), PreId::Text(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for PreId {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn parse_semver(raw: &str) -> SemVer {
    let cleaned = raw
        .trim()
        .trim_start_matches('v')
        .trim_start_matches('V')
        .split('+')
        .next()
        .unwrap_or("0.0.0");

    let (core_part, pre_part) = match cleaned.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (cleaned, None),
    };

    let mut nums = core_part.split('.').map(|s| s.parse::<u64>().unwrap_or(0));
    let major = nums.next().unwrap_or(0);
    let minor = nums.next().unwrap_or(0);
    let patch = nums.next().unwrap_or(0);

    let pre = pre_part
        .map(|p| {
            p.split('.')
                .filter(|seg| !seg.is_empty())
                .map(|seg| match seg.parse::<u64>() {
                    Ok(n) => PreId::Num(n),
                    Err(_) => PreId::Text(seg.to_ascii_lowercase()),
                })
                .collect()
        })
        .unwrap_or_default();

    SemVer {
        major,
        minor,
        patch,
        pre,
    }
}

fn compare_semver(a: &str, b: &str) -> Ordering {
    let va = parse_semver(a);
    let vb = parse_semver(b);
    match (va.major, va.minor, va.patch).cmp(&(vb.major, vb.minor, vb.patch)) {
        Ordering::Equal => match (va.pre.is_empty(), vb.pre.is_empty()) {
            (true, true) => Ordering::Equal,
            (true, false) => Ordering::Greater, // 0.1.0 > 0.1.0-beta.1
            (false, true) => Ordering::Less,
            (false, false) => va.pre.cmp(&vb.pre),
        },
        other => other,
    }
}

fn release_flags_major_reinstall(body: &str) -> bool {
    let lower = body.to_ascii_lowercase();
    lower.contains("[major-reinstall]")
        || lower.contains("[reinstall-required]")
        || lower.contains("requires full reinstall")
        || lower.contains("reinstall required")
}

fn release_mentions_extension_update(body: &str, asset_name: Option<&str>) -> bool {
    let lower = body.to_ascii_lowercase();
    if lower.contains("[extension-update]")
        || lower.contains("extension")
        || lower.contains("chrome")
        || lower.contains("firefox")
    {
        return true;
    }
    asset_name
        .map(|n| {
            let nl = n.to_ascii_lowercase();
            nl.contains("-app-") || nl.contains("portable") || nl.ends_with(".exe")
        })
        .unwrap_or(false)
}

fn pick_best_asset<'a>(
    assets: &'a [GithubAsset],
    portable: bool,
    is_legacy: bool,
    force_full_installer: bool,
) -> Option<&'a GithubAsset> {
    let score = |name: &str| -> i32 {
        let lower = name.to_ascii_lowercase();
        let is_slim_app_zip = lower.ends_with(".zip")
            && (lower.contains("-app-") || lower.contains("app-update"))
            && !lower.contains("extension");

        if portable {
            if !force_full_installer && is_slim_app_zip {
                return 110;
            }
            if lower.contains("portable") && lower.ends_with(".zip") {
                return 100;
            }
            if lower.contains("portable") && lower.ends_with(".exe") {
                return 90;
            }
            if lower.ends_with(".zip") && !lower.contains("extension") {
                return 60;
            }
            return -1;
        }

        // Standard / currentUser installs prefer slim in-place app+extension archive (~12-15 MB)
        // unless the release is flagged as a major reinstall requiring full dependency setup.
        if !force_full_installer && is_slim_app_zip {
            return 115;
        }

        if is_legacy {
            if lower.contains("legacy") && lower.ends_with(".exe") {
                return 100;
            }
            if lower.contains("offline") && lower.ends_with(".exe") {
                return 80;
            }
            if lower.ends_with("-setup.exe") || lower.ends_with("_setup.exe") {
                return 60;
            }
            return -1;
        }

        if lower.contains("offline") && lower.ends_with(".exe") {
            return 100;
        }
        if (lower.ends_with("-setup.exe") || lower.ends_with("_setup.exe"))
            && !lower.contains("legacy")
        {
            return 90;
        }
        if lower.ends_with(".exe") && !lower.contains("portable") {
            return 70;
        }
        if lower.ends_with(".msi") {
            return 50;
        }
        -1
    };

    assets
        .iter()
        .filter_map(|a| {
            let s = score(&a.name);
            if s >= 0 {
                Some((s, a))
            } else {
                None
            }
        })
        .max_by_key(|(s, _)| *s)
        .map(|(_, a)| a)
}

async fn fetch_github_releases() -> Result<Vec<GithubRelease>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent(format!("ThreadLink/{APP_BUILD_VERSION}"))
        .build()
        .map_err(|e| e.to_string())?;

    let url = format!(
        "https://api.github.com/repos/{GITHUB_REPO_SLUG}/releases?per_page=15"
    );
    let resp = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub Releases: {e}"))?;

    if resp.status().as_u16() == 404 {
        return Err("No published releases found on GitHub yet.".to_string());
    }
    if !resp.status().is_success() {
        return Err(format!("GitHub API returned HTTP {}", resp.status()));
    }

    resp.json::<Vec<GithubRelease>>()
        .await
        .map_err(|e| format!("Invalid GitHub release payload: {e}"))
}

fn build_check_result(releases: Vec<GithubRelease>, include_beta: bool) -> Result<UpdateCheckResult, String> {
    let store = is_msix_store_mode();
    let portable = is_portable_mode();
    let (_, is_legacy) = windows_os_info();
    let edition = if store {
        "Microsoft Store"
    } else if portable {
        "Portable"
    } else if is_legacy {
        "Legacy Setup"
    } else {
        "Installer"
    };

    let candidate = releases
        .into_iter()
        .filter(|r| !r.draft && (include_beta || !r.prerelease))
        .max_by(|a, b| compare_semver(&a.tag_name, &b.tag_name));

    let Some(rel) = candidate else {
        return Ok(UpdateCheckResult {
            current_version: APP_BUILD_VERSION.to_string(),
            update_available: false,
            latest_version: APP_BUILD_VERSION.to_string(),
            release_name: format!("Thread Link {APP_BUILD_VERSION}"),
            tag_name: format!("v{APP_BUILD_VERSION}"),
            is_prerelease: true,
            published_at: String::new(),
            release_notes: "No matching release found for this channel yet.".to_string(),
            html_url: format!("https://github.com/{GITHUB_REPO_SLUG}/releases"),
            asset_name: None,
            asset_size: 0,
            download_url: None,
            edition: edition.to_string(),
            is_store: store,
            store_url: MS_STORE_PROTOCOL_URL.to_string(),
            requires_reinstall: false,
            extension_updated: false,
        });
    };

    let latest_clean = rel
        .tag_name
        .trim()
        .trim_start_matches('v')
        .trim_start_matches('V')
        .to_string();

    let update_available =
        compare_semver(&latest_clean, APP_BUILD_VERSION) == Ordering::Greater;
    let body_text = rel.body.unwrap_or_default();
    let force_full = release_flags_major_reinstall(&body_text);
    let best_asset = if store {
        None
    } else {
        pick_best_asset(&rel.assets, portable, is_legacy, force_full)
    };
    let chosen_name = best_asset.map(|a| a.name.clone());
    let chosen_is_setup = chosen_name
        .as_deref()
        .map(|n| n.to_ascii_lowercase().ends_with(".exe") && !n.to_ascii_lowercase().contains("portable"))
        .unwrap_or(false);
    let requires_reinstall = force_full || (!portable && chosen_is_setup);
    let extension_updated = release_mentions_extension_update(&body_text, chosen_name.as_deref());

    Ok(UpdateCheckResult {
        current_version: APP_BUILD_VERSION.to_string(),
        update_available,
        latest_version: latest_clean,
        release_name: rel.name.unwrap_or_else(|| rel.tag_name.clone()),
        tag_name: rel.tag_name,
        is_prerelease: rel.prerelease,
        published_at: rel.published_at.unwrap_or_default(),
        release_notes: body_text,
        html_url: rel.html_url,
        asset_name: chosen_name,
        asset_size: best_asset.map(|a| a.size).unwrap_or(0),
        download_url: best_asset.map(|a| a.browser_download_url.clone()),
        edition: edition.to_string(),
        is_store: store,
        store_url: MS_STORE_PROTOCOL_URL.to_string(),
        requires_reinstall,
        extension_updated,
    })
}

fn emit_progress(app: &AppHandle, stage: &str, downloaded: u64, total: u64, message: &str) {
    let _ = app.emit(
        "updater://progress",
        UpdateProgressPayload {
            stage: stage.to_string(),
            downloaded_bytes: downloaded,
            total_bytes: total,
            message: message.to_string(),
        },
    );
}

#[tauri::command]
pub async fn check_for_updates(include_beta: bool) -> Result<UpdateCheckResult, String> {
    let releases = fetch_github_releases().await?;
    build_check_result(releases, include_beta)
}

#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    include_beta: bool,
) -> Result<(), String> {
    if is_msix_store_mode() {
        #[cfg(target_os = "windows")]
        {
            let _ = std::process::Command::new("cmd")
                .args(["/C", "start", "", MS_STORE_PROTOCOL_URL])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        }
        return Ok(());
    }

    let releases = fetch_github_releases().await?;
    let info = build_check_result(releases, include_beta)?;

    if !info.update_available {
        return Err("You are already on the latest version.".to_string());
    }
    let Some(download_url) = info.download_url else {
        return Err(format!(
            "Release {} has no compatible {} package attached.",
            info.tag_name, info.edition
        ));
    };
    let asset_name = info
        .asset_name
        .unwrap_or_else(|| "ThreadLink-update.bin".to_string());

    let stage_dir = std::env::temp_dir().join("threadlink-update");
    let _ = std::fs::remove_dir_all(&stage_dir);
    std::fs::create_dir_all(&stage_dir)
        .map_err(|e| format!("Failed to prepare staging directory: {e}"))?;
    let downloaded_path = stage_dir.join(&asset_name);

    emit_progress(
        &app,
        "downloading",
        0,
        info.asset_size,
        &format!("Downloading {asset_name}..."),
    );

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .user_agent(format!("ThreadLink/{APP_BUILD_VERSION}"))
        .build()
        .map_err(|e| e.to_string())?;

    let mut resp = client
        .get(&download_url)
        .send()
        .await
        .map_err(|e| format!("Download failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Update server returned HTTP {}", resp.status()));
    }

    let total_bytes = resp.content_length().unwrap_or(info.asset_size);
    let mut file = tokio::fs::File::create(&downloaded_path)
        .await
        .map_err(|e| format!("Could not write update package: {e}"))?;
    let mut downloaded: u64 = 0;
    let mut last_emit = std::time::Instant::now();

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Error reading update stream: {e}"))?
    {
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Failed writing update package: {e}"))?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed() >= std::time::Duration::from_millis(120) {
            last_emit = std::time::Instant::now();
            emit_progress(
                &app,
                "downloading",
                downloaded,
                total_bytes,
                &format!("Downloading {asset_name}..."),
            );
        }
    }
    file.flush()
        .await
        .map_err(|e| format!("Failed finalizing update package: {e}"))?;
    drop(file);

    emit_progress(
        &app,
        "applying",
        downloaded,
        total_bytes.max(downloaded),
        "Installing update and restarting...",
    );

    let notice = PostUpdateNotice {
        previous_version: APP_BUILD_VERSION.to_string(),
        version: info.latest_version.clone(),
        release_name: info.release_name.clone(),
        release_notes: info.release_notes.clone(),
        extension_updated: info.extension_updated,
        requires_reinstall: info.requires_reinstall,
    };
    if let Ok(json_str) = serde_json::to_string(&notice) {
        let notice_path = app_data_dir(&app).join("post-update-notice.json");
        let _ = std::fs::write(notice_path, json_str);
    }

    let lower = asset_name.to_ascii_lowercase();
    if is_portable_mode() || lower.contains("portable") || lower.ends_with(".zip") {
        apply_portable_update(&downloaded_path, &stage_dir)?;
    } else {
        apply_installer_update(&downloaded_path)?;
    }

    app.exit(0);
    Ok(())
}

#[tauri::command]
pub fn consume_post_update_notice(app: AppHandle) -> Option<PostUpdateNotice> {
    let notice_path = app_data_dir(&app).join("post-update-notice.json");
    let raw = std::fs::read_to_string(&notice_path).ok()?;
    let _ = std::fs::remove_file(&notice_path);
    let parsed = serde_json::from_str::<PostUpdateNotice>(&raw).ok()?;
    if parsed.previous_version == APP_BUILD_VERSION && compare_semver(&parsed.version, APP_BUILD_VERSION) != Ordering::Equal {
        // Still running pre-update build (e.g. cancelled setup); avoid showing stale notice yet.
        return None;
    }
    Some(parsed)
}

fn verify_pe_binary(path: &Path) -> Result<(), String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Could not inspect file: {e}"))?;
    if bytes.len() < 1024 * 128 || !bytes.starts_with(b"MZ") {
        return Err("Downloaded update package is invalid or incomplete.".to_string());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn apply_portable_update(asset_path: &Path, stage_dir: &Path) -> Result<(), String> {
    let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_dir = current_exe_dir();
    let lower = asset_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let extracted_root = stage_dir.join("extracted");
    if lower.ends_with(".zip") {
        std::fs::create_dir_all(&extracted_root).map_err(|e| e.to_string())?;
        let ps_cmd = format!(
            "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
            asset_path.display().to_string().replace('\'', "''"),
            extracted_root.display().to_string().replace('\'', "''")
        );
        let status = std::process::Command::new("powershell")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &ps_cmd])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("Could not extract portable archive: {e}"))?;
        if !status.success() {
            return Err("Failed to extract portable update archive.".to_string());
        }
    } else {
        verify_pe_binary(asset_path)?;
        std::fs::create_dir_all(&extracted_root).map_err(|e| e.to_string())?;
        let dest_exe = extracted_root.join(
            exe_path
                .file_name()
                .unwrap_or_else(|| std::ffi::OsStr::new("ThreadLink.exe")),
        );
        std::fs::copy(asset_path, &dest_exe).map_err(|e| e.to_string())?;
    }

    // Locate extracted folder containing ThreadLink.exe (supports nested root folder inside zip)
    let source_dir = find_dir_containing_exe(&extracted_root)
        .ok_or_else(|| "Update archive does not contain ThreadLink.exe.".to_string())?;

    let pid = std::process::id();
    let script_path = stage_dir.join("apply-portable.cmd");
    let exe_str = exe_path.to_string_lossy();
    let target_dir_str = exe_dir.to_string_lossy();
    let src_dir_str = source_dir.to_string_lossy();

    // Wait for running process to exit, copy updated binaries/resources (preserving user data/), relaunch.
    let script = format!(
        "@echo off\r\n\
        :waitloop\r\n\
        tasklist /FI \"PID eq {pid}\" | find \"{pid}\" >nul 2>&1\r\n\
        if not errorlevel 1 (\r\n\
          timeout /t 1 /nobreak >nul\r\n\
          goto waitloop\r\n\
        )\r\n\
        timeout /t 1 /nobreak >nul\r\n\
        xcopy \"{src_dir_str}\\*\" \"{target_dir_str}\\\" /E /Y /I /Q >nul\r\n\
        start \"\" \"{exe_str}\"\r\n\
        rmdir /S /Q \"{stage}\" >nul 2>&1\r\n",
        stage = stage_dir.to_string_lossy()
    );
    std::fs::write(&script_path, script)
        .map_err(|e| format!("Failed creating updater script: {e}"))?;

    std::process::Command::new("cmd")
        .args(["/C", "start", "", "/min", script_path.to_string_lossy().as_ref()])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Failed launching updater script: {e}"))?;

    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn apply_portable_update(_asset_path: &Path, _stage_dir: &Path) -> Result<(), String> {
    Err("Portable self-update is only supported on Windows.".to_string())
}

fn find_dir_containing_exe(dir: &Path) -> Option<PathBuf> {
    if dir.join("ThreadLink.exe").is_file() || dir.join("Thread Link.exe").is_file() {
        return Some(dir.to_path_buf());
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if let Some(found) = find_dir_containing_exe(&p) {
                    return Some(found);
                }
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn apply_installer_update(installer_path: &Path) -> Result<(), String> {
    verify_pe_binary(installer_path)?;
    std::process::Command::new(installer_path)
        .args(["/S"])
        .spawn()
        .map_err(|e| format!("Could not launch installer: {e}"))?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn apply_installer_update(_installer_path: &Path) -> Result<(), String> {
    Err("Setup updates are only supported on Windows.".to_string())
}
