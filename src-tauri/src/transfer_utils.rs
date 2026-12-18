use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

use crate::logger;

/// Global async token-bucket bandwidth limiter shared across direct HTTP and media downloads.
/// Zero-overhead fast path when limit_bps == 0 (Unlimited).
#[derive(Clone)]
pub struct BandwidthLimiter {
    limit_bps: Arc<AtomicU64>,
    bucket: Arc<Mutex<BucketState>>,
}

struct BucketState {
    tokens: f64,
    last_refill: Instant,
}

impl BandwidthLimiter {
    pub fn new(initial_kbps: u32) -> Self {
        let bps = (initial_kbps as u64).saturating_mul(1024);
        Self {
            limit_bps: Arc::new(AtomicU64::new(bps)),
            bucket: Arc::new(Mutex::new(BucketState {
                tokens: bps as f64 * 0.25,
                last_refill: Instant::now(),
            })),
        }
    }

    pub fn set_limit_kbps(&self, kbps: u32) {
        let bps = (kbps as u64).saturating_mul(1024);
        let prev = self.limit_bps.swap(bps, Ordering::Relaxed);
        if prev != bps {
            if bps == 0 {
                logger::info("engine", None, "Global speed limit set to Unlimited");
            } else {
                logger::info(
                    "engine",
                    None,
                    format!("Global speed limit updated to {}", logger::fmt_speed(bps)),
                );
            }
        }
    }

    pub fn limit_kbps(&self) -> u32 {
        (self.limit_bps.load(Ordering::Relaxed) / 1024) as u32
    }

    /// Account for `bytes` transferred and sleep briefly if the global rate cap is exceeded.
    pub async fn consume(&self, bytes: usize) {
        let rate = self.limit_bps.load(Ordering::Relaxed);
        if rate == 0 || bytes == 0 {
            return;
        }
        let sleep_dur = {
            let mut st = self.bucket.lock().await;
            let now = Instant::now();
            let elapsed = now.duration_since(st.last_refill).as_secs_f64();
            st.last_refill = now;

            let rate_f = rate as f64;
            let max_burst = (rate_f * 0.30).max(65_536.0);
            st.tokens = (st.tokens + elapsed * rate_f).min(max_burst);
            st.tokens -= bytes as f64;

            if st.tokens < 0.0 {
                let deficit_secs = (-st.tokens) / rate_f;
                // Cap any single wait slice to 500ms so pauses/cancellations stay responsive
                Some(Duration::from_secs_f64(deficit_secs.min(0.5)))
            } else {
                None
            }
        };
        if let Some(d) = sleep_dur {
            tokio::time::sleep(d).await;
        }
    }
}

/// Minimal pure-Rust RFC 1321 MD5 hasher for Content-MD5 verification (zero external crates).
pub struct Md5 {
    state: [u32; 4],
    total_len: u64,
    buf: [u8; 64],
    buf_len: usize,
}

impl Md5 {
    pub fn new() -> Self {
        Self {
            state: [0x6745_2301, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476],
            total_len: 0,
            buf: [0u8; 64],
            buf_len: 0,
        }
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_len += data.len() as u64;
        if self.buf_len > 0 {
            let need = 64 - self.buf_len;
            if data.len() < need {
                self.buf[self.buf_len..self.buf_len + data.len()].copy_from_slice(data);
                self.buf_len += data.len();
                return;
            }
            self.buf[self.buf_len..64].copy_from_slice(&data[..need]);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
            data = &data[need..];
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub fn finalize(mut self) -> [u8; 16] {
        let bit_len = self.total_len.wrapping_mul(8);
        self.update(&[0x80]);
        let pad_zeros = if self.buf_len <= 56 {
            56 - self.buf_len
        } else {
            120 - self.buf_len
        };
        let zeros = [0u8; 64];
        let mut rem = pad_zeros;
        while rem > 0 {
            let take = rem.min(64);
            self.update(&zeros[..take]);
            rem -= take;
        }
        self.update(&bit_len.to_le_bytes());
        let mut out = [0u8; 16];
        for (i, word) in self.state.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&word.to_le_bytes());
        }
        out
    }

    fn compress(&mut self, block: &[u8; 64]) {
        const S: [u32; 64] = [
            7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
            5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20,
            4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
            6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
        ];
        const K: [u32; 64] = [
            0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee,
            0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
            0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
            0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
            0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa,
            0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
            0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
            0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
            0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
            0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
            0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05,
            0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
            0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039,
            0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
            0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
            0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
        ];

        let mut m = [0u32; 16];
        for i in 0..16 {
            m[i] = u32::from_le_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }

        let [mut a, mut b, mut c, mut d] = self.state;
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = temp;
        }
        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
    }
}

