use serde::Serialize;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::AppHandle;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogLevel {
    Debug,
    Info,
    Ok,
    Warn,
    Error,
}

impl LogLevel {
    fn tag(self) -> &'static str {
        match self {
            LogLevel::Debug => "DEBUG",
            LogLevel::Info => "INFO ",
            LogLevel::Ok => " OK  ",
            LogLevel::Warn => "WARN ",
            LogLevel::Error => "ERROR",
        }
    }

    fn ansi_color(self) -> &'static str {
        match self {
            LogLevel::Debug => "\x1b[90m", // bright black / dim gray
            LogLevel::Info => "\x1b[36m",  // cyan
            LogLevel::Ok => "\x1b[32m",    // green
            LogLevel::Warn => "\x1b[33m",  // yellow
            LogLevel::Error => "\x1b[31m", // red
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "debug" => LogLevel::Debug,
            "ok" | "success" => LogLevel::Ok,
            "warn" | "warning" => LogLevel::Warn,
            "error" | "err" => LogLevel::Error,
            _ => LogLevel::Info,
        }
    }
}

const MAX_LOG_FILE_BYTES: u64 = 10 * 1024 * 1024; // 10 MB per log file
const MAX_KEPT_LOG_FILES: usize = 7;

struct FileSink {
    logs_dir: PathBuf,
    current_date: String,
    current_path: PathBuf,
    file: Option<File>,
    written_bytes: u64,
}

impl FileSink {
    fn new(logs_dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&logs_dir);
        let (date, _) = local_date_time();
        let path = logs_dir.join(format!("threadlink-{date}.log"));
        let existing_len = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .ok();
        prune_old_logs(&logs_dir, MAX_KEPT_LOG_FILES);
        Self {
            logs_dir,
            current_date: date,
            current_path: path,
            file,
            written_bytes: existing_len,
        }
    }

    fn write_line(&mut self, date: &str, line: &str) {
        if date != self.current_date {
            self.current_date = date.to_string();
            self.current_path = self.logs_dir.join(format!("threadlink-{date}.log"));
            self.written_bytes = std::fs::metadata(&self.current_path)
                .map(|m| m.len())
                .unwrap_or(0);
            self.file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.current_path)
                .ok();
            prune_old_logs(&self.logs_dir, MAX_KEPT_LOG_FILES);
        }

        if self.written_bytes >= MAX_LOG_FILE_BYTES {
            self.rotate();
        }

        if let Some(ref mut f) = self.file {
            if f.write_all(line.as_bytes()).is_ok() && f.write_all(b"\n").is_ok() {
                let _ = f.flush();
                self.written_bytes = self.written_bytes.saturating_add(line.len() as u64 + 1);
            }
        }
    }

    fn rotate(&mut self) {
        self.file = None;
        let rotated = self
            .logs_dir
            .join(format!("threadlink-{}.1.log", self.current_date));
        let _ = std::fs::remove_file(&rotated);
        let _ = std::fs::rename(&self.current_path, &rotated);
        self.file = OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .open(&self.current_path)
            .ok();
        self.written_bytes = 0;
        prune_old_logs(&self.logs_dir, MAX_KEPT_LOG_FILES);
    }
}

struct LoggerCore {
    console_enabled: bool,
    sink: Mutex<FileSink>,
}

static LOGGER: OnceLock<LoggerCore> = OnceLock::new();

#[cfg(target_os = "windows")]
#[repr(C)]
struct SystemTime {
    year: u16,
    month: u16,
    day_of_week: u16,
    day: u16,
    hour: u16,
    minute: u16,
    second: u16,
    milliseconds: u16,
}

#[cfg(target_os = "windows")]
#[link(name = "kernel32")]
extern "system" {
    fn GetLocalTime(lpSystemTime: *mut SystemTime);
}

