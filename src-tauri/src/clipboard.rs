#[tauri::command]
pub fn read_clipboard_text() -> Result<String, String> {
    read_native_clipboard()
}

#[tauri::command]
pub fn write_clipboard_text(text: String) -> Result<(), String> {
    write_native_clipboard(&text)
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
