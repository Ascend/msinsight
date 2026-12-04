/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */
use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
};

pub(crate) struct AssetResponse {
    pub status: u16,
    pub content_range: Option<String>,
    pub content_length: u64,
    pub body: Vec<u8>,
}

pub(crate) enum AssetRequest<'a> {
    Head,
    Get(Option<&'a str>),
}

enum ByteRange {
    Full,
    Partial { start: u64, end: u64 },
    Unsatisfiable,
}

fn parse_range(header: &str, size: u64) -> ByteRange {
    let Some((unit, value)) = header.trim().split_once('=') else {
        return ByteRange::Full;
    };
    // Multipart ranges are optional. Ignore them rather than returning an
    // incorrect single-part 206 response.
    if !unit.eq_ignore_ascii_case("bytes") || value.contains(',') {
        return ByteRange::Full;
    }
    let Some((first, last)) = value.split_once('-') else {
        return ByteRange::Full;
    };
    let decimal = |value: &str| -> Option<u64> {
        if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        value.parse().ok()
    };
    if first.is_empty() {
        let Some(suffix) = decimal(last) else {
            return ByteRange::Full;
        };
        return if size == 0 || suffix == 0 {
            ByteRange::Unsatisfiable
        } else {
            ByteRange::Partial {
                start: size.saturating_sub(suffix),
                end: size - 1,
            }
        };
    }
    let Some(start) = decimal(first) else {
        return ByteRange::Full;
    };
    let end = if last.is_empty() {
        u64::MAX
    } else if let Some(end) = decimal(last) {
        end
    } else {
        return ByteRange::Full;
    };
    if end < start {
        return ByteRange::Full;
    }
    if start >= size {
        return ByteRange::Unsatisfiable;
    }
    ByteRange::Partial { start, end: end.min(size - 1) }
}

// The caller must first resolve the path through the frontend resource boundary.
pub(crate) fn read_frontend_asset(
    path: &Path,
    request: AssetRequest<'_>,
) -> io::Result<AssetResponse> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let range = match request {
        AssetRequest::Head => {
            return Ok(AssetResponse {
                status: 200,
                content_range: None,
                content_length: size,
                body: Vec::new(),
            });
        }
        AssetRequest::Get(range) => range,
    };
    let selection =
        range.map_or(ByteRange::Full, |header| parse_range(header, size));
    let (status, content_range, start, length) = match selection {
        ByteRange::Full => (200, None, 0, size),
        ByteRange::Partial { start, end } => (
            206,
            Some(format!("bytes {start}-{end}/{size}")),
            start,
            end - start + 1,
        ),
        ByteRange::Unsatisfiable => {
            return Ok(AssetResponse {
                status: 416,
                content_range: Some(format!("bytes */{size}")),
                content_length: 0,
                body: Vec::new(),
            });
        }
    };
    file.seek(SeekFrom::Start(start))?;
    let mut body = Vec::new();
    file.take(length).read_to_end(&mut body)?;
    if body.len() as u64 != length {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "asset changed during read",
        ));
    }
    Ok(AssetResponse { status, content_range, content_length: length, body })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
        time::{SystemTime, UNIX_EPOCH},
    };

    struct Fixture(PathBuf);
    impl Fixture {
        fn new(bytes: &[u8]) -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "insight-asset-{}-{}-{}.bin",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT.fetch_add(1, Ordering::Relaxed),
            ));
            fs::write(&path, bytes).unwrap();
            Self(path)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }

    #[test]
    fn serves_exact_requested_bytes_for_video_seeking() {
        let file = Fixture::new(b"0123456789");
        for (range, expected, content_range) in [
            ("bytes=2-5", b"2345".as_slice(), "bytes 2-5/10"),
            ("bytes=6-", b"6789".as_slice(), "bytes 6-9/10"),
            ("bytes=-3", b"789".as_slice(), "bytes 7-9/10"),
            ("bytes=8-99", b"89".as_slice(), "bytes 8-9/10"),
            ("bytes=-99", b"0123456789".as_slice(), "bytes 0-9/10"),
            ("bytes=0-0", b"0".as_slice(), "bytes 0-0/10"),
            ("bytes=0-", b"0123456789".as_slice(), "bytes 0-9/10"),
        ] {
            let response = read_frontend_asset(&file.0, AssetRequest::Get(Some(range))).unwrap();
            assert_eq!(response.status, 206, "{range}");
            assert_eq!(response.content_range.as_deref(), Some(content_range));
            assert_eq!(response.content_length, expected.len() as u64);
            assert_eq!(response.body, expected);
        }
    }

    #[test]
    fn rejects_unsatisfiable_ranges_with_the_total_length() {
        let file = Fixture::new(b"0123456789");
        for range in ["bytes=10-", "bytes=20-30", "bytes=-0"] {
            let response = read_frontend_asset(&file.0, AssetRequest::Get(Some(range))).unwrap();
            assert_eq!(response.status, 416);
            assert_eq!(response.content_range.as_deref(), Some("bytes */10"));
            assert!(response.body.is_empty());
        }
        let empty = Fixture::new(b"");
        let response = read_frontend_asset(&empty.0, AssetRequest::Get(Some("bytes=0-"))).unwrap();
        assert_eq!(response.status, 416);
        assert_eq!(response.content_range.as_deref(), Some("bytes */0"));
    }

    #[test]
    fn preserves_full_responses_when_range_is_absent_or_ignored() {
        let file = Fixture::new(b"0123456789");
        for range in [
            None,
            Some("items=0-1"),
            Some("bytes=bad"),
            Some("bytes=5-2"),
            Some("bytes=0-1,4-5"),
            Some("bytes=18446744073709551616-"),
            Some("bytes=+1-2"),
        ] {
            let response = read_frontend_asset(&file.0, AssetRequest::Get(range)).unwrap();
            assert_eq!(response.status, 200, "{range:?}");
            assert_eq!(response.content_range, None);
            assert_eq!(response.body, b"0123456789");
        }
        let empty = Fixture::new(b"");
        let response = read_frontend_asset(&empty.0, AssetRequest::Get(None)).unwrap();
        assert_eq!(response.status, 200);
        assert!(response.body.is_empty());
    }

    #[test]
    fn head_returns_file_length_without_a_body() {
        let file = Fixture::new(b"0123456789");
        let response = read_frontend_asset(&file.0, AssetRequest::Head).unwrap();
        assert_eq!(response.status, 200);
        assert_eq!(response.content_range, None);
        assert_eq!(response.content_length, 10);
        assert!(response.body.is_empty());
    }
}