#[cfg(target_os = "windows")]
fn local_date_time() -> (String, String) {
    let mut st = SystemTime {
        year: 0,
        month: 0,
        day_of_week: 0,
        day: 0,
        hour: 0,
        minute: 0,
        second: 0,
        milliseconds: 0,
    };
    unsafe {
        GetLocalTime(&mut st);
    }
    let date = format!("{:04}-{:02}-{:02}", st.year, st.month, st.day);
    let time = format!(
        "{:02}:{:02}:{:02}.{:03}",
        st.hour, st.minute, st.second, st.milliseconds
    );
    (date, time)
}

#[cfg(not(target_os = "windows"))]
fn local_date_time() -> (String, String) {
    use std::time::{SystemTime as StdSystemTime, UNIX_EPOCH};
    let dur = StdSystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = dur.as_secs();
    let ms = dur.subsec_millis();
    (
        format!("epoch-{}", secs / 86400),
        format!(
            "{:02}:{:02}:{:02}.{:03}",
            (secs / 3600) % 24,
            (secs / 60) % 60,
            secs % 60,
            ms
        ),
    )
}

fn prune_old_logs(dir: &Path, keep: usize) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = rd
        .flatten()
        .filter_map(|ent| {
            let p = ent.path();
            if p.extension().and_then(|e| e.to_str()) != Some("log") {
                return None;
            }
            let modified = ent
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            Some((modified, p))
        })
        .collect();
    if files.len() <= keep {
        return;
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(path);
    }
}

fn should_enable_console() -> bool {
    if cfg!(debug_assertions) {
        return true;
    }
    if std::env::args().any(|a| a.eq_ignore_ascii_case("--console") || a.eq_ignore_ascii_case("--verbose")) {
        return true;
    }
    std::env::var("THREADLINK_LOG_CONSOLE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

pub fn init(app: &AppHandle) {
    let logs_dir = crate::paths::app_data_dir(app).join("logs");
    let console_enabled = should_enable_console();
    let sink = FileSink::new(logs_dir.clone());
    let current_file = sink.current_path.clone();

    let _ = LOGGER.set(LoggerCore {
        console_enabled,
        sink: Mutex::new(sink),
    });

    // Install panic hook so unexpected Rust crashes are always persisted in the log file
    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic_info| {
        let loc = panic_info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let payload = if let Some(s) = panic_info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = panic_info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".to_string()
        };
        log_raw(
            LogLevel::Error,
            "panic",
            None,
            &format!("PANIC at {loc}: {payload}"),
        );
        prev_hook(panic_info);
    }));

    let mode = if cfg!(debug_assertions) {
        "dev"
    } else if crate::paths::is_msix_store_mode() {
        "store-msix"
    } else if crate::paths::is_portable_mode() {
        "portable"
    } else {
        "release"
    };

    log_raw(
        LogLevel::Info,
        "app",
        None,
        &format!(
            "=== ThreadLink v{} ({}) started | log_file=\"{}\" ===",
            crate::paths::APP_BUILD_VERSION,
            mode,
            current_file.display()
        ),
    );
}

pub fn log_raw(level: LogLevel, scope: &str, task_id: Option<&str>, msg: &str) {
    let (date, time) = local_date_time();
    let scope_col = format!("{:<8}", &scope[..scope.len().min(8)]);
    let task_part = match task_id.filter(|s| !s.trim().is_empty()) {
        Some(tid) => format!(" [{}]", short_task_id(tid)),
        None => String::new(),
    };
    let plain_line = format!(
        "{date} {time} [{}] [{scope_col}]{task_part} {msg}",
        level.tag()
    );

    if let Some(core) = LOGGER.get() {
        if let Ok(mut sink) = core.sink.lock() {
            sink.write_line(&date, &plain_line);
        }
        if core.console_enabled {
            let color = level.ansi_color();
            let reset = "\x1b[0m";
            let dim = "\x1b[90m";
            let stderr = std::io::stderr();
            let mut handle = stderr.lock();
            let _ = writeln!(
                handle,
                "{dim}{time}{reset} {color}[{}]{reset} {dim}[{scope_col}]{reset}{task_part} {msg}",
                level.tag()
            );
            let _ = handle.flush();
        }
    } else if cfg!(debug_assertions) {
        eprintln!("{plain_line}");
    }
}

