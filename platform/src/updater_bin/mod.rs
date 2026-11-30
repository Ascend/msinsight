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

pub mod relay;
pub mod transaction;
pub mod worker;

#[cfg(windows)]
pub mod platform_win;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const EXIT_REGISTRATION: i32 = 109;
pub const EXIT_STAGE_SPACE: i32 = 110;
pub const EXIT_STAGE_SPACE_QUERY: i32 = 111;
pub const EXIT_OK: i32 = 0;
pub const EXIT_INVALID: i32 = 100;
pub const EXIT_BUSY: i32 = 101;
pub const EXIT_REPAIR: i32 = 102;
pub const EXIT_LAYOUT: i32 = 103;
pub const EXIT_CHECKSUM: i32 = 104;
pub const EXIT_LOCATION: i32 = 105;
pub const EXIT_TRUST_FAILED: i32 = 106;
pub const EXIT_SPACE: i32 = 107;
pub const EXIT_READY_TIMEOUT: i32 = 108;
pub const EXIT_ROLLED_BACK: i32 = 210;
pub const EXIT_NEEDS_REPAIR: i32 = 230;
pub const EXIT_CANCELLED: i32 = 1602;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InstallScope {
    User,
    Machine,
}

impl Default for InstallScope {
    fn default() -> Self {
        Self::Machine
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerPlan {
    pub schema_version: u32,
    pub mode: String,
    pub task_id: String,
    pub target_dir: PathBuf,
    #[serde(default)]
    pub payload_dir: Option<PathBuf>,
    #[serde(default)]
    pub commit_file: Option<PathBuf>,
    #[serde(default)]
    pub state_dir: Option<PathBuf>,
    #[serde(default)]
    pub parent_pid: u32,
    #[serde(default)]
    pub backend_pid: u32,
    #[serde(default)]
    pub expected_sha256: Option<String>,
    #[serde(default)]
    pub expected_size: Option<u64>,
    pub target_version: String,
    #[serde(default)]
    pub scope: InstallScope,
    #[serde(default)]
    pub installer_path: Option<PathBuf>,
    #[serde(default)]
    pub result_file: Option<PathBuf>,
    #[serde(default)]
    pub error_code: Option<i32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayPlan {
    pub schema_version: u32,
    pub task_id: String,
    pub installer_path: PathBuf,
    pub application_path: PathBuf,
    pub commit_file: PathBuf,
    pub log_dir: PathBuf,
    pub target_version: String,
    pub parent_pid: u32,
    #[serde(default)]
    pub backend_pid: u32,
    pub expected_sha256: String,
    pub expected_size: u64,
    #[serde(default)]
    pub payload_dir: Option<PathBuf>,
    #[serde(default)]
    pub job_dir: Option<PathBuf>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerResult {
    pub status: String,
    pub code: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default)]
    pub touched: bool,
    #[serde(default)]
    pub rolled_back: bool,
    #[serde(default)]
    pub replaced_files: usize,
    #[serde(default)]
    pub retired_files: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStateRecord {
    pub schema_version: u32,
    pub installation_key: String,
    pub task_id: String,
    pub version: String,
    pub phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<i32>,
    pub updated_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageFileEntry {
    pub size: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PackageIdentity {
    #[serde(default)]
    pub schema_version: Option<u32>,
    #[serde(default)]
    pub product_id: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub os: String,
    #[serde(default)]
    pub arch: String,
    #[serde(default)]
    pub installer_protocol: Option<u32>,
    #[serde(default)]
    pub files: Option<BTreeMap<String, PackageFileEntry>>,
    #[serde(default)]
    pub managed_resources: Option<BTreeMap<String, String>>,
}

impl PackageIdentity {
    /// Returns a unified map of relative POSIX path -> lowercase SHA-256 hex
    /// from either Windows `files` or Linux `managedResources`.
    pub fn managed_hashes(&self) -> BTreeMap<String, String> {
        let mut out = BTreeMap::new();
        if let Some(files) = &self.files {
            for (k, v) in files {
                out.insert(k.clone(), v.sha256.to_ascii_lowercase());
            }
        }
        if let Some(resources) = &self.managed_resources {
            for (k, v) in resources {
                out.insert(k.clone(), v.to_ascii_lowercase());
            }
        }
        out
    }
}

pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn parse_normalized_version(value: &str) -> Option<semver::Version> {
    let normalized = value.trim().trim_start_matches(['v', 'V']).to_ascii_lowercase();
    if let Ok(version) = semver::Version::parse(&normalized) {
        return Some(version);
    }
    let parts: Vec<_> = normalized.split('.').collect();
    match parts.as_slice() {
        [major, minor, label] => {
            let rc = label.strip_prefix("rc")?.parse::<u64>().ok()?;
            semver::Version::parse(&format!("{major}.{minor}.0-rc.{rc}")).ok()
        }
        [major, minor, patch, "0"]
            if major.parse::<u64>().is_ok()
                && minor.parse::<u64>().is_ok()
                && patch.parse::<u64>().is_ok() =>
        {
            semver::Version::parse(&format!("{major}.{minor}.{patch}")).ok()
        }
        [major, minor, patch, rest @ ..]
            if !rest.is_empty()
                && rest[0].bytes().next().is_some_and(|b| b.is_ascii_alphabetic()) =>
        {
            let pre = rest.join(".");
            semver::Version::parse(&format!("{major}.{minor}.{patch}-{pre}")).ok()
        }
        _ => None,
    }
}

pub fn versions_match(a: &str, b: &str) -> bool {
    match (parse_normalized_version(a), parse_normalized_version(b)) {
        (Some(va), Some(vb)) => va.cmp_precedence(&vb).is_eq(),
        _ => a
            .trim()
            .trim_start_matches(['v', 'V'])
            .eq_ignore_ascii_case(b.trim().trim_start_matches(['v', 'V'])),
    }
}

pub fn installation_key(target_dir: &Path) -> String {
    let resolved = fs::canonicalize(target_dir).unwrap_or_else(|_| target_dir.to_path_buf());
    let normalized = normalize_path_key(&resolved);
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn normalize_path_key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    let stripped = raw
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| raw.strip_prefix(r"\\?\").map(str::to_owned))
        .unwrap_or_else(|| raw.into_owned());
    #[cfg(not(windows))]
    let stripped = raw.into_owned();
    let trimmed = stripped.trim_end_matches(|c| c == '\\' || c == '/');
    #[cfg(windows)]
    {
        trimmed.replace('/', "\\").to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_owned()
    }
}

pub fn sha256_file(path: &Path) -> io::Result<(String, u64)> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    let mut total = 0u64;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    let hex = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    Ok((hex, total))
}

/// Validates that a relative managed path is strictly within allowed update roots
/// and contains no traversal (`..`), drive letters, backslashes, or empty segments.
pub fn validate_managed_rel_path(rel: &str) -> Result<PathBuf, &'static str> {
    if rel.is_empty() || rel.contains('\\') || rel.contains(':') || rel.starts_with('/') {
        return Err("installer_layout");
    }
    let allowed = rel == "Uninstall.exe" || rel == "MindStudio-Insight.exe"
        || rel == "MindStudio-Insight"
        || rel == "msinsight-updater.exe"
        || rel == "msinsight-updater"
        || rel.starts_with("resources/")
        || rel.starts_with("config/")
        || rel.starts_with(".mindstudio_insight/agent-workspace/.agents/skills/");
    if !allowed {
        return Err("installer_layout");
    }
    let mut out = PathBuf::new();
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err("installer_layout");
        }
        out.push(seg);
    }
    Ok(out)
}

/// Checks whether a path is a filesystem root (e.g., `C:\` or `/`).
pub fn is_filesystem_root(path: &Path) -> bool {
    let mut non_root = 0usize;
    for comp in path.components() {
        match comp {
            Component::Prefix(_) | Component::RootDir => {}
            _ => non_root += 1,
        }
    }
    non_root == 0
}

/// Verifies that neither `path` nor any existing ancestor inside `root` is a symlink/reparse point.
pub fn assert_no_symlink_or_reparse(path: &Path) -> Result<(), &'static str> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("install_location"),
    };
    if meta.file_type().is_symlink() {
        return Err("install_location");
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Err("install_location");
        }
    }
    Ok(())
}

