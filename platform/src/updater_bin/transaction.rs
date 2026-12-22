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

//! Same-volume atomic backup, replacement, old-resource retirement, and automatic
//! reverse rollback shared by Windows and Linux.

use super::{
    assert_protected_tree, sha256_file, validate_managed_rel_path, PackageIdentity,
};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransactionOutcome {
    pub replaced_files: usize,
    pub retired_files: usize,
    pub backup_cleanup_failed: bool,
}

#[derive(Debug)]
pub struct TransactionError {
    pub reason: &'static str,
    #[allow(dead_code)]
    pub detail: String,
    pub touched: bool,
    pub rolled_back: bool,
}

#[derive(Debug)]
struct BackupEntry {
    original: PathBuf,
    backup: PathBuf,
}

/// Optional fault-injection hook for deterministic rollback testing.
pub type FaultHook<'a> = &'a dyn Fn(&str) -> Result<(), &'static str>;

// Match NSIS in-place installation: only these bundled trees are replaced wholesale.
const DEFAULT_TREES: [&str; 2] = [
    "resources/profiler/server/insight_web_agent/rag-data",
    "resources/profiler/server/insight_web_agent/skills",
];

// Overwrite shipped files individually, keeping user additions and obsolete seeds.
const PRESERVED_SEED_TREES: [&str; 2] = [
    "config",
    ".mindstudio_insight/agent-workspace/.agents/skills",
];

fn in_default_tree(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    DEFAULT_TREES.iter().any(|root| Path::new(&lower).starts_with(root))
}

fn check_default_tree(target: &Path, path: &Path) -> Result<(), &'static str> {
    assert_protected_tree(target, path)?;
    if path.is_dir() {
        let mut pending = vec![path.to_owned()];
        while let Some(dir) = pending.pop() {
            for item in fs::read_dir(dir).map_err(|_| "install_location")? {
                let child = item.map_err(|_| "install_location")?.path();
                super::assert_no_symlink_or_reparse(&child)?;
                if child.is_dir() {
                    pending.push(child);
                }
            }
        }
    }
    Ok(())
}

pub(super) fn no_fault(_rel: &str) -> Result<(), &'static str> {
    Ok(())
}

fn clear_readonly(path: &Path) {
    if let Ok(meta) = fs::symlink_metadata(path) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
    }
}

fn retry_io<T, F>(mut op: F) -> io::Result<T>
where
    F: FnMut() -> io::Result<T>,
{
    let delays_ms = [100u64, 200, 400, 800, 1500];
    let mut attempt = 0usize;
    loop {
        match op() {
            Ok(val) => return Ok(val),
            Err(err)
                if attempt < delays_ms.len()
                    && matches!(
                        err.kind(),
                        io::ErrorKind::PermissionDenied | io::ErrorKind::AlreadyExists
                    ) =>
            {
                thread::sleep(Duration::from_millis(delays_ms[attempt]));
                attempt += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

#[cfg(windows)]
fn install_file(src: &Path, dst: &Path) -> io::Result<()> {
    let parent = dst.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(parent)?;
    let mut nonce = [0; 8];
    getrandom::fill(&mut nonce).map_err(|_| io::Error::other("could not name staged file"))?;
    let staged = parent.join(format!(".msinsight-update-{:016x}.tmp", u64::from_ne_bytes(nonce)));

    // A fresh file inherits the installation directory's DACL, not the elevated temp directory's.
    let mut input = retry_io(|| fs::File::open(src))?;
    let mut output = retry_io(|| fs::File::create_new(&staged))?;
    let copied = io::copy(&mut input, &mut output);
    drop(output);
    let result = copied.and_then(|_| retry_io(|| fs::rename(&staged, dst)));
    if result.is_err() {
        let _ = fs::remove_file(&staged);
    }
    result
}

#[cfg(not(windows))]
fn install_file(src: &Path, dst: &Path) -> io::Result<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    match retry_io(|| fs::rename(src, dst)) {
        Ok(()) => Ok(()),
        Err(_) => {
            retry_io(|| fs::copy(src, dst).map(|_| ()))?;
            let _ = fs::remove_file(src);
            Ok(())
        }
    }
}

/// Collects all files under `payload_dir` matching managed roots, ordering main executables last.
pub fn collect_payload_files(payload_dir: &Path) -> Result<Vec<(String, PathBuf)>, &'static str> {
    let mut regular = Vec::new();
    let mut main_bins = Vec::new();

    fn walk(
        root: &Path,
        dir: &Path,
        regular: &mut Vec<(String, PathBuf)>,
        main_bins: &mut Vec<(String, PathBuf)>,
    ) -> Result<(), &'static str> {
        let entries = fs::read_dir(dir).map_err(|_| "installer_layout")?;
        let mut sorted: Vec<PathBuf> = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|_| "installer_layout")?;
            sorted.push(entry.path());
        }
        sorted.sort();
        for path in sorted {
            let meta = fs::symlink_metadata(&path).map_err(|_| "installer_layout")?;
            if meta.file_type().is_symlink() {
                return Err("installer_layout");
            }
            if meta.is_dir() {
                walk(root, &path, regular, main_bins)?;
            } else if meta.is_file() {
                let rel = path
                    .strip_prefix(root)
                    .map_err(|_| "installer_layout")?
                    .to_string_lossy()
                    .replace('\\', "/");
                validate_managed_rel_path(&rel)?;
                if rel == "MindStudio-Insight.exe" || rel == "MindStudio-Insight" {
                    main_bins.push((rel, path));
                } else {
                    regular.push((rel, path));
                }
            }
        }
        Ok(())
    }

    walk(payload_dir, payload_dir, &mut regular, &mut main_bins)?;
    regular.extend(main_bins);
    Ok(regular)
}

