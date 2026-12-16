use std::collections::HashMap;
use std::sync::Mutex;
use tauri::State;

pub struct FileIconCache {
    entries: Mutex<HashMap<String, Option<String>>>,
}

impl FileIconCache {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }
}

#[tauri::command]
pub fn get_file_type_icons(
    state: State<'_, FileIconCache>,
    extensions: Vec<String>,
) -> HashMap<String, String> {
    let mut result = HashMap::new();
    let Ok(mut cache) = state.entries.lock() else {
        return result;
    };

    for raw in extensions {
        let ext = raw
            .trim()
            .trim_start_matches('.')
            .to_ascii_lowercase();
        if ext.is_empty() || ext.len() > 16 || !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
            continue;
        }
        if let Some(cached) = cache.get(&ext) {
            if let Some(uri) = cached {
                result.insert(ext, uri.clone());
            }
            continue;
        }

        let extracted = extract_ext_icon_data_uri(&ext);
        if let Some(ref uri) = extracted {
            result.insert(ext.clone(), uri.clone());
        }
        cache.insert(ext, extracted);
    }

    result
}

#[cfg(not(target_os = "windows"))]
fn extract_ext_icon_data_uri(_ext: &str) -> Option<String> {
    None
}

#[cfg(target_os = "windows")]
fn extract_ext_icon_data_uri(ext: &str) -> Option<String> {
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use std::ptr::null_mut;

    const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;
    const SHGFI_ICON: u32 = 0x0000_0100;
    const SHGFI_USEFILEATTRIBUTES: u32 = 0x0000_0010;
    const SHGFI_LARGEICON: u32 = 0x0000_0000;
    const DIB_RGB_COLORS: u32 = 0;

    #[repr(C)]
    struct ShFileInfoW {
        h_icon: *mut c_void,
        i_icon: i32,
        dw_attributes: u32,
        sz_display_name: [u16; 260],
        sz_type_name: [u16; 80],
    }

    #[repr(C)]
    struct IconInfo {
        f_icon: i32,
        x_hotspot: u32,
        y_hotspot: u32,
        hbm_mask: *mut c_void,
        hbm_color: *mut c_void,
    }

    #[repr(C)]
    struct Bitmap {
        bm_type: i32,
        bm_width: i32,
        bm_height: i32,
        bm_width_bytes: i32,
        bm_planes: u16,
        bm_bits_pixel: u16,
        bm_bits: *mut c_void,
    }

    #[repr(C)]
    struct BitmapInfoHeader {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHGetFileInfoW(
            psz_path: *const u16,
            dw_file_attributes: u32,
            psfi: *mut ShFileInfoW,
            cb_file_info: u32,
            u_flags: u32,
        ) -> usize;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetIconInfo(h_icon: *mut c_void, piconinfo: *mut IconInfo) -> i32;
        fn DestroyIcon(h_icon: *mut c_void) -> i32;
        fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn GetObjectW(h: *mut c_void, c: i32, pv: *mut c_void) -> i32;
        fn GetDIBits(
            hdc: *mut c_void,
            hbm: *mut c_void,
            start: u32,
            c_lines: u32,
            lpv_bits: *mut c_void,
            lpbmi: *mut BitmapInfoHeader,
            usage: u32,
        ) -> i32;
        fn DeleteObject(ho: *mut c_void) -> i32;
    }

    let wide_name: Vec<u16> = format!("file.{ext}\0").encode_utf16().collect();

    unsafe {
        let mut sfi: ShFileInfoW = zeroed();
        let res = SHGetFileInfoW(
            wide_name.as_ptr(),
            FILE_ATTRIBUTE_NORMAL,
            &mut sfi,
            size_of::<ShFileInfoW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON | SHGFI_USEFILEATTRIBUTES,
        );
        if res == 0 || sfi.h_icon.is_null() {
            return None;
        }

        let mut ii: IconInfo = zeroed();
        if GetIconInfo(sfi.h_icon, &mut ii) == 0 {
            DestroyIcon(sfi.h_icon);
            return None;
        }

        let target_bmp = if !ii.hbm_color.is_null() {
            ii.hbm_color
        } else {
            ii.hbm_mask
        };

        let mut bmp: Bitmap = zeroed();
        let got_obj = if !target_bmp.is_null() {
            GetObjectW(
                target_bmp,
                size_of::<Bitmap>() as i32,
                (&mut bmp as *mut Bitmap).cast(),
            )
        } else {
            0
        };

        let (w, h) = if got_obj > 0 && bmp.bm_width > 0 && bmp.bm_height > 0 {
            let real_h = if ii.hbm_color.is_null() && bmp.bm_height >= bmp.bm_width * 2 {
                bmp.bm_height / 2
            } else {
                bmp.bm_height
            };
            (bmp.bm_width.min(256), real_h.min(256))
        } else {
            (0, 0)
        };

        let ico_bytes = if w > 0 && h > 0 && !ii.hbm_color.is_null() {
            let hdc = GetDC(null_mut());
            let mut bi = BitmapInfoHeader {
                bi_size: size_of::<BitmapInfoHeader>() as u32,
                bi_width: w,
                bi_height: h, // positive = bottom-up DIB (ICO native layout)
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: 0, // BI_RGB
                bi_size_image: (w as u32) * (h as u32) * 4,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            };

            let byte_len = (w as usize) * (h as usize) * 4;
            let mut pixels = vec![0u8; byte_len];
            let lines = GetDIBits(
                hdc,
                ii.hbm_color,
                0,
                h as u32,
                pixels.as_mut_ptr().cast(),
                &mut bi,
                DIB_RGB_COLORS,
            );

            if lines > 0 {
                // If icon lacks an alpha channel, synthesize alpha from hbmMask
                let has_alpha = pixels.chunks_exact(4).any(|px| px[3] != 0);
                if !has_alpha && !ii.hbm_mask.is_null() {
                    let mut mask_pixels = vec![0u8; byte_len];
                    let mut mbi = BitmapInfoHeader {
                        bi_size: size_of::<BitmapInfoHeader>() as u32,
                        bi_width: w,
                        bi_height: h,
                        bi_planes: 1,
                        bi_bit_count: 32,
                        bi_compression: 0,
                        bi_size_image: byte_len as u32,
                        bi_x_pels_per_meter: 0,
                        bi_y_pels_per_meter: 0,
                        bi_clr_used: 0,
                        bi_clr_important: 0,
                    };
                    if GetDIBits(
                        hdc,
                        ii.hbm_mask,
                        0,
                        h as u32,
                        mask_pixels.as_mut_ptr().cast(),
                        &mut mbi,
                        DIB_RGB_COLORS,
                    ) > 0
                    {
                        for (px, mpx) in pixels.chunks_exact_mut(4).zip(mask_pixels.chunks_exact(4)) {
                            px[3] = if mpx[0] == 0 { 255 } else { 0 };
                        }
                    }
                }
            }

            ReleaseDC(null_mut(), hdc);

            if lines > 0 {
                Some(encode_ico_dib(w as u32, h as u32, &pixels))
            } else {
                None
            }
        } else {
            None
        };

        if !ii.hbm_color.is_null() {
            DeleteObject(ii.hbm_color);
        }
        if !ii.hbm_mask.is_null() {
            DeleteObject(ii.hbm_mask);
        }
        DestroyIcon(sfi.h_icon);

        ico_bytes.map(|bytes| format!("data:image/x-icon;base64,{}", encode_base64(&bytes)))
    }
}