pub fn assert_protected_tree(root: &Path, target: &Path) -> Result<(), &'static str> {
    assert_no_symlink_or_reparse(root)?;
    let Ok(rel) = target.strip_prefix(root) else {
        return Err("install_location");
    };
    let mut current = root.to_path_buf();
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => {
                current.push(seg);
                assert_no_symlink_or_reparse(&current)?;
            }
            _ => return Err("installer_layout"),
        }
    }
    Ok(())
}

pub fn write_state_atomic(state_dir: &Path, record: &UpdateStateRecord) -> io::Result<()> {
    fs::create_dir_all(state_dir)?;
    let target = state_dir.join("state.json");
    let tmp = state_dir.join(format!("state.{}.tmp", std::process::id()));
    let bytes = serde_json::to_vec_pretty(record)
        .map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;
    {
        let mut f = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&tmp)?;
        f.write_all(&bytes)?;
        f.sync_all()?;
    }
    #[cfg(windows)]
    {
        if let Err(err) = platform_win::atomic_replace_file(&tmp, &target) {
            let _ = fs::remove_file(&tmp);
            return Err(err);
        }
    }
    #[cfg(not(windows))]
    {
        if let Err(err) = fs::rename(&tmp, &target) {
            let _ = fs::remove_file(&tmp);
            return Err(err);
        }
    }
    Ok(())
}