#[cfg(test)]
pub fn md5_hex(bytes: &[u8]) -> String {
    let mut h = Md5::new();
    h.update(bytes);
    format_hex(&h.finalize())
}

fn format_hex(digest: &[u8; 16]) -> String {
    let mut s = String::with_capacity(32);
    for b in digest {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

fn decode_base64_16(input: &str) -> Option<[u8; 16]> {
    let mut vals = Vec::with_capacity(24);
    for b in input.trim().bytes() {
        if b == b'=' {
            break;
        }
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b' ' | b'\t' | b'\r' | b'\n' => continue,
            _ => return None,
        };
        vals.push(v);
    }
    let mut out = Vec::with_capacity(18);
    let mut i = 0;
    while i + 1 < vals.len() {
        let a = vals[i];
        let b = vals[i + 1];
        out.push((a << 2) | (b >> 4));
        if i + 2 < vals.len() {
            let c = vals[i + 2];
            out.push((b << 4) | (c >> 2));
            if i + 3 < vals.len() {
                let d = vals[i + 3];
                out.push((c << 6) | d);
            }
        }
        i += 4;
    }
    if out.len() != 16 {
        return None;
    }
    let mut arr = [0u8; 16];
    arr.copy_from_slice(&out);
    Some(arr)
}

fn compute_file_md5_sync(path: &Path) -> Result<[u8; 16], String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|e| format!("Checksum open error: {e}"))?;
    let mut hasher = Md5::new();
    let mut buf = [0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("Checksum read error: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize())
}

/// Validates downloaded file size (against expected Content-Length) and Content-MD5 header when present.
pub async fn verify_downloaded_file(
    task_id: &str,
    path: &Path,
    expected_bytes: u64,
    content_md5_header: Option<&str>,
) -> Result<(), String> {
    let meta = tokio::fs::metadata(path)
        .await
        .map_err(|e| format!("Integrity check failed (missing file): {e}"))?;
    let actual_len = meta.len();

    if expected_bytes > 0 && actual_len != expected_bytes {
        let msg = format!(
            "Integrity mismatch: expected {} ({} B), got {} ({} B)",
            logger::fmt_bytes(expected_bytes),
            expected_bytes,
            logger::fmt_bytes(actual_len),
            actual_len
        );
        logger::error("verify", Some(task_id), &msg);
        return Err(msg);
    }

    if let Some(raw_md5) = content_md5_header.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(expected_digest) = decode_base64_16(raw_md5) {
            let p_owned = path.to_path_buf();
            let t0 = Instant::now();
            let actual_digest = tokio::task::spawn_blocking(move || compute_file_md5_sync(&p_owned))
                .await
                .map_err(|e| format!("Checksum task error: {e}"))??;
            if actual_digest != expected_digest {
                let msg = format!(
                    "Content-MD5 checksum mismatch: expected {}, got {}",
                    format_hex(&expected_digest),
                    format_hex(&actual_digest)
                );
                logger::error("verify", Some(task_id), &msg);
                return Err(msg);
            }
            logger::ok(
                "verify",
                Some(task_id),
                format!(
                    "Content-MD5 verified OK ({}) [+{}]",
                    format_hex(&actual_digest),
                    logger::fmt_elapsed(t0.elapsed())
                ),
            );
            return Ok(());
        }
    }

    if expected_bytes > 0 {
        logger::debug(
            "verify",
            Some(task_id),
            format!("File size verified OK ({})", logger::fmt_bytes(actual_len)),
        );
    }
    Ok(())
}

fn is_supported_auto_extract_archive(path: &Path) -> bool {
    let lower = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    lower.ends_with(".zip")
        || lower.ends_with(".tar")
        || lower.ends_with(".tgz")
        || lower.ends_with(".tar.gz")
}

