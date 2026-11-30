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
//! Package download, resume, cache publication and verification.
use super::{agent, package_cache, update_proxy, CachedPackage, Sender, UpdateLog, WorkerEvent};
use crate::update_metadata::Package;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

#[cfg(test)]
pub(super) fn download(
    package: &Package,
    directory: &Path,
    cancelled: &AtomicBool,
    sender: &Sender,
) -> Result<Option<CachedPackage>, &'static str> {
    download_logged(package, directory, cancelled, sender, None, "")
}

pub(super) fn parse_content_range(header: &str) -> Option<(u64, u64, Option<u64>)> {
    let header = header.trim();
    let stripped = header.strip_prefix("bytes ")?.trim_start();
    let (range_part, total_part) = stripped.split_once('/')?;
    let (start_str, end_str) = range_part.split_once('-')?;
    let start = start_str.trim().parse::<u64>().ok()?;
    let end = end_str.trim().parse::<u64>().ok()?;
    if end < start { return None; }
    let total = if total_part.trim() == "*" {
        None
    } else {
        Some(total_part.trim().parse::<u64>().ok()?)
    };
    if total.is_some_and(|n| end >= n) { return None; }
    Some((start, end, total))
}

fn parse_content_range_total(header: &str) -> Option<u64> {
    parse_content_range(header).and_then(|(_, _, total)| total)
}

fn sleep_cancel_responsive(duration: Duration, cancelled: &AtomicBool) -> bool {
    let step = if cfg!(test) {
        Duration::from_millis(10)
    } else {
        Duration::from_millis(100)
    };
    let mut elapsed = Duration::ZERO;
    while elapsed < duration {
        if cancelled.load(Ordering::Acquire) {
            return false;
        }
        let to_sleep = step.min(duration - elapsed);
        thread::sleep(to_sleep);
        elapsed += to_sleep;
    }
    !cancelled.load(Ordering::Acquire)
}

#[cfg(windows)]
pub(super) fn available_space(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    extern "system" {
        fn GetDiskFreeSpaceExW(
            lpDirectoryName: *const u16,
            lpFreeBytesAvailableToCaller: *mut u64,
            lpTotalNumberOfBytes: *mut u64,
            lpTotalNumberOfFreeBytes: *mut u64,
        ) -> i32;
    }

    let mut candidate = path;
    loop {
        let mut wide: Vec<u16> = candidate.as_os_str().encode_wide().collect();
        wide.push(0);
        let mut available = 0u64;
        let mut total = 0u64;
        let mut free = 0u64;
        let ret = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut available,
                &mut total,
                &mut free,
            )
        };
        if ret != 0 {
            return Some(available);
        }
        match candidate.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => candidate = parent,
            _ => break,
        }
    }
    None
}

#[cfg(not(windows))]
pub(super) fn available_space(path: &Path) -> Option<u64> {
    let mut candidate = path;
    loop {
        if candidate.exists() {
            if let Ok(output) = std::process::Command::new("df").arg("-Pk").arg(candidate).output() {
                if output.status.success() {
                    let stdout = String::from_utf8_lossy(&output.stdout);
                    if let Some(line) = stdout.lines().nth(1) {
                        let parts: Vec<&str> = line.split_whitespace().collect();
                        if parts.len() >= 4 {
                            if let Ok(avail_kb) = parts[3].parse::<u64>() {
                                return Some(avail_kb * 1024);
                            }
                        }
                    }
                }
            }
        }
        match candidate.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => candidate = parent,
            _ => break,
        }
    }
    None
}

const MAX_DOWNLOAD_ATTEMPTS: u32 = 3;

