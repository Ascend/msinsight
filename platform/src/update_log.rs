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
use serde_json::Value;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tracing_subscriber::fmt::{
    format::Writer,
    time::{FormatTime, SystemTime as LogTime},
};

const MAX_BYTES: u64 = 1024 * 1024;
const MAX_FILES: usize = 4;
const RETENTION: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const FIELDS: &[&str] = &[
    "requestId",
    "taskId",
    "currentVersion",
    "targetVersion",
    "os",
    "arch",
    "reason",
    "outcome",
    "received",
    "total",
    "elapsedMs",
    "httpStatus",
    "sizeBytes",
    "expectedSha256",
    "actualSha256",
    "phase",
    "exitCode",
    "packageName",
    "skippedComponents",
    "releaseCount",
    "attempt",
    "attempts",
    "nextAttempt",
    "delayMs",
    "requiredBytes",
    "availableBytes",
    "sourceKind",
    "assetCount",
    "matchedAssets",
    "releaseId",
    "proxy",
    "offset",
    "contentRange",
];

#[derive(Clone)]
pub struct UpdateLog {
    directory: PathBuf,
    lock: Arc<Mutex<()>>,
    failed: Arc<AtomicBool>,
}

impl UpdateLog {
    pub fn new(root: &Path) -> Self {
        Self {
            directory: if root.as_os_str().is_empty() {
                PathBuf::new()
            } else {
                root.join("upgrade-logs")
            },
            lock: Arc::new(Mutex::new(())),
            failed: Arc::new(AtomicBool::new(false)),
        }
    }
    pub fn directory(&self) -> &Path {
        &self.directory
    }
    pub fn available(&self) -> bool {
        !self.directory.as_os_str().is_empty()
            && !self.failed.load(Ordering::Relaxed)
    }
    pub fn mark_unavailable(&self) {
        self.failed.store(true, Ordering::Relaxed);
    }

    pub fn record(&self, event: &str, fields: Value) {
        let Ok(_guard) = self.lock.lock() else {
            return;
        };
        if self.write(event, fields).is_err() {
            if !self.failed.swap(true, Ordering::Relaxed) {
                eprintln!("Upgrade diagnostic log is unavailable");
            }
        }
    }

    fn write(&self, event: &str, fields: Value) -> std::io::Result<()> {
        if self.directory.as_os_str().is_empty() {
            return Ok(());
        }
        if fs::symlink_metadata(&self.directory)
            .is_ok_and(|entry| entry.file_type().is_symlink())
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "Unsafe log directory",
            ));
        }
        fs::create_dir_all(&self.directory)?;
        let path = self.directory.join("upgrade.log");
        if fs::symlink_metadata(&path)
            .is_ok_and(|entry| entry.file_type().is_symlink())
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "Unsafe log file",
            ));
        }
        self.prune();
        if fs::metadata(&path).is_ok_and(|entry| entry.len() >= MAX_BYTES) {
            for index in (1..MAX_FILES).rev() {
                let target =
                    self.directory.join(format!("upgrade.{index}.log"));
                let source = if index == 1 {
                    path.clone()
                } else {
                    self.directory.join(format!("upgrade.{}.log", index - 1))
                };
                if target.exists() {
                    fs::remove_file(&target)?;
                }
                if source.exists() {
                    fs::rename(source, target)?;
                }
            }
        }
        let mut timestamp = String::new();
        let _ = LogTime.format_time(&mut Writer::new(&mut timestamp));
        let utc_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let is_warn = fields
            .as_object()
            .and_then(|values| values.get("outcome"))
            .and_then(|v| v.as_str())
            .is_some_and(|outcome| matches!(outcome, "failed" | "blocked" | "unknown"));
        let (level_upper, level) = if is_warn { ("WARN", "warn") } else { ("INFO", "info") };
        let mut line = format!(
            "{timestamp} [{level_upper}] [updater] event={event} level={level} timezone=UTC timestampUtcMs={utc_ms}"
        );
        if let Some(values) = fields.as_object() {
            use std::fmt::Write as _;
            for &key in FIELDS {
                let Some(value) = values.get(key) else {
                    continue;
                };
                if let Some(text) = value.as_str() {
                    let invalid = if key == "contentRange" {
                        text.len() > 64
                            || !text.chars().all(|c| {
                                c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '/' | '*')
                            })
                    } else {
                        text.len() > 160
                            || text.chars().any(|c| {
                                c.is_control()
                                    || matches!(c, '/' | '\\' | '?' | '@')
                            })
                    };
                    if invalid {
                        continue;
                    }
                    if text.contains([' ', '"', '\\', '=']) {
                        let escaped = text.replace('\\', "\\\\").replace('"', "\\\"");
                        let _ = write!(line, " {key}=\"{escaped}\"");
                    } else {
                        let _ = write!(line, " {key}={text}");
                    }
                } else if key == "proxy" && value.is_object() {
                    if let Some(proxy_obj) = value.as_object() {
                        if let Some(cfg) = proxy_obj.get("configured").and_then(|v| v.as_bool()) {
                            let _ = write!(line, " proxy.configured={cfg}");
                        }
                        for field in ["source", "scheme"] {
                            if let Some(s) = proxy_obj.get(field).and_then(|v| v.as_str()) {
                                if s.len() <= 32
                                    && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                                {
                                    let _ = write!(line, " proxy.{field}={s}");
                                }
                            }
                        }
                    }
                } else if value.is_number() {
                    let _ = write!(line, " {key}={value}");
                } else if let Some(b) = value.as_bool() {
                    let _ = write!(line, " {key}={b}");
                }
            }
        }
        line.push('\n');
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)?
            .write_all(line.as_bytes())
    }

    fn prune(&self) {
        let mut names = Vec::new();
        for index in 0..MAX_FILES {
            names.push(if index == 0 {
                "upgrade.log".to_owned()
            } else {
                format!("upgrade.{index}.log")
            });
            for stem in ["update", "relay"] {
                names.push(if index == 0 {
                    format!("{stem}.jsonl")
                } else {
                    format!("{stem}.{index}.jsonl")
                });
            }
        }
        for name in names {
            let path = self.directory.join(name);
            if let Ok(info) = fs::symlink_metadata(&path) {
                if info.is_file()
                    && info
                        .modified()
                        .ok()
                        .and_then(|time| time.elapsed().ok())
                        .is_some_and(|age| age > RETENTION)
                {
                    let _ = fs::remove_file(path);
                }
            }
        }
    }
}
