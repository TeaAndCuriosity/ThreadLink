use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, Position, Size, WebviewWindow,
    Window, WindowEvent,
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

pub struct AppExitingFlag(pub AtomicBool);

impl AppExitingFlag {
    pub fn new() -> Self {
        Self(AtomicBool::new(false))
    }

    pub fn is_exiting(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    pub fn mark_exiting(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

pub struct WindowStateStore {
    bounds: Mutex<HashMap<String, WindowBounds>>,
    last_disk_write: Mutex<Instant>,
}

impl WindowStateStore {
    pub fn load(app: &AppHandle) -> Self {
        let map = state_file_path(app)
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|s| serde_json::from_str::<HashMap<String, WindowBounds>>(&s).ok())
            .unwrap_or_default();

        Self {
            bounds: Mutex::new(map),
            last_disk_write: Mutex::new(
                Instant::now()
                    .checked_sub(Duration::from_secs(10))
                    .unwrap_or_else(Instant::now),
            ),
        }
    }

    pub fn get(&self, label: &str) -> Option<WindowBounds> {
        self.bounds.lock().ok()?.get(label).copied()
    }

    pub fn record_from_window(&self, app: &AppHandle, win: &Window, force_flush: bool) {
        let label = win.label().to_string();
        let minimized = win.is_minimized().unwrap_or(false);
        if minimized {
            return;
        }
        let maximized = win.is_maximized().unwrap_or(false);

        if let Ok(mut map) = self.bounds.lock() {
            if maximized {
                if let Some(existing) = map.get_mut(&label) {
                    existing.maximized = true;
                }
            } else if let (Ok(pos), Ok(size)) = (win.outer_position(), win.inner_size()) {
                if size.width > 100 && size.height > 80 {
                    map.insert(
                        label,
                        WindowBounds {
                            x: pos.x,
                            y: pos.y,
                            width: size.width,
                            height: size.height,
                            maximized: false,
                        },
                    );
                }
            }
        }

        let should_write = force_flush
            || self
                .last_disk_write
                .lock()
                .map(|t| t.elapsed() >= Duration::from_millis(450))
                .unwrap_or(false);

        if should_write {
            self.flush(app);
        }
    }

    pub fn flush(&self, app: &AppHandle) {
        let Some(path) = state_file_path(app) else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(map) = self.bounds.lock() {
            if let Ok(json) = serde_json::to_string_pretty(&*map) {
                let _ = std::fs::write(path, json);
            }
        }
        if let Ok(mut ts) = self.last_disk_write.lock() {
            *ts = Instant::now();
        }
    }
}

fn state_file_path(app: &AppHandle) -> Option<PathBuf> {
    Some(crate::paths::app_data_dir(app).join("window-state.json"))
}

fn is_visible_on_monitors(bounds: &WindowBounds, monitors: &[Monitor]) -> bool {
    if monitors.is_empty() {
        return true;
    }
    let wx1 = bounds.x;
    let wy1 = bounds.y;
    let wx2 = bounds.x.saturating_add(bounds.width as i32);
    let wy2 = bounds.y.saturating_add(bounds.height as i32);

    monitors.iter().any(|m| {
        let mp = m.position();
        let ms = m.size();
        let mx1 = mp.x;
        let my1 = mp.y;
        let mx2 = mp.x.saturating_add(ms.width as i32);
        let my2 = mp.y.saturating_add(ms.height as i32);

        let overlap_w = wx2.min(mx2) - wx1.max(mx1);
        let overlap_h = wy2.min(my2) - wy1.max(my1);
        overlap_w >= 120 && overlap_h >= 60
    })
}

fn center_on_monitor(win: &WebviewWindow, monitor: &Monitor) {
    let mp = monitor.position();
    let ms = monitor.size();
    let outer = win.outer_size().unwrap_or(PhysicalSize::new(800, 600));
    let x = mp.x + (ms.width as i32 - outer.width as i32) / 2;
    let y = mp.y + (ms.height as i32 - outer.height as i32) / 2;
    let _ = win.set_position(Position::Physical(PhysicalPosition::new(
        x.max(mp.x),
        y.max(mp.y),
    )));
}

pub fn restore_or_center_main(app: &AppHandle, win: &WebviewWindow) {
    let store = app.state::<WindowStateStore>();
    let monitors = win.available_monitors().unwrap_or_default();

    if let Some(bounds) = store.get("main") {
        if is_visible_on_monitors(&bounds, &monitors) {
            if bounds.width >= 600 && bounds.height >= 400 {
                let _ = win.set_size(Size::Physical(PhysicalSize::new(
                    bounds.width,
                    bounds.height,
                )));
            }
            let _ = win.set_position(Position::Physical(PhysicalPosition::new(
                bounds.x, bounds.y,
            )));
            if bounds.maximized {
                let _ = win.maximize();
            }
            let _ = win.show();
            let _ = win.set_focus();
            return;
        }
    }

    // First launch (or off-screen saved state): center on primary/current monitor
    if let Ok(Some(mon)) = win.current_monitor().or_else(|_| win.primary_monitor()) {
        center_on_monitor(win, &mon);
    } else if let Some(mon) = monitors.first() {
        center_on_monitor(win, mon);
    } else {
        let _ = win.center();
    }
    let _ = win.show();
    let _ = win.set_focus();
}

pub fn resolve_saved_subwindow_logical(
    app: &AppHandle,
    label: &str,
    min_width: f64,
    min_height: f64,
    resizable: bool,
) -> Option<(f64, f64, Option<(f64, f64)>)> {
    let store = app.state::<WindowStateStore>();
    let bounds = store.get(label)?;
    let monitors = app
        .get_webview_window("main")
        .and_then(|m| m.available_monitors().ok())
        .unwrap_or_default();
    if !is_visible_on_monitors(&bounds, &monitors) {
        return None;
    }

    let cx = bounds.x.saturating_add((bounds.width as i32) / 2);
    let cy = bounds.y.saturating_add((bounds.height as i32) / 2);
    let scale = monitors
        .iter()
        .find(|m| {
            let mp = m.position();
            let ms = m.size();
            cx >= mp.x
                && cy >= mp.y
                && cx < mp.x.saturating_add(ms.width as i32)
                && cy < mp.y.saturating_add(ms.height as i32)
        })
        .map(|m| m.scale_factor())
        .or_else(|| {
            app.get_webview_window("main")
                .and_then(|m| m.scale_factor().ok())
        })
        .unwrap_or(1.0);

    let lx = bounds.x as f64 / scale;
    let ly = bounds.y as f64 / scale;
    let lw = bounds.width as f64 / scale;
    let lh = bounds.height as f64 / scale;
    let size = if resizable && lw >= min_width && lh >= min_height {
        Some((lw, lh))
    } else {
        None
    };
    Some((lx, ly, size))
}

pub fn position_subwindow(
    app: &AppHandle,
    win: &WebviewWindow,
    label: &str,
    min_width: f64,
    min_height: f64,
    resizable: bool,
) {
    let store = app.state::<WindowStateStore>();
    let monitors = win.available_monitors().unwrap_or_default();

    if let Some(bounds) = store.get(label) {
        if is_visible_on_monitors(&bounds, &monitors) {
            let scale = win.scale_factor().unwrap_or(1.0);
            let min_pw = (min_width * scale).round() as u32;
            let min_ph = (min_height * scale).round() as u32;
            if resizable && bounds.width >= min_pw && bounds.height >= min_ph {
                let _ = win.set_size(Size::Physical(PhysicalSize::new(
                    bounds.width,
                    bounds.height,
                )));
            }
            let _ = win.set_position(Position::Physical(PhysicalPosition::new(
                bounds.x, bounds.y,
            )));
            return;
        }
    }

    // Center subwindow relative to the main window when main is visible & focused,
    // otherwise center on the primary monitor (e.g. popup triggered over Chrome).
    let use_main_anchor =
        label != "confirm-download" && label != "details" && label != "download-complete";
    if let Some(main_win) = app.get_webview_window("main") {
        let main_ok = !main_win.is_minimized().unwrap_or(false)
            && main_win.is_visible().unwrap_or(false)
            && (use_main_anchor || main_win.is_focused().unwrap_or(false));
        if main_ok {
            if let (Ok(main_pos), Ok(main_outer), Ok(sub_outer)) = (
                main_win.outer_position(),
                main_win.outer_size(),
                win.outer_size(),
            ) {
                let mut x = main_pos.x + (main_outer.width as i32 - sub_outer.width as i32) / 2;
                let mut y = main_pos.y + (main_outer.height as i32 - sub_outer.height as i32) / 2;

                if let Ok(Some(mon)) = main_win.current_monitor() {
                    let mp = mon.position();
                    let ms = mon.size();
                    let max_x = mp.x + (ms.width as i32 - sub_outer.width as i32).max(0);
                    let max_y = mp.y + (ms.height as i32 - sub_outer.height as i32).max(0);
                    x = x.clamp(mp.x, max_x);
                    y = y.clamp(mp.y, max_y);
                }

                let _ = win.set_position(Position::Physical(PhysicalPosition::new(x, y)));
                return;
            }
        }
    }

    if let Ok(Some(mon)) = win.current_monitor().or_else(|_| win.primary_monitor()) {
        center_on_monitor(win, &mon);
    } else {
        let _ = win.center();
    }
}

pub fn handle_window_event(win: &Window, event: &WindowEvent) {
    let app = win.app_handle();
    match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            if let Some(store) = app.try_state::<WindowStateStore>() {
                store.record_from_window(app, win, false);
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            if let Some(store) = app.try_state::<WindowStateStore>() {
                store.record_from_window(app, win, true);
            }
            if win.label() == "main" {
                let exiting = app
                    .try_state::<AppExitingFlag>()
                    .map(|f| f.is_exiting())
                    .unwrap_or(false);
                if !exiting {
                    api.prevent_close();
                    let _ = win.hide();
                }
            }
        }
        WindowEvent::Destroyed => {
            if let Some(store) = app.try_state::<WindowStateStore>() {
                store.record_from_window(app, win, true);
            }
        }
        _ => {}
    }
}