/// Reads `resources/update-package.json` from `dir` if present and valid.
pub fn load_package_identity(dir: &Path) -> Option<PackageIdentity> {
    let bytes = fs::read(dir.join("resources").join("update-package.json")).ok()?;
    serde_json::from_slice::<PackageIdentity>(&bytes).ok()
}

/// Retire only obsolete managed files that still match the previous manifest.
/// Never retire the manifest itself or files in preserved seed directories.
pub fn compute_retired_files(
    target_dir: &Path,
    previous_hashes: &BTreeMap<String, String>,
    incoming_set: &BTreeSet<String>,
) -> Vec<(String, PathBuf)> {
    #[cfg(windows)]
    let incoming_lower: BTreeSet<String> = incoming_set
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();
    let mut retired = Vec::new();
    for (rel, expected_hash) in previous_hashes {
        #[cfg(windows)]
        let still_present = incoming_lower.contains(&rel.to_ascii_lowercase());
        #[cfg(not(windows))]
        let still_present = incoming_set.contains(rel);
        if still_present || rel.eq_ignore_ascii_case("resources/update-package.json") {
            continue;
        }
        let Ok(rel_path) = validate_managed_rel_path(rel) else {
            continue;
        };
        if PRESERVED_SEED_TREES.iter().any(|root| rel_path.starts_with(root)) {
            continue;
        }
        let full = target_dir.join(&rel_path);
        if !full.is_file() {
            continue;
        }
        if assert_protected_tree(target_dir, &full).is_err() {
            continue;
        }
        if let Ok((actual_hash, _)) = sha256_file(&full) {
            if actual_hash.eq_ignore_ascii_case(expected_hash) {
                retired.push((rel.clone(), full));
            }
        }
    }
    retired
}

pub(super) fn preflight_target(target_dir: &Path, payload_files: &[(String, PathBuf)]) -> Result<(), TransactionError> {
    // Check target paths for symlink/reparse or dir/file type conflicts before touching anything
    for root in DEFAULT_TREES {
        let path = target_dir.join(root);
        check_default_tree(target_dir, &path).map_err(|reason| TransactionError {
            reason, detail: format!("unsafe product directory: {root}"), touched: false, rolled_back: false,
        })?;
    }
    for (rel, _) in payload_files {
        let rel_path = validate_managed_rel_path(rel).map_err(|reason| TransactionError {
            reason,
            detail: format!("invalid rel path {rel}"),
            touched: false,
            rolled_back: false,
        })?;
        if in_default_tree(rel) {
            continue; // The checked old tree is moved aside as a unit.
        }
        let dest = target_dir.join(&rel_path);
        assert_protected_tree(target_dir, &dest).map_err(|reason| TransactionError {
            reason,
            detail: format!("protected tree violation for {rel}"),
            touched: false,
            rolled_back: false,
        })?;
        if dest.is_dir() {
            return Err(TransactionError {
                reason: "installer_layout",
                detail: format!("destination is a directory: {rel}"),
                touched: false,
                rolled_back: false,
            });
        }
    }

    Ok(())
}