pub(super) fn download_logged(
    package: &Package,
    directory: &Path,
    cancelled: &AtomicBool,
    sender: &Sender,
    log: Option<&UpdateLog>,
    task: &str,
) -> Result<Option<CachedPackage>, &'static str> {
    if cancelled.load(Ordering::Acquire) {
        return Ok(None);
    }
    let expected = package.sha256.as_deref().ok_or("checksum_missing")?;
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("checksum");
    }
    fs::create_dir_all(directory).map_err(|_| "write")?;
    if !crate::update_metadata::allowed_url(&package.url) {
        return Err("source");
    }
    let name = format!("package-{}", &expected[..32].to_ascii_lowercase());
    let extension = package.cache_extension()?;
    let partial = directory.join(format!("{name}.{extension}.part"));
    let ready = directory.join(format!("{name}.{extension}"));
    let started = Instant::now();
    let remaining = || Duration::from_secs(7200).checked_sub(started.elapsed())
        .filter(|time| !time.is_zero()).ok_or("network");
    let cache_lock = loop {
        remaining()?;
        if cancelled.load(Ordering::Acquire) {
            return Ok(None);
        }
        match package_cache::PackageCacheLock::try_acquire(&ready).map_err(|_| "write")? {
            Some(lock) => break lock,
            None => thread::sleep(Duration::from_millis(100)),
        }
    };
    if let Some(log) = log {
        log.record(
            "download_started",
            serde_json::json!({
                "taskId": task,
                "sizeBytes": package.size_bytes,
                "expectedSha256": expected,
                "phase": "download",
                "proxy": update_proxy::proxy_diagnostics(),
            }),
        );
    }

    if ready.is_file() {
        match verify_package(&ready, package, cancelled, log, task) {
            Ok(()) => {
                let cached = CachedPackage::open(ready.clone()).map_err(|_| "write")?;
                if let Some(log) = log {
                    log.record("download_cache_hit", serde_json::json!({
                        "taskId": task, "phase": "download", "expectedSha256": expected,
                    }));
                }
                sender(WorkerEvent::Progress { received: package.size_bytes.unwrap_or(0), total: package.size_bytes });
                return Ok(Some(cached));
            }
            Err("cancelled") => return Ok(None),
            Err("checksum") => { cache_lock.remove_unused(&ready); }
            Err(reason) => return Err(reason),
        }
    }

    let reserve = 64 * 1024 * 1024; // 64 MB
    if let Some(expected_size) = package.size_bytes {
        if let Some(free_bytes) = available_space(directory) {
            let partial_len = fs::metadata(&partial).map(|m| m.len()).unwrap_or(0);
            let needed = expected_size.saturating_sub(partial_len).saturating_add(reserve);
            if free_bytes < needed {
                if let Some(log) = log {
                    log.record(
                        "download_space_insufficient",
                        serde_json::json!({
                            "taskId": task,
                            "requiredBytes": needed,
                            "availableBytes": free_bytes,
                            "phase": "download",
                        }),
                    );
                }
                return Err("installer_space");
            }
        }
    }

    let mut attempt = 1u32;
    let result = loop {
        if cancelled.load(Ordering::Acquire) {
            break Ok(false);
        }

        let mut offset = 0u64;
        let mut pre_hash = Sha256::new();
        if let Ok(meta) = fs::metadata(&partial) {
            if meta.is_file() {
                let file_len = meta.len();
                if package.size_bytes.is_some_and(|expected_size| file_len > expected_size) {
                    cache_lock.remove_unused(&partial);
                } else if file_len > 0 {
                    let mut valid = true;
                    if let Ok(mut existing_file) = fs::File::open(&partial) {
                        let mut buf = [0u8; 64 * 1024];
                        let mut read_bytes = 0u64;
                        while read_bytes < file_len {
                            if cancelled.load(Ordering::Acquire) {
                                break;
                            }
                            let to_read = (file_len - read_bytes).min(buf.len() as u64) as usize;
                            match existing_file.read(&mut buf[..to_read]) {
                                Ok(0) => break,
                                Ok(n) => {
                                    pre_hash.update(&buf[..n]);
                                    read_bytes += n as u64;
                                }
                                Err(_) => {
                                    valid = false;
                                    break;
                                }
                            }
                        }
                        if cancelled.load(Ordering::Acquire) {
                            break Ok(false);
                        }
                        if valid && read_bytes == file_len {
                            offset = file_len;
                        } else {
                            cache_lock.remove_unused(&partial);
                        }
                    } else {
                        cache_lock.remove_unused(&partial);
                    }
                }
            }
        }

        if let Some(expected_size) = package.size_bytes {
            if offset == expected_size {
                let actual = format!("{:x}", pre_hash.clone().finalize());
                if actual.eq_ignore_ascii_case(expected) {
                    if ready.exists() {
                        cache_lock.remove_unused(&ready);
                    }
                    if fs::rename(&partial, &ready).is_ok() {
                        if let Ok(cached) = CachedPackage::open(ready.clone()) {
                            sender(WorkerEvent::Progress {
                                received: expected_size,
                                total: Some(expected_size),
                            });
                            return Ok(Some(cached));
                        }
                    }
                    return Err("write");
                } else {
                    cache_lock.remove_unused(&partial);
                    offset = 0;
                    pre_hash = Sha256::new();
                }
            }
        }

        if offset > 0 {
            sender(WorkerEvent::Progress {
                received: offset,
                total: package.size_bytes,
            });
        }

        let attempt_result = (|| {
            if cancelled.load(Ordering::Acquire) {
                return Ok(false);
            }
            let mut req = agent(remaining()?).get(&package.url);
            if offset > 0 {
                req = req.header("Range", &format!("bytes={offset}-"));
            }
            let mut response = req.call().map_err(|_| "network")?;
            let mut status = response.status().as_u16();
            if let Some(log) = log {
                log.record(
                    "download_response",
                    serde_json::json!({
                        "taskId": task,
                        "httpStatus": status,
                        "offset": offset,
                        "attempt": attempt,
                    }),
                );
            }

            if status == 416 && offset > 0 {
                offset = 0;
                pre_hash = Sha256::new();
                let req = agent(remaining()?).get(&package.url);
                response = req.call().map_err(|_| "network")?;
                status = response.status().as_u16();
                if let Some(log) = log {
                    log.record(
                        "download_response_retry",
                        serde_json::json!({
                            "taskId": task,
                            "httpStatus": status,
                            "attempt": attempt,
                        }),
                    );
                }
            }

            if status == 206 && offset > 0 {
                let cr_header = response.headers().get("Content-Range").and_then(|v| v.to_str().ok());
                let range_info = cr_header.and_then(parse_content_range);
                let valid_range = range_info.is_some_and(|(start, end, total)| {
                    start == offset && total == package.size_bytes && total == end.checked_add(1)
                        && response.body().content_length().is_none_or(|n| n == end - start + 1)
                });
                if !valid_range {
                    if let Some(log) = log {
                        log.record(
                            "download_range_mismatch",
                            serde_json::json!({
                                "taskId": task,
                                "offset": offset,
                                "contentRange": cr_header,
                                "attempt": attempt,
                            }),
                        );
                    }
                    offset = 0;
                    pre_hash = Sha256::new();
                    let req = agent(remaining()?).get(&package.url);
                    response = req.call().map_err(|_| "network")?;
                    status = response.status().as_u16();
                    if let Some(log) = log {
                        log.record(
                            "download_response_retry",
                            serde_json::json!({
                                "taskId": task,
                                "httpStatus": status,
                                "attempt": attempt,
                            }),
                        );
                    }
                }
            }

            let (mut file, running_hash, running_received, total) = if status == 206 && offset > 0 {
                let file = OpenOptions::new()
                    .write(true)
                    .append(true)
                    .open(&partial)
                    .map_err(|_| "write")?;
                let total = package.size_bytes.or_else(|| {
                    response.headers().get("Content-Range").and_then(|v| v.to_str().ok()).and_then(parse_content_range_total)
                });
                (file, pre_hash, offset, total)
            } else if status == 200 {
                offset = 0;
                let declared = response.body().content_length();
                if let (Some(declared), Some(expected)) = (declared, package.size_bytes) {
                    if declared != expected {
                        return Err("download");
                    }
                }
                let file = OpenOptions::new()
                    .write(true)
                    .create(true)
                    .truncate(true)
                    .open(&partial)
                    .map_err(|_| "write")?;
                let total = package.size_bytes.or(declared);
                (file, Sha256::new(), 0, total)
            } else if matches!(status, 408 | 429 | 500..=599) {
                return Err("network");
            } else {
                return Err("download");
            };

            let mut reader = response.into_body().into_reader();
            receive_package_stream(
                &mut reader,
                &mut file,
                running_hash,
                running_received,
                total,
                expected,
                package.size_bytes,
                cancelled,
                sender,
                log.map(|log| (log, task)),
            )
        })();

        match attempt_result {
            Ok(completed) => break Ok(completed),
            Err("network") if attempt < MAX_DOWNLOAD_ATTEMPTS => {
                let delay = if cfg!(test) {
                    Duration::from_millis(50 * attempt as u64)
                } else {
                    Duration::from_secs(attempt as u64)
                };
                if let Some(log) = log {
                    log.record(
                        "download_retry_scheduled",
                        serde_json::json!({
                            "taskId": task,
                            "attempt": attempt,
                            "maxAttempts": MAX_DOWNLOAD_ATTEMPTS,
                            "delayMs": delay.as_millis() as u64,
                            "offset": offset,
                        }),
                    );
                }
                attempt += 1;
                if !sleep_cancel_responsive(delay, cancelled) {
                    break Ok(false);
                }
            }
            Err("checksum") if offset > 0 && attempt < MAX_DOWNLOAD_ATTEMPTS => {
                attempt += 1;
                cache_lock.remove_unused(&partial);
                if partial.exists() {
                    break Err("write");
                }
                continue;
            }
            Err(err) => break Err(err),
        }
    };

    if let Some(log) = log {
        log.record(
            "download_finished",
            serde_json::json!({
                "taskId": task,
                "elapsedMs": started.elapsed().as_millis() as u64,
                "reason": result.as_ref().err().copied(),
                "outcome": match &result {
                    Ok(true) => "completed",
                    Ok(false) => "cancelled",
                    Err(_) => "failed",
                },
            }),
        );
    }

    match result {
        Ok(true) => {
            if ready.exists() {
                cache_lock.remove_unused(&ready);
            }
            if fs::rename(&partial, &ready).is_err() {
                cache_lock.remove_unused(&partial);
                return Err("write");
            }
            if cancelled.load(Ordering::Acquire) {
                cache_lock.remove_unused(&ready);
                return Ok(None);
            }
            let cached = CachedPackage::open(ready).map_err(|_| "write")?;
            Ok(Some(cached))
        }
        Ok(false) => Ok(None),
        Err(err @ ("checksum" | "write")) => {
            cache_lock.remove_unused(&partial);
            Err(err)
        }
        Err("download") => {
            let partial_len = fs::metadata(&partial).map(|m| m.len()).unwrap_or(0);
            if partial_len == 0 || package.size_bytes.is_some_and(|expected| partial_len >= expected) {
                cache_lock.remove_unused(&partial);
            }
            Err("download")
        }
        Err(err) => Err(err),
    }
}