pub fn read_state(state_dir: &Path) -> Option<UpdateStateRecord> {
    let bytes = fs::read(state_dir.join("state.json")).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn format_utc_iso_ms(unix_ms: u64) -> String {
    let total_secs = (unix_ms / 1000) as i64;
    let millis = unix_ms % 1000;
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;
    // Howard Hinnant's civil-from-days algorithm
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if month <= 2 { 1 } else { 0 };
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

pub fn format_logfmt_value(value: &str) -> String {
    if value.is_empty() || value.contains([' ', '"', '\\', '=']) {
        let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
        format!("\"{escaped}\"")
    } else {
        value.to_owned()
    }
}

pub fn append_relay_event(
    log_dir: &Path,
    task_id: &str,
    target_version: &str,
    event: &str,
    outcome: &str,
    reason: &str,
    exit_code: Option<i32>,
) {
    let _ = fs::create_dir_all(log_dir);
    let log_path = log_dir.join("upgrade.log");
    let (level_upper, level) = if matches!(outcome, "failed" | "unknown" | "blocked") {
        ("WARN", "warn")
    } else {
        ("INFO", "info")
    };
    let utc_ms = now_unix_ms();
    let iso = format_utc_iso_ms(utc_ms);
    let mut line = format!(
        "{iso} [{level_upper}] [relay] event={} level={level} timezone=UTC timestampUtcMs={utc_ms} taskId={} targetVersion={} outcome={} reason={}",
        format_logfmt_value(event),
        format_logfmt_value(task_id),
        format_logfmt_value(target_version),
        format_logfmt_value(outcome),
        format_logfmt_value(reason),
    );
    if let Some(code) = exit_code {
        line.push_str(&format!(" exitCode={code}"));
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&log_path) {
        let _ = writeln!(file, "{line}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installation_key_matches_64_hex_sha256_contract() {
        let key = installation_key(&std::env::temp_dir());
        assert_eq!(key.len(), 64);
        assert!(key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
    }

    #[test]
    fn versions_match_normalizes_rc_dot_prerelease_and_four_part_windows_versions() {
        assert!(versions_match("26.0.10.0", "26.0.10"));
        assert!(versions_match("V26.2.3", "26.2.3"));
        assert!(versions_match("7.0.RC1", "7.0.0-rc.1"));
        assert!(versions_match("26.2.3.BETA", "26.2.3-beta"));
        assert!(versions_match("26.2.4.beta", "v26.2.4-beta"));
        assert!(!versions_match("26.0.9", "26.0.10"));
        assert!(!versions_match("26.2.3.alpha", "26.2.3.beta"));
    }

    #[test]
    fn relay_log_uses_unified_iso_utc_and_escaped_logfmt() {
        assert_eq!(format_utc_iso_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(format_utc_iso_ms(1_700_000_000_123), "2023-11-14T22:13:20.123Z");

        let dir = std::env::temp_dir().join(format!(
            "msinsight-relay-log-format-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        append_relay_event(
            &dir,
            "task-1",
            "26.2.4.beta",
            "digest_verification",
            "failed",
            "bad \"hash\" value",
            Some(104),
        );
        let text = fs::read_to_string(dir.join("upgrade.log")).unwrap();
        let line = text.trim();
        let ts = line.split_whitespace().next().unwrap();
        assert!(ts.ends_with('Z'));
        assert!(line.contains("[WARN] [relay]"));
        assert!(line.contains("event=digest_verification level=warn timezone=UTC timestampUtcMs="));
        assert!(line.contains("reason=\"bad \\\"hash\\\" value\""));
        assert!(line.contains("exitCode=104"));
        let _ = fs::remove_dir_all(&dir);
    }
}