#[cfg(target_os = "windows")]
fn encode_ico_dib(w: u32, h: u32, bgra_pixels: &[u8]) -> Vec<u8> {
    let and_stride = ((w + 31) / 32) * 4;
    let and_size = and_stride * h;
    let dib_header_size = 40u32;
    let image_bytes = dib_header_size + (bgra_pixels.len() as u32) + and_size;

    let mut out = Vec::with_capacity(22 + image_bytes as usize);
    // ICONDIR
    out.extend_from_slice(&[0, 0, 1, 0, 1, 0]);
    // ICONDIRENTRY
    out.push(if w >= 256 { 0 } else { w as u8 });
    out.push(if h >= 256 { 0 } else { h as u8 });
    out.push(0); // color count
    out.push(0); // reserved
    out.extend_from_slice(&1u16.to_le_bytes()); // planes
    out.extend_from_slice(&32u16.to_le_bytes()); // bpp
    out.extend_from_slice(&image_bytes.to_le_bytes());
    out.extend_from_slice(&22u32.to_le_bytes()); // image offset

    // BITMAPINFOHEADER
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(w as i32).to_le_bytes());
    out.extend_from_slice(&((h * 2) as i32).to_le_bytes()); // XOR + AND mask height
    out.extend_from_slice(&1u16.to_le_bytes()); // planes
    out.extend_from_slice(&32u16.to_le_bytes()); // bpp
    out.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    out.extend_from_slice(&(bgra_pixels.len() as u32).to_le_bytes());
    out.extend_from_slice(&[0u8; 16]); // pels/clr fields

    out.extend_from_slice(bgra_pixels);
    out.resize(out.len() + and_size as usize, 0);
    out
}

#[cfg(target_os = "windows")]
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