/// Executes the same-volume atomic backup + replace + retirement transaction.
#[cfg(test)]
pub fn execute_transaction(
    target_dir: &Path,
    payload_dir: &Path,
    backup_dir: &Path,
    incoming_identity: Option<&PackageIdentity>,
    verify_payload_hashes: bool,
) -> Result<TransactionOutcome, TransactionError> {
    execute_transaction_with_fault(
        target_dir,
        payload_dir,
        backup_dir,
        incoming_identity,
        verify_payload_hashes,
        &no_fault,
    )
}

#[cfg(test)]
pub fn execute_transaction_with_fault(
    target_dir: &Path,
    payload_dir: &Path,
    backup_dir: &Path,
    incoming_identity: Option<&PackageIdentity>,
    verify_payload_hashes: bool,
    fault_hook: FaultHook<'_>,
) -> Result<TransactionOutcome, TransactionError> {
    execute_with_commit(target_dir, payload_dir, backup_dir, incoming_identity, verify_payload_hashes,
                        fault_hook, || Ok(()))
}

pub fn execute_with_commit(
    target_dir: &Path,
    payload_dir: &Path,
    backup_dir: &Path,
    incoming_identity: Option<&PackageIdentity>,
    verify_payload_hashes: bool,
    fault_hook: FaultHook<'_>,
    commit: impl FnOnce() -> Result<(), bool>,
) -> Result<TransactionOutcome, TransactionError> {
    if backup_dir.parent() != Some(target_dir.join(".msinsight-update").as_path())
        || !backup_dir.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("backup-"))
        || assert_protected_tree(target_dir, backup_dir).is_err() || backup_dir.exists() {
        return Err(TransactionError { reason: "install_location", detail: "invalid or occupied transaction backup".into(), touched: false, rolled_back: false });
    }
    // 1. Pre-flight (touched = false): enumerate and validate payload + manifest
    let payload_files = collect_payload_files(payload_dir).map_err(|reason| TransactionError {
        reason,
        detail: "invalid payload layout".into(),
        touched: false,
        rolled_back: false,
    })?;

    if let Some(identity) = incoming_identity {
        if verify_payload_hashes {
            let expected_hashes = identity.managed_hashes();
            for (rel, src_path) in &payload_files {
                if rel == "resources/update-package.json" {
                    continue;
                }
                if let Some(expected) = expected_hashes.get(rel) {
                    let (actual, _) = sha256_file(src_path).map_err(|e| TransactionError {
                        reason: "checksum",
                        detail: format!("failed hashing {rel}: {e}"),
                        touched: false,
                        rolled_back: false,
                    })?;
                    if !actual.eq_ignore_ascii_case(expected) {
                        return Err(TransactionError {
                            reason: "checksum",
                            detail: format!("hash mismatch for {rel}"),
                            touched: false,
                            rolled_back: false,
                        });
                    }
                }
            }
        } else if let Some(files_map) = &identity.files {
            // Fast size-only verification when the enclosing installer archive has already
            // passed full-package SHA-256 verification and NSIS CRC check.
            for (rel, src_path) in &payload_files {
                if rel == "resources/update-package.json" {
                    continue;
                }
                if let Some(entry) = files_map.get(rel) {
                    let actual_size = fs::metadata(src_path)
                        .map(|m| m.len())
                        .map_err(|e| TransactionError {
                            reason: "checksum",
                            detail: format!("failed stating {rel}: {e}"),
                            touched: false,
                            rolled_back: false,
                        })?;
                    if actual_size != entry.size {
                        return Err(TransactionError {
                            reason: "checksum",
                            detail: format!("size mismatch for {rel}"),
                            touched: false,
                            rolled_back: false,
                        });
                    }
                }
            }
        }
    }

    preflight_target(target_dir, &payload_files)?;

    // Compute previous manifest retirement candidates before overwriting update-package.json
    let mut previous_hashes = load_package_identity(target_dir)
        .map(|id| id.managed_hashes())
        .unwrap_or_default();
    previous_hashes.retain(|rel, _| !in_default_tree(rel));
    let incoming_set: BTreeSet<String> = payload_files.iter().map(|(r, _)| r.clone()).collect();
    let retired_candidates = compute_retired_files(target_dir, &previous_hashes, &incoming_set);

    // 2. Prepare same-volume backup directory
    fs::create_dir_all(backup_dir).map_err(|e| TransactionError {
        reason: "write",
        detail: format!("failed creating backup dir: {e}"),
        touched: false,
        rolled_back: false,
    })?;

    let mut backed_up: Vec<BackupEntry> = Vec::new();
    let mut created_new: Vec<PathBuf> = Vec::new();
    let mut touched = false;

    let rollback = |backed_up: &[BackupEntry], created_new: &[PathBuf], backup_dir: &Path| -> bool {
        let mut all_ok = true;
        // Remove newly created files in reverse order
        for path in created_new.iter().rev() {
            if path.exists() {
                clear_readonly(path);
                if retry_io(|| fs::remove_file(path)).is_err() {
                    all_ok = false;
                }
            }
        }
        // Restore backed-up files in reverse order via same-volume rename
        for entry in backed_up.iter().rev() {
            if entry.original.exists() {
                if entry.original.is_dir() {
                    // Move aside newly created directories without traversing them.
                    let aside = entry.backup.with_extension("discard");
                    if retry_io(|| fs::rename(&entry.original, &aside)).is_err() {
                        all_ok = false;
                        continue;
                    }
                } else {
                    clear_readonly(&entry.original);
                    let _ = retry_io(|| fs::remove_file(&entry.original));
                }
            }
            if let Some(parent) = entry.original.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if !entry.backup.exists()
                || retry_io(|| fs::rename(&entry.backup, &entry.original)).is_err()
            {
                all_ok = false;
            }
        }
        if all_ok {
            let _ = fs::remove_dir_all(backup_dir);
        }
        all_ok
    };

    // 3. Atomic same-volume backup + replace
    let mut replaced_count = 0usize;
    for (index, root) in DEFAULT_TREES.iter().enumerate() {
        let original = target_dir.join(root);
        let backup = backup_dir.join(format!("defaults-{index}"));
        match retry_io(|| fs::rename(&original, &backup)) {
            Ok(()) => {
                touched = true;
                backed_up.push(BackupEntry { original, backup });
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => {
                let ok = rollback(&backed_up, &created_new, backup_dir);
                return Err(TransactionError { reason: "write", detail: format!("backing up {root}: {e}"),
                    touched, rolled_back: ok });
            }
        }
    }
    for (rel, src_path) in &payload_files {
        let rel_path = validate_managed_rel_path(rel).unwrap();
        let dest = target_dir.join(&rel_path);
        let backup_dest = backup_dir.join(&rel_path);

        if let Err(reason) = fault_hook(rel) {
            let ok = rollback(&backed_up, &created_new, backup_dir);
            return Err(TransactionError {
                reason,
                detail: format!("injected failure at {rel}"),
                touched,
                rolled_back: ok,
            });
        }

        if dest.exists() {
            if let Some(parent) = backup_dest.parent() {
                if let Err(e) = fs::create_dir_all(parent) {
                    let ok = rollback(&backed_up, &created_new, backup_dir);
                    return Err(TransactionError {
                        reason: "write",
                        detail: format!("failed creating backup parent for {rel}: {e}"),
                        touched,
                        rolled_back: ok,
                    });
                }
            }
            if let Err(e) = retry_io(|| fs::rename(&dest, &backup_dest)) {
                let ok = rollback(&backed_up, &created_new, backup_dir);
                return Err(TransactionError {
                    reason: "write",
                    detail: format!("failed backing up {rel}: {e}"),
                    touched,
                    rolled_back: ok,
                });
            }
            touched = true;
            backed_up.push(BackupEntry {
                original: dest.clone(),
                backup: backup_dest,
            });
        } else {
            touched = true;
            created_new.push(dest.clone());
        }

        if let Err(e) = install_file(src_path, &dest) {
            let ok = rollback(&backed_up, &created_new, backup_dir);
            return Err(TransactionError {
                reason: "write",
                detail: format!("failed installing {rel}: {e}"),
                touched,
                rolled_back: ok,
            });
        }
        replaced_count += 1;
    }

    // 4. Retire unmodified obsolete managed resources (moved to backup_dir so rollback restores them too)
    let mut retired_count = 0usize;
    for (rel, old_path) in &retired_candidates {
        if let Err(reason) = fault_hook(&format!("retire:{rel}")) {
            let ok = rollback(&backed_up, &created_new, backup_dir);
            return Err(TransactionError {
                reason,
                detail: format!("injected retire failure at {rel}"),
                touched,
                rolled_back: ok,
            });
        }
        let rel_path = validate_managed_rel_path(rel).unwrap();
        let backup_dest = backup_dir.join("retired").join(&rel_path);
        if let Some(parent) = backup_dest.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Err(e) = retry_io(|| fs::rename(old_path, &backup_dest)) {
            let ok = rollback(&backed_up, &created_new, backup_dir);
            return Err(TransactionError {
                reason: "write",
                detail: format!("failed retiring {rel}: {e}"),
                touched,
                rolled_back: ok,
            });
        }
        backed_up.push(BackupEntry {
            original: old_path.clone(),
            backup: backup_dest,
        });
        retired_count += 1;
    }

    if let Err(registration_preserved) = commit() {
        let files_preserved = rollback(&backed_up, &created_new, backup_dir);
        return Err(TransactionError { reason: "installation_registration", detail: "finalization failed".into(),
            touched, rolled_back: files_preserved && registration_preserved });
    }
    // Only this transaction's sibling backup tree may be removed. Do not interpret paths as shell syntax.
    let backup_cleanup_failed = fs::remove_dir_all(backup_dir).is_err();
    Ok(TransactionOutcome { replaced_files: replaced_count, retired_files: retired_count, backup_cleanup_failed })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::updater_bin::PackageFileEntry;

    fn temp_workspace(tag: &str) -> PathBuf {
        let mut nonce = [0u8; 8];
        getrandom::fill(&mut nonce).unwrap();
        let suffix: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
        let dir = std::env::temp_dir().join(format!("msinsight-tx-{tag}-{suffix}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_file(path: &Path, content: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn make_identity(root: &Path, rels: &[&str], version: &str) -> PackageIdentity {
        let mut files = BTreeMap::new();
        for rel in rels {
            let p = root.join(rel);
            let (sha, size) = sha256_file(&p).unwrap();
            files.insert((*rel).to_owned(), PackageFileEntry { size, sha256: sha });
        }
        PackageIdentity {
            schema_version: Some(1),
            product_id: "msinsight".into(),
            version: version.into(),
            os: std::env::consts::OS.into(),
            arch: std::env::consts::ARCH.into(),
            installer_protocol: Some(2),
            files: Some(files),
            managed_resources: None,
        }
    }

    const WORKSPACE_SKILLS: &str = ".mindstudio_insight/agent-workspace/.agents/skills";

    #[test]
    fn install_replaces_product_defaults_without_cleaning_user_data() {
        let dirs = [
            ("config", true),
            (WORKSPACE_SKILLS, true),
            ("resources/profiler/server/insight_web_agent/rag-data", false),
            ("resources/profiler/server/insight_web_agent/skills", false),
        ];
        for failure in [None, Some("write"), Some("installation_registration")] {
            let root = temp_workspace("defaults");
            let target = root.join("target");
            let payload = root.join("payload");
            let backup = target.join(".msinsight-update/backup-test");
            for (dir, _) in dirs {
                write_file(&target.join(dir).join("old/custom.txt"), b"custom");
                write_file(&target.join(dir).join("bundled/setting.txt"), b"edited");
                write_file(&payload.join(dir).join("bundled/setting.txt"), b"default");
                write_file(&payload.join(dir).join("bundled/new.txt"), b"new");
            }
            write_file(&target.join(".mindstudio_insight/agent-workspace/notes"), b"keep");
            write_file(&payload.join("MindStudio-Insight.exe"), b"new");
            let fault = |rel: &str| {
                if failure == Some("write") && rel == "MindStudio-Insight.exe" {
                    return Err("write");
                }
                Ok(())
            };
            let commit = || match failure {
                Some("installation_registration") => Err(true),
                _ => Ok(()),
            };
            let result = execute_with_commit(&target, &payload, &backup, None, false, &fault, commit);
            if let Some(reason) = failure {
                let err = result.unwrap_err();
                assert_eq!(err.reason, reason);
                assert!(err.touched && err.rolled_back);
            } else {
                result.unwrap();
            }
            for (dir, preserve_extras) in dirs {
                let path = target.join(dir);
                if preserve_extras || failure.is_some() {
                    assert_eq!(fs::read(path.join("old/custom.txt")).unwrap(), b"custom");
                } else {
                    assert!(!path.join("old").exists(), "{dir}");
                }
                let expected: &[u8] = if failure.is_some() { b"edited" } else { b"default" };
                assert_eq!(fs::read(path.join("bundled/setting.txt")).unwrap(), expected, "{dir}");
                assert_eq!(path.join("bundled/new.txt").exists(), failure.is_none(), "{dir}");
            }
            assert_eq!(fs::read(target.join(".mindstudio_insight/agent-workspace/notes")).unwrap(), b"keep");
            assert!(!backup.exists());
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn obsolete_config_and_workspace_skills_survive_even_when_unmodified() {
        let root = temp_workspace("obsolete-seeds");
        let target = root.join("target");
        let payload = root.join("payload");
        let backup = target.join(".msinsight-update/backup-test");
        let unchanged = ["config/old.json", ".mindstudio_insight/agent-workspace/.agents/skills/old/SKILL.md"];
        let edited = ["config/edited.json", ".mindstudio_insight/agent-workspace/.agents/skills/edited/SKILL.md"];
        let obsolete = [unchanged, edited].concat();
        for rel in &obsolete {
            write_file(&target.join(rel), b"original");
        }
        let old_id = make_identity(&target, &obsolete, "26.1.0");
        write_file(&target.join("resources/update-package.json"), &serde_json::to_vec(&old_id).unwrap());
        for rel in edited {
            write_file(&target.join(rel), b"edited");
        }
        write_file(&payload.join("MindStudio-Insight.exe"), b"new");
        let result = execute_transaction(&target, &payload, &backup, None, false).unwrap();
        assert_eq!(result.retired_files, 0);
        for rel in unchanged {
            assert_eq!(fs::read(target.join(rel)).unwrap(), b"original");
        }
        for rel in edited {
            assert_eq!(fs::read(target.join(rel)).unwrap(), b"edited");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn seed_links_block_only_writes_through_them() {
        let root = temp_workspace("seed-links");
        let target = root.join("target");
        let payload = root.join("payload");
        let backup = target.join(".msinsight-update/backup-test");
        let external = root.join("external");
        write_file(&external.join("file"), b"keep");
        for dir in ["config", WORKSPACE_SKILLS] {
            let link = target.join(dir).join("custom/link");
            fs::create_dir_all(link.parent().unwrap()).unwrap();
            #[cfg(windows)]
            {
                let output = std::process::Command::new("powershell.exe")
                    .args(["-NoProfile", "-NonInteractive", "-Command",
                        "New-Item -ItemType Junction -Path $env:LINK_PATH -Value $env:LINK_TARGET -ErrorAction Stop"])
                    .env("LINK_PATH", &link)
                    .env("LINK_TARGET", &external)
                    .output().unwrap();
                assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            }
            #[cfg(unix)]
            std::os::unix::fs::symlink(&external, &link).unwrap();

            let blocked = payload.join(dir).join("custom/link/file");
            write_file(&blocked, b"unsafe");
            let err = execute_transaction(&target, &payload, &backup, None, false).unwrap_err();
            assert_eq!(err.reason, "install_location");
            assert!(!err.touched);
            fs::remove_file(blocked).unwrap();
            write_file(&payload.join(dir).join("bundled/file"), b"new");
        }
        execute_transaction(&target, &payload, &backup, None, false).unwrap();
        for dir in ["config", WORKSPACE_SKILLS] {
            assert_eq!(fs::read(target.join(dir).join("custom/link/file")).unwrap(), b"keep");
            assert_eq!(fs::read(target.join(dir).join("bundled/file")).unwrap(), b"new");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn preflight_reports_target_conflicts_without_touching_installation() {
        let root = temp_workspace("readiness");
        let target = root.join("target");
        let payload = root.join("payload");
        write_file(&payload.join("resources/new-file"), b"new");
        write_file(&target.join("resources/new-file/user-data"), b"keep");
        let err = preflight_target(&target, &collect_payload_files(&payload).unwrap()).unwrap_err();
        assert!(!err.touched);
        assert_eq!(fs::read(target.join("resources/new-file/user-data")).unwrap(), b"keep");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn registration_failure_restores_files_including_previous_uninstaller() {
        let root = temp_workspace("finalize-rollback");
        let target = root.join("target");
        let payload = root.join("payload");
        let backup = target.join(".msinsight-update/backup-test");
        for name in ["Uninstall.exe", "MindStudio-Insight.exe"] {
            write_file(&target.join(name), b"old");
            write_file(&payload.join(name), b"new");
        }
        let error = execute_with_commit(&target, &payload, &backup, None, false, &no_fault, || Err(true)).unwrap_err();
        assert!(error.touched && error.rolled_back);
        for name in ["Uninstall.exe", "MindStudio-Insight.exe"] { assert_eq!(fs::read(target.join(name)).unwrap(), b"old"); }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn fault_mid_replace_triggers_byte_exact_rollback() {
        let root = temp_workspace("rollback");
        let target = root.join("target");
        let payload = root.join("payload");
        let backup = target.join(".msinsight-update").join("backup-t1");

        // Old installation
        write_file(&target.join("MindStudio-Insight.exe"), b"old-exe-v1");
        write_file(&target.join("resources/a.js"), b"old-a-v1");
        write_file(&target.join("resources/b.js"), b"old-b-v1");
        write_file(&target.join("resources/obsolete.js"), b"old-obsolete-v1");
        write_file(&target.join(".mindstudio_insight/user.db"), b"precious-user-data");
        let old_id = make_identity(
            &target,
            &["MindStudio-Insight.exe", "resources/a.js", "resources/b.js", "resources/obsolete.js"],
            "26.1.0",
        );
        write_file(
            &target.join("resources/update-package.json"),
            &serde_json::to_vec(&old_id).unwrap(),
        );

        // Incoming payload (adds c.js, updates a.js/b.js/exe, drops obsolete.js)
        write_file(&payload.join("MindStudio-Insight.exe"), b"new-exe-v2");
        write_file(&payload.join("resources/a.js"), b"new-a-v2");
        write_file(&payload.join("resources/b.js"), b"new-b-v2");
        write_file(&payload.join("resources/c.js"), b"new-c-v2");
        let new_id = make_identity(
            &payload,
            &["MindStudio-Insight.exe", "resources/a.js", "resources/b.js", "resources/c.js"],
            "26.2.0",
        );
        write_file(
            &payload.join("resources/update-package.json"),
            &serde_json::to_vec(&new_id).unwrap(),
        );

        // Inject fault right before replacing main executable (after a.js, b.js, c.js were applied)
        let err = execute_transaction_with_fault(
            &target,
            &payload,
            &backup,
            Some(&new_id),
            true,
            &|rel| {
                if rel == "MindStudio-Insight.exe" {
                    Err("write")
                } else {
                    Ok(())
                }
            },
        )
        .unwrap_err();

        assert!(err.touched);
        assert!(err.rolled_back);
        assert_eq!(err.reason, "write");
        // Byte-exact rollback of every existing file, removal of new file c.js, user data untouched
        assert_eq!(fs::read(target.join("MindStudio-Insight.exe")).unwrap(), b"old-exe-v1");
        assert_eq!(fs::read(target.join("resources/a.js")).unwrap(), b"old-a-v1");
        assert_eq!(fs::read(target.join("resources/b.js")).unwrap(), b"old-b-v1");
        assert_eq!(fs::read(target.join("resources/obsolete.js")).unwrap(), b"old-obsolete-v1");
        assert!(!target.join("resources/c.js").exists());
        assert_eq!(fs::read(target.join(".mindstudio_insight/user.db")).unwrap(), b"precious-user-data");
        assert!(!backup.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn retires_unmodified_obsolete_resources_while_preserving_user_modified_and_custom_files() {
        let root = temp_workspace("retire");
        let target = root.join("target");
        let payload = root.join("payload");
        let backup = target.join(".msinsight-update").join("backup-t2");

        write_file(&target.join("MindStudio-Insight.exe"), b"old-exe-v1");
        write_file(&target.join("resources/keep.js"), b"old-keep");
        write_file(&target.join("resources/old_unused.js"), b"unmodified-obsolete");
        write_file(&target.join("resources/user_edited.js"), b"original-before-edit");
        write_file(&target.join("resources/user_custom.txt"), b"custom-note");
        write_file(&target.join(".mindstudio_insight/settings.json"), b"{\"theme\":\"dark\"}");

        let old_id = make_identity(
            &target,
            &[
                "MindStudio-Insight.exe",
                "resources/keep.js",
                "resources/old_unused.js",
                "resources/user_edited.js",
            ],
            "26.1.0",
        );
        write_file(
            &target.join("resources/update-package.json"),
            &serde_json::to_vec(&old_id).unwrap(),
        );
        // Simulate user modifying user_edited.js after installation
        write_file(&target.join("resources/user_edited.js"), b"user-customized-content");

        // Incoming v2 payload only has keep.js and exe
        write_file(&payload.join("MindStudio-Insight.exe"), b"new-exe-v2");
        write_file(&payload.join("resources/keep.js"), b"new-keep");
        let new_id = make_identity(
            &payload,
            &["MindStudio-Insight.exe", "resources/keep.js"],
            "26.2.0",
        );
        write_file(
            &payload.join("resources/update-package.json"),
            &serde_json::to_vec(&new_id).unwrap(),
        );

        let outcome = execute_transaction(&target, &payload, &backup, Some(&new_id), true).unwrap();
        assert_eq!(outcome.replaced_files, 3); // keep.js, update-package.json, exe
        assert_eq!(outcome.retired_files, 1); // only old_unused.js
        assert_eq!(fs::read(target.join("MindStudio-Insight.exe")).unwrap(), b"new-exe-v2");
        assert_eq!(fs::read(target.join("resources/keep.js")).unwrap(), b"new-keep");
        assert!(!target.join("resources/old_unused.js").exists());
        // User-modified file, user-custom file, and .mindstudio_insight MUST be preserved
        assert_eq!(fs::read(target.join("resources/user_edited.js")).unwrap(), b"user-customized-content");
        assert_eq!(fs::read(target.join("resources/user_custom.txt")).unwrap(), b"custom-note");
        assert_eq!(fs::read(target.join(".mindstudio_insight/settings.json")).unwrap(), b"{\"theme\":\"dark\"}");
        assert!(!backup.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn windows_case_only_rename_does_not_retire_newly_shipped_file() {
        let root = std::env::temp_dir().join(format!(
            "msinsight-txn-case-rename-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let target = root.join("target");
        let payload = root.join("payload");
        let backup = target.join(".msinsight-update/backup-case");

        write_file(&target.join("resources/A.js"), b"same-content");
        let old_id = make_identity(&target, &["resources/A.js"], "26.1.0");
        write_file(
            &target.join("resources/update-package.json"),
            &serde_json::to_vec(&old_id).unwrap(),
        );

        write_file(&payload.join("resources/a.js"), b"same-content");
        let new_id = make_identity(&payload, &["resources/a.js"], "26.2.0");
        write_file(
            &payload.join("resources/update-package.json"),
            &serde_json::to_vec(&new_id).unwrap(),
        );

        let outcome =
            execute_transaction(&target, &payload, &backup, Some(&new_id), true).unwrap();
        assert_eq!(outcome.retired_files, 0);
        assert!(target.join("resources/a.js").is_file());
        assert_eq!(fs::read(target.join("resources/a.js")).unwrap(), b"same-content");

        let _ = fs::remove_dir_all(&root);
    }
}