/// Automatically extracts .zip / .tar / .tar.gz archives into a sibling subfolder using built-in Windows tar.exe.
pub async fn maybe_extract_archive(task_id: &str, archive_path: &Path) -> Option<PathBuf> {
    if !is_supported_auto_extract_archive(archive_path) {
        return None;
    }
    let parent = archive_path.parent()?;
    let file_name = archive_path.file_name()?.to_string_lossy();
    let stem = if file_name.to_ascii_lowercase().ends_with(".tar.gz") {
        file_name[..file_name.len() - 7].to_string()
    } else {
        archive_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("extracted")
            .to_string()
    };
    let clean_stem = if stem.trim().is_empty() {
        "extracted".to_string()
    } else {
        stem.trim().to_string()
    };

    let mut dest_dir = parent.join(&clean_stem);
    if dest_dir.exists() {
        for idx in 1..100 {
            let candidate = parent.join(format!("{clean_stem} ({idx})"));
            if !candidate.exists() {
                dest_dir = candidate;
                break;
            }
        }
    }
    if let Err(e) = tokio::fs::create_dir_all(&dest_dir).await {
        logger::warn(
            "archive",
            Some(task_id),
            format!("Auto-extract skipped (cannot create folder): {e}"),
        );
        return None;
    }

    let t0 = Instant::now();
    logger::info(
        "archive",
        Some(task_id),
        format!(
            "Auto-extracting \"{}\" -> \"{}\"",
            file_name,
            dest_dir.display()
        ),
    );

    let mut cmd = tokio::process::Command::new("tar");
    cmd.arg("-xf")
        .arg(archive_path)
        .arg("-C")
        .arg(&dest_dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x0800_4000); // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
    }

    match cmd.output().await {
        Ok(out) if out.status.success() => {
            logger::ok(
                "archive",
                Some(task_id),
                format!(
                    "Extracted \"{}\" -> \"{}\" [+{}]",
                    file_name,
                    dest_dir.display(),
                    logger::fmt_elapsed(t0.elapsed())
                ),
            );
            Some(dest_dir)
        }
        Ok(out) => {
            let err_s = String::from_utf8_lossy(&out.stderr).trim().to_string();
            logger::warn(
                "archive",
                Some(task_id),
                format!(
                    "Auto-extract failed (exit {:?}): {}",
                    out.status.code(),
                    if err_s.is_empty() { "unsupported archive format" } else { &err_s }
                ),
            );
            let _ = tokio::fs::remove_dir(&dest_dir).await;
            None
        }
        Err(e) => {
            logger::warn("archive", Some(task_id), format!("Auto-extract spawn failed: {e}"));
            let _ = tokio::fs::remove_dir(&dest_dir).await;
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn md5_matches_rfc1321_vectors() {
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            md5_hex(b"message digest"),
            "f96b697d7cb7938d525a2f31aaf161d0"
        );
    }

    #[test]
    fn base64_md5_decoder_works() {
        // MD5("abc") = 900150983cd24fb0d6963f7d28e17f72 -> base64 "kAFQmDzST7DWlj99KOF/cg=="
        let decoded = decode_base64_16("kAFQmDzST7DWlj99KOF/cg==").expect("valid b64");
        assert_eq!(format_hex(&decoded), "900150983cd24fb0d6963f7d28e17f72");
        assert!(decode_base64_16("not-valid!!!").is_none());
    }

    #[tokio::test]
    async fn bandwidth_limiter_throttles_when_capped_and_is_instant_when_unlimited() {
        let unlimited = BandwidthLimiter::new(0);
        let t0 = Instant::now();
        unlimited.consume(512 * 1024).await;
        assert!(t0.elapsed() < Duration::from_millis(50));

        // 200 KB/s cap: initial burst is 64 KB; consuming 180 KB should wait noticeably (> 200ms)
        let capped = BandwidthLimiter::new(200);
        let t1 = Instant::now();
        capped.consume(90 * 1024).await;
        capped.consume(90 * 1024).await;
        assert!(
            t1.elapsed() >= Duration::from_millis(150),
            "expected throttling delay, got {:?}",
            t1.elapsed()
        );
    }

    #[tokio::test]
    async fn verify_downloaded_file_checks_size_and_md5() {
        let dir = std::env::temp_dir().join(format!("tl_verify_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("sample.bin");
        std::fs::write(&file, b"abc").unwrap();

        // Valid size + valid Content-MD5
        assert!(
            verify_downloaded_file("t1", &file, 3, Some("kAFQmDzST7DWlj99KOF/cg=="))
                .await
                .is_ok()
        );
        // Wrong size fails
        assert!(verify_downloaded_file("t1", &file, 99, None).await.is_err());
        // Wrong MD5 fails
        assert!(
            verify_downloaded_file("t1", &file, 3, Some("1B2M2Y8AsgTpgAmY7PhCfg=="))
                .await
                .is_err()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn auto_extract_archive_extracts_zip_into_sibling_folder() {
        let dir = std::env::temp_dir().join(format!("tl_zip_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let src_txt = dir.join("hello.txt");
        std::fs::write(&src_txt, b"threadlink archive ok").unwrap();
        let archive = dir.join("bundle.zip");

        // Create a real zip archive using built-in Windows tar -a -cf
        let status = tokio::process::Command::new("tar")
            .args(["-a", "-cf"])
            .arg(&archive)
            .arg("-C")
            .arg(&dir)
            .arg("hello.txt")
            .status()
            .await
            .expect("tar.exe available");
        assert!(status.success());

        let extracted_dir = maybe_extract_archive("t_zip", &archive)
            .await
            .expect("archive should auto-extract");
        let extracted_txt = std::fs::read_to_string(extracted_dir.join("hello.txt")).unwrap();
        assert_eq!(extracted_txt, "threadlink archive ok");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