pub fn debug(scope: &str, task_id: Option<&str>, msg: impl AsRef<str>) {
    log_raw(LogLevel::Debug, scope, task_id, msg.as_ref());
}

pub fn info(scope: &str, task_id: Option<&str>, msg: impl AsRef<str>) {
    log_raw(LogLevel::Info, scope, task_id, msg.as_ref());
}

pub fn ok(scope: &str, task_id: Option<&str>, msg: impl AsRef<str>) {
    log_raw(LogLevel::Ok, scope, task_id, msg.as_ref());
}

pub fn warn(scope: &str, task_id: Option<&str>, msg: impl AsRef<str>) {
    log_raw(LogLevel::Warn, scope, task_id, msg.as_ref());
}

pub fn error(scope: &str, task_id: Option<&str>, msg: impl AsRef<str>) {
    log_raw(LogLevel::Error, scope, task_id, msg.as_ref());
}

pub fn short_task_id(task_id: &str) -> String {
    if task_id.len() <= 18 {
        return task_id.to_string();
    }
    let head: String = task_id.chars().take(8).collect();
    let tail: String = task_id
        .chars()
        .rev()
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("{head}..{tail}")
}

pub fn short_url(url: &str) -> String {
    let trimmed = url.trim();
    if trimmed.chars().count() <= 96 {
        return trimmed.to_string();
    }
    let prefix: String = trimmed.chars().take(72).collect();
    let suffix: String = trimmed
        .chars()
        .rev()
        .take(18)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("{prefix}...{suffix}")
}

pub fn fmt_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    const GB: f64 = MB * 1024.0;
    let b = bytes as f64;
    if b >= GB {
        format!("{:.2} GB", b / GB)
    } else if b >= MB {
        format!("{:.1} MB", b / MB)
    } else if b >= KB {
        format!("{:.1} KB", b / KB)
    } else {
        format!("{bytes} B")
    }
}

pub fn fmt_speed(bps: u64) -> String {
    format!("{}/s", fmt_bytes(bps))
}

pub fn fmt_elapsed(d: std::time::Duration) -> String {
    let ms = d.as_millis();
    if ms < 1000 {
        format!("{ms}ms")
    } else {
        format!("{:.2}s", d.as_secs_f64())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogInfo {
    pub logs_dir: String,
    pub current_log_file: String,
}

#[tauri::command]
pub fn get_log_info(app: AppHandle) -> LogInfo {
    if let Some(core) = LOGGER.get() {
        if let Ok(sink) = core.sink.lock() {
            return LogInfo {
                logs_dir: sink.logs_dir.to_string_lossy().to_string(),
                current_log_file: sink.current_path.to_string_lossy().to_string(),
            };
        }
    }
    let logs_dir = crate::paths::app_data_dir(&app).join("logs");
    let (date, _) = local_date_time();
    LogInfo {
        current_log_file: logs_dir
            .join(format!("threadlink-{date}.log"))
            .to_string_lossy()
            .to_string(),
        logs_dir: logs_dir.to_string_lossy().to_string(),
    }
}

#[tauri::command]
pub fn open_logs_folder(app: AppHandle) -> Result<(), String> {
    let info = get_log_info(app);
    let dir = PathBuf::from(&info.logs_dir);
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer")
            .arg(&dir)
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn log_client_event(
    level: String,
    scope: String,
    message: String,
    task_id: Option<String>,
) {
    let lvl = LogLevel::from_str_lossy(&level);
    let sc = if scope.trim().is_empty() {
        "ui"
    } else {
        scope.trim()
    };
    log_raw(lvl, sc, task_id.as_deref(), message.trim());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_sizes_and_urls_cleanly() {
        assert_eq!(fmt_bytes(512), "512 B");
        assert_eq!(fmt_bytes(2048), "2.0 KB");
        assert_eq!(fmt_bytes(5 * 1024 * 1024), "5.0 MB");
        assert_eq!(short_task_id("media_1234567890_0_abcd"), "media_12..0_abcd");
    }
}