#[cfg(test)]
pub(super) fn receive_package(
    reader: &mut dyn Read,
    file: &mut dyn Write,
    total: Option<u64>,
    expected: &str,
    cancelled: &AtomicBool,
    sender: &Sender,
    diagnostics: Option<(&UpdateLog, &str)>,
) -> Result<bool, &'static str> {
    receive_package_stream(
        reader,
        file,
        Sha256::new(),
        0,
        total,
        expected,
        total,
        cancelled,
        sender,
        diagnostics,
    )
}

fn receive_package_stream(
    reader: &mut dyn Read,
    file: &mut dyn Write,
    mut hash: Sha256,
    mut received: u64,
    total: Option<u64>,
    expected: &str,
    expected_size: Option<u64>,
    cancelled: &AtomicBool,
    sender: &Sender,
    diagnostics: Option<(&UpdateLog, &str)>,
) -> Result<bool, &'static str> {
    let (log, task) =
        diagnostics.map_or((None, ""), |(log, task)| (Some(log), task));
    let mut buffer = [0u8; 64 * 1024];
    let mut last_progress = Instant::now();
    let mut last_log = Instant::now();
    loop {
        if cancelled.load(Ordering::Acquire) {
            return Ok(false);
        }
        let amount = reader.read(&mut buffer).map_err(|_| "network")?;
        if cancelled.load(Ordering::Acquire) {
            return Ok(false);
        }
        if amount == 0 {
            break;
        }
        file.write_all(&buffer[..amount]).map_err(|_| "write")?;
        hash.update(&buffer[..amount]);
        received = received.checked_add(amount as u64).ok_or("download")?;
        if expected_size.is_some_and(|expected| received > expected)
            || total.is_some_and(|total| received > total)
        {
            return Err("download");
        }
        if last_progress.elapsed() >= Duration::from_millis(200) {
            sender(WorkerEvent::Progress { received, total });
            last_progress = Instant::now();
        }
        if last_log.elapsed() >= Duration::from_secs(1) {
            if let Some(log) = log {
                log.record(
                    "download_progress",
                    serde_json::json!({
                        "taskId": task,
                        "received": received,
                        "total": total,
                    }),
                );
            }
            last_log = Instant::now();
        }
    }
    if received == 0
        || expected_size.is_some_and(|expected| received != expected)
        || total.is_some_and(|total| received != total)
    {
        return Err("download");
    }
    file.flush().map_err(|_| "write")?;
    let actual = format!("{:x}", hash.finalize());
    if let Some(log) = log {
        log.record(
            "checksum_finished",
            serde_json::json!({
                "taskId": task,
                "phase": "checksum",
                "expectedSha256": expected,
                "actualSha256": actual,
                "outcome": if actual.eq_ignore_ascii_case(expected) { "completed" } else { "failed" },
            }),
        );
    }
    if !actual.eq_ignore_ascii_case(expected) {
        return Err("checksum");
    }
    sender(WorkerEvent::Progress { received, total });
    Ok(!cancelled.load(Ordering::Acquire))
}

pub(super) fn verify_package(
    path: &Path,
    package: &Package,
    cancelled: &AtomicBool,
    log: Option<&UpdateLog>,
    task: &str,
) -> Result<(), &'static str> {
    let expected = package.sha256.as_deref().ok_or("checksum_missing")?;
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("checksum");
    }
    let mut file = fs::File::open(path).map_err(|_| "installer")?;
    if let Some(log) = log {
        log.record("checksum_started",serde_json::json!({"taskId":task,"phase":"checksum","expectedSha256":expected}));
    }
    let (received, actual) = crate::update_trust::file_digest(&mut file, None, Some(cancelled))?;
    let valid = received > 0
        && actual.eq_ignore_ascii_case(expected)
        && !package.size_bytes.is_some_and(|size| size != received);
    if let Some(log) = log {
        log.record("checksum_finished",serde_json::json!({"taskId":task,"phase":"checksum",
        "expectedSha256":expected,"actualSha256":actual,"received":received,"outcome":if valid{"completed"}else{"failed"}}));
    }
    if valid {
        Ok(())
    } else {
        Err("checksum")
    }
}
