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

use super::transaction::{execute_with_commit, load_package_identity, no_fault};
use super::{
    assert_no_symlink_or_reparse, installation_key, is_filesystem_root, now_unix_ms, read_state,
    versions_match, write_state_atomic, InstallScope, UpdateStateRecord, WorkerPlan, WorkerResult,
    EXIT_BUSY, EXIT_CANCELLED, EXIT_CHECKSUM, EXIT_INVALID, EXIT_LAYOUT, EXIT_LOCATION,
    EXIT_NEEDS_REPAIR, EXIT_OK, EXIT_READY_TIMEOUT, EXIT_REPAIR, EXIT_ROLLED_BACK, EXIT_SPACE,
};
use std::fs;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
use super::platform_win as plat;

const SPACE_SAFETY_MARGIN_BYTES: u64 = 64 * 1024 * 1024;

fn check_staging_space(
    payload: Option<&Path>,
    required: u64,
    available: impl FnOnce(&Path) -> Option<u64>,
) -> Result<(), i32> {
    // NSIS passes $PLUGINSDIR/online-stage/payload. Only $PLUGINSDIR exists at preflight.
    let plugins = payload
        .filter(|p| p.ends_with("online-stage/payload"))
        .and_then(Path::parent)
        .and_then(Path::parent)
        .ok_or(super::EXIT_STAGE_SPACE_QUERY)?;
    let free = available(plugins).ok_or(super::EXIT_STAGE_SPACE_QUERY)?;
    if free < required {
        Err(super::EXIT_STAGE_SPACE)
    } else {
        Ok(())
    }
}

fn ensure_state_dir_protected(state_dir: &Path, scope: InstallScope) -> Result<(), &'static str> {
    #[cfg(windows)]
    {
        if scope == InstallScope::Machine {
            return plat::protect_machine_control_dir(state_dir);
        }
    }
    let _ = (state_dir, scope);
    Ok(())
}

fn emit_result(plan: &WorkerPlan, result: &WorkerResult) -> i32 {
    if let Ok(json) = serde_json::to_string(result) {
        if let Some(path) = &plan.result_file {
            let _ = fs::write(path, &json);
        }
        println!("{json}");
    }
    result.code
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Ok(meta) = fs::symlink_metadata(&p) {
                if meta.is_file() {
                    total = total.saturating_add(meta.len());
                } else if meta.is_dir() && !meta.file_type().is_symlink() {
                    total = total.saturating_add(dir_size_bytes(&p));
                }
            }
        }
    }
    total
}

fn read_commit_status(commit_file: &Path) -> Option<String> {
    let bytes = fs::read(commit_file).ok()?;
    if bytes.len() > 32 {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).trim().to_owned())
}

fn wait_for_commit(commit_file: &Path, timeout: Duration) -> Result<(), i32> {
    let mut abort_os = commit_file.as_os_str().to_os_string();
    abort_os.push(".abort");
    let abort_path = std::path::PathBuf::from(abort_os);
    let deadline = Instant::now() + timeout;
    loop {
        if abort_path.exists() {
            return Err(EXIT_CANCELLED);
        }
        if let Some(text) = read_commit_status(commit_file) {
            if text == "commit" {
                return Ok(());
            }
        }
        if Instant::now() >= deadline {
            return Err(EXIT_READY_TIMEOUT);
        }
        thread::sleep(Duration::from_millis(100));
    }
}

pub fn run_worker(plan: &WorkerPlan) -> i32 {
    if plan.target_dir.as_os_str().is_empty() || is_filesystem_root(&plan.target_dir) {
        return emit_result(
            plan,
            &WorkerResult {
                status: "error".into(),
                code: EXIT_LOCATION,
                reason: Some("install_location".into()),
                touched: false,
                rolled_back: false,
                replaced_files: 0,
                retired_files: 0,
            },
        );
    }
    if assert_no_symlink_or_reparse(&plan.target_dir).is_err() {
        return emit_result(
            plan,
            &WorkerResult {
                status: "error".into(),
                code: EXIT_LOCATION,
                reason: Some("install_location".into()),
                touched: false,
                rolled_back: false,
                replaced_files: 0,
                retired_files: 0,
            },
        );
    }

    let state_dir = plan
        .state_dir
        .clone()
        .unwrap_or_else(|| plan.target_dir.join(".msinsight-update"));
    let key = installation_key(&plan.target_dir);

    // Handle manual installer repair lifecycle hooks
    match plan.mode.as_str() {
        "manual-start" | "manual-mutate" | "manual-failed" | "manual-cancelled" | "repair-complete" => {
            let prev_mutating = read_state(&state_dir)
                .map(|prev| matches!(prev.phase.as_str(), "mutating" | "needs_repair" | "needsRepair"))
                .unwrap_or(false);
            let phase = match plan.mode.as_str() {
                "manual-start" => "manual_started",
                "manual-mutate" => "mutating",
                "manual-failed" => if prev_mutating { "needs_repair" } else { "failed" },
                "manual-cancelled" => if prev_mutating { "needs_repair" } else { "cancelled" },
                "repair-complete" => "installed",
                _ => "unknown",
            };
            let record = UpdateStateRecord {
                schema_version: 1,
                installation_key: key,
                task_id: plan.task_id.clone(),
                version: plan.target_version.clone(),
                phase: phase.into(),
                reason: None,
                error_code: plan.error_code,
                updated_at_ms: now_unix_ms(),
            };
            let code = if ensure_state_dir_protected(&state_dir, plan.scope).is_ok()
                && write_state_atomic(&state_dir, &record).is_ok()
            {
                EXIT_OK
            } else {
                EXIT_INVALID
            };
            return emit_result(
                plan,
                &WorkerResult {
                    status: if code == EXIT_OK { "ok" } else { "error" }.into(),
                    code,
                    reason: None,
                    touched: false,
                    rolled_back: false,
                    replaced_files: 0,
                    retired_files: 0,
                },
            );
        }
        "check-space" => {
            #[cfg(windows)]
            if !plat::is_registered_install_location(&plan.target_dir, plan.scope) {
                return emit_result(
                    plan,
                    &WorkerResult {
                        status: "error".into(),
                        code: EXIT_LOCATION,
                        reason: Some("install_location".into()),
                        touched: false,
                        rolled_back: false,
                        replaced_files: 0,
                        retired_files: 0,
                    },
                );
            }
            if let Some(prev) = read_state(&state_dir) {
                if matches!(prev.phase.as_str(), "needs_repair" | "needsRepair" | "mutating") {
                    return emit_result(
                        plan,
                        &WorkerResult {
                            status: "error".into(),
                            code: EXIT_REPAIR,
                            reason: Some("installation_repair".into()),
                            touched: false,
                            rolled_back: false,
                            replaced_files: 0,
                            retired_files: 0,
                        },
                    );
                }
            }
            let required = plan
                .expected_size
                .unwrap_or(200 * 1024 * 1024)
                .saturating_mul(2)
                .saturating_add(SPACE_SAFETY_MARGIN_BYTES);
            let Some(target_avail) = plat::available_disk_bytes(&plan.target_dir) else {
                return emit_result(
                    plan,
                    &WorkerResult {
                        status: "error".into(),
                        code: EXIT_SPACE,
                        reason: Some("installer_space".into()),
                        touched: false,
                        rolled_back: false,
                        replaced_files: 0,
                        retired_files: 0,
                    },
                );
            };
            let space_check = if target_avail < required {
                Err(EXIT_SPACE)
            } else {
                check_staging_space(plan.payload_dir.as_deref(), required, plat::available_disk_bytes)
            };
            if let Err(code) = space_check {
                return emit_result(
                    plan,
                    &WorkerResult {
                        status: "error".into(),
                        code,
                        reason: Some(match code {
                            super::EXIT_STAGE_SPACE_QUERY => "installer_stage_space_query",
                            super::EXIT_STAGE_SPACE => "installer_stage_space",
                            _ => "installer_space",
                        }.into()),
                        touched: false,
                        rolled_back: false,
                        replaced_files: 0,
                        retired_files: 0,
                    },
                );
            }
            if !plan.payload_dir.as_deref().is_some_and(|payload| plat::create_installer_stage(plan.scope, payload).is_ok()) {
                return emit_result(plan, &WorkerResult { status: "error".into(), code: EXIT_LOCATION,
                    reason: Some("install_location".into()), touched: false, rolled_back: false, replaced_files: 0, retired_files: 0 });
            }
            return emit_result(
                plan,
                &WorkerResult {
                    status: "ok".into(),
                    code: EXIT_OK,
                    reason: None,
                    touched: false,
                    rolled_back: false,
                    replaced_files: 0,
                    retired_files: 0,
                },
            );
        }
        "install" => {}
        _ => {
            return emit_result(
                plan,
                &WorkerResult {
                    status: "error".into(),
                    code: EXIT_INVALID,
                    reason: Some("invalid_mode".into()),
                    touched: false,
                    rolled_back: false,
                    replaced_files: 0,
                    retired_files: 0,
                },
            );
        }
    }

    // 1. Validate registered install location on Windows for the exact requested scope
    // (blocks arbitrary /UPDATELOCATION abuse and prevents HKCU from downgrading Machine scope)
    #[cfg(windows)]
    if !plat::is_registered_install_location(&plan.target_dir, plan.scope) {
        return emit_result(
            plan,
            &WorkerResult {
                status: "error".into(),
                code: EXIT_LOCATION,
                reason: Some("install_location".into()),
                touched: false,
                rolled_back: false,
                replaced_files: 0,
                retired_files: 0,
            },
        );
    }
    let effective_scope = plan.scope;

    // 2. Acquire exclusive install lock (Local\ for UserScope, Global\ for MachineScope on Windows; flock on Unix)
    #[cfg(windows)]
    let lock_target = &plan.target_dir;
    #[cfg(unix)]
    let lock_target = &state_dir;
    let _mutex = match plat::acquire_install_mutex(lock_target, effective_scope) {
        Ok(m) => m,
        Err(reason) => {
            return emit_result(
                plan,
                &WorkerResult {
                    status: "error".into(),
                    code: EXIT_BUSY,
                    reason: Some(reason.into()),
                    touched: false,
                    rolled_back: false,
                    replaced_files: 0,
                    retired_files: 0,
                },
            );
        }
    };

    // 3. Block if previous installation left a needs_repair / needsRepair / mutating record
    if let Some(prev) = read_state(&state_dir) {
        if matches!(prev.phase.as_str(), "needs_repair" | "needsRepair" | "mutating") {
            return emit_result(
                plan,
                &WorkerResult {
                    status: "error".into(),
                    code: EXIT_REPAIR,
                    reason: Some("installation_repair".into()),
                    touched: false,
                    rolled_back: false,
                    replaced_files: 0,
                    retired_files: 0,
                },
            );
        }
    }

    let Some(payload_dir) = plan.payload_dir.as_deref() else {
        return emit_result(
            plan,
            &WorkerResult {
                status: "error".into(),
                code: EXIT_LAYOUT,
                reason: Some("installer_layout".into()),
                touched: false,
                rolled_back: false,
                replaced_files: 0,
                retired_files: 0,
            },
        );
    };

    // 3. Space check before touching target (payload is already extracted; target needs backup + margin)
    let payload_size = dir_size_bytes(payload_dir);
    let required = payload_size.saturating_add(SPACE_SAFETY_MARGIN_BYTES);
    match plat::available_disk_bytes(&plan.target_dir) {
        Some(avail) if avail >= required => {}
        _ => {
            return emit_result(
                plan,
                &WorkerResult {
                    status: "error".into(),
                    code: EXIT_SPACE,
                    reason: Some("installer_space".into()),
                    touched: false,
                    rolled_back: false,
                    replaced_files: 0,
                    retired_files: 0,
                },
            );
        }
    }

    let incoming_identity = match validate_payload_identity(payload_dir, &plan.target_version) {
        Ok(identity) => identity,
        Err(reason) => return emit_result(plan, &WorkerResult {
            status: "error".into(), code: if reason == "checksum" { EXIT_CHECKSUM } else { EXIT_LAYOUT }, reason: Some(reason.into()), touched: false,
            rolled_back: false, replaced_files: 0, retired_files: 0,
        }),
    };

    if !plat::can_update_version(effective_scope) {
        return emit_result(plan, &WorkerResult { status: "error".into(), code: super::EXIT_REGISTRATION,
            reason: Some("registration_access".into()), touched: false, rolled_back: false, replaced_files: 0, retired_files: 0 });
    }
    // /AU updates in place: retain the existing uninstall registration rather than rewriting its path.
    let previous_version = plat::read_installed_version(effective_scope);
    if previous_version.as_deref().is_none_or(str::is_empty) || !plat::registered_uninstaller_matches(effective_scope, &plan.target_dir) {
        return emit_result(plan, &WorkerResult { status: "error".into(), code: EXIT_REPAIR,
            reason: Some("installation_repair".into()), touched: false, rolled_back: false, replaced_files: 0, retired_files: 0 });
    }
    let previous_version = previous_version.unwrap();
    let staged_uninstaller = payload_dir.parent().map(|parent| parent.join("Uninstall.exe"));
    if !staged_uninstaller.is_some_and(|path| path.is_file() && fs::rename(path, payload_dir.join("Uninstall.exe")).is_ok()) {
        return emit_result(plan, &WorkerResult { status: "error".into(), code: EXIT_LAYOUT,
            reason: Some("installer_layout".into()), touched: false, rolled_back: false, replaced_files: 0, retired_files: 0 });
    }

    let targets_ok = super::transaction::collect_payload_files(payload_dir).is_ok_and(|files| {
        super::transaction::preflight_target(&plan.target_dir, &files).is_ok()
    });
    if !targets_ok {
        return emit_result(plan, &WorkerResult { status: "error".into(), code: EXIT_REPAIR,
            reason: Some("installation_repair".into()), touched: false, rolled_back: false, replaced_files: 0, retired_files: 0 });
    }

    // 4. Write state.json (phase = "prepared") so relay can acknowledge READY to main app
    let prepared = UpdateStateRecord {
        schema_version: 1,
        installation_key: key.clone(),
        task_id: plan.task_id.clone(),
        version: plan.target_version.clone(),
        phase: "prepared".into(),
        reason: None,
        error_code: None,
        updated_at_ms: now_unix_ms(),
    };
    if ensure_state_dir_protected(&state_dir, effective_scope).is_err()
        || write_state_atomic(&state_dir, &prepared).is_err()
    {
        return emit_result(
            plan,
            &WorkerResult {
                status: "error".into(),
                code: EXIT_INVALID,
                reason: Some("write".into()),
                touched: false,
                rolled_back: false,
                replaced_files: 0,
                retired_files: 0,
            },
        );
    }

    // 5. Wait for main app commit signal (if commit_file provided)
    if let Some(commit_file) = plan.commit_file.as_deref() {
        if let Err(code) = wait_for_commit(commit_file, Duration::from_secs(120)) {
            let (phase, reason) = if code == EXIT_CANCELLED {
                ("cancelled", "cancelled")
            } else {
                ("aborted", "ready_timeout")
            };
            return emit_aborted_after_prepared(&state_dir, &key, plan, phase, reason, code);
        }
    }

    // 6. Wait for parent app & backend processes to exit
    if !plat::wait_pid_exit(plan.parent_pid, Duration::from_secs(30)) {
        return emit_aborted_after_prepared(
            &state_dir,
            &key,
            plan,
            "aborted",
            "installation_busy",
            EXIT_BUSY,
        );
    }
    if plan.backend_pid != 0 {
        let _ = plat::wait_pid_exit(plan.backend_pid, Duration::from_secs(15));
    }
    #[cfg(windows)]
    if !plat::wait_no_process_in_target(&plan.target_dir, Duration::from_secs(15)) {
        return emit_aborted_after_prepared(
            &state_dir,
            &key,
            plan,
            "aborted",
            "installation_busy",
            EXIT_BUSY,
        );
    }

    // 7. Record mutating phase before touching files, then execute same-volume atomic transaction
    let mutating = UpdateStateRecord {
        schema_version: 1,
        installation_key: key.clone(),
        task_id: plan.task_id.clone(),
        version: plan.target_version.clone(),
        phase: "mutating".into(),
        reason: None,
        error_code: None,
        updated_at_ms: now_unix_ms(),
    };
    if write_state_atomic(&state_dir, &mutating).is_err() {
        return emit_result(
            plan,
            &WorkerResult {
                status: "error".into(),
                code: EXIT_INVALID,
                reason: Some("write".into()),
                touched: false,
                rolled_back: false,
                replaced_files: 0,
                retired_files: 0,
            },
        );
    }

    // Always place backup_dir under target_dir so rename is guaranteed same-volume.
    let backup_dir = plan
        .target_dir
        .join(".msinsight-update")
        .join(format!("backup-{}", plan.task_id));

    // Recheck the files against the identity captured before READY, inside the protected stage.
    let verify_hashes = true;
    let mut display_warning = false;
    match execute_with_commit(
        &plan.target_dir, payload_dir, &backup_dir, Some(&incoming_identity), verify_hashes, &no_fault,
        || {
            if !plat::registered_uninstaller_matches(effective_scope, &plan.target_dir) { return Err(true); }
            let restore = || plat::read_installed_version(effective_scope).as_deref() == Some(&previous_version)
                || plat::set_version_checked(effective_scope, &previous_version);
            if !plat::set_version_checked(effective_scope, &plan.target_version) { return Err(restore()); }
            let installed = UpdateStateRecord { schema_version: 1, installation_key: key.clone(), task_id: plan.task_id.clone(),
                version: plan.target_version.clone(), phase: "installed".into(), reason: None, error_code: None, updated_at_ms: now_unix_ms() };
            if write_state_atomic(&state_dir, &installed).is_err() { return Err(restore()); }
            display_warning = !plat::refresh_display_fields(effective_scope, &plan.target_dir, &plan.target_version);
            Ok(())
        },
    ) {
        Ok(outcome) => {
            if display_warning || outcome.backup_cleanup_failed {
                let issue = match (display_warning, outcome.backup_cleanup_failed) {
                    (true, true) => "display_and_backup_cleanup", (true, false) => "display_registration", _ => "backup_cleanup",
                };
                let warning = UpdateStateRecord { schema_version: 1, installation_key: key, task_id: plan.task_id.clone(),
                    version: plan.target_version.clone(), phase: "installed".into(), reason: Some(issue.into()),
                    error_code: None, updated_at_ms: now_unix_ms() };
                let _ = write_state_atomic(&state_dir, &warning);
            }
            emit_result(
                plan,
                &WorkerResult {
                    status: "ok".into(),
                    code: EXIT_OK,
                    reason: None,
                    touched: true,
                    rolled_back: false,
                    replaced_files: outcome.replaced_files,
                    retired_files: outcome.retired_files,
                },
            )
        }
        Err(err) => {
            let (phase, code) = if !err.touched {
                let c = match err.reason {
                    "checksum" => EXIT_CHECKSUM,
                    "installer_layout" => EXIT_LAYOUT,
                    "install_location" => EXIT_LOCATION,
                    _ => EXIT_INVALID,
                };
                ("aborted", c)
            } else if err.rolled_back {
                ("rolled_back", EXIT_ROLLED_BACK)
            } else {
                ("needs_repair", EXIT_NEEDS_REPAIR)
            };
            let failed = UpdateStateRecord {
                schema_version: 1,
                installation_key: key,
                task_id: plan.task_id.clone(),
                version: plan.target_version.clone(),
                phase: phase.into(),
                reason: Some(err.reason.into()),
                error_code: Some(code),
                updated_at_ms: now_unix_ms(),
            };
            let _ = write_state_atomic(&state_dir, &failed);
            emit_result(
                plan,
                &WorkerResult {
                    status: "error".into(),
                    code,
                    reason: Some(err.reason.into()),
                    touched: err.touched,
                    rolled_back: err.rolled_back,
                    replaced_files: 0,
                    retired_files: 0,
                },
            )
        }
    }
}

fn validate_payload_identity(
    payload_dir: &Path,
    target_version: &str,
) -> Result<crate::updater_bin::PackageIdentity, &'static str> {
    let id = load_package_identity(payload_dir).ok_or("installer_layout")?;
    if id.product_id != "msinsight" || id.schema_version != Some(1) || id.installer_protocol != Some(2)
        || id.os != "windows" || id.arch != "x86_64" || target_version.is_empty() || id.version.is_empty()
        || !versions_match(&id.version, target_version) {
        return Err("installer_layout");
    }
    let files = id.files.as_ref().ok_or("installer_layout")?;
    for required in ["MindStudio-Insight.exe", "msinsight-updater.exe", "resources/profiler/server/profiler_server.exe"] {
        if !files.contains_key(required) { return Err("installer_layout"); }
    }
    let mut checked = 0;
    for (rel, path) in super::transaction::collect_payload_files(payload_dir)? {
        if rel == "resources/update-package.json" { continue; }
        let entry = files.get(&rel).ok_or("installer_layout")?;
        let (digest, size) = super::sha256_file(&path).map_err(|_| "installer_layout")?;
        if size != entry.size || !digest.eq_ignore_ascii_case(&entry.sha256) { return Err("checksum"); }
        checked += 1;
    }
    if files.contains_key("Uninstall.exe") || checked != files.len() { return Err("installer_layout"); }
    Ok(id)
}

fn emit_aborted_after_prepared(
    state_dir: &Path,
    key: &str,
    plan: &WorkerPlan,
    phase: &str,
    reason: &str,
    code: i32,
) -> i32 {
    let record = UpdateStateRecord {
        schema_version: 1,
        installation_key: key.to_owned(),
        task_id: plan.task_id.clone(),
        version: plan.target_version.clone(),
        phase: phase.to_owned(),
        reason: Some(reason.to_owned()),
        error_code: Some(code),
        updated_at_ms: now_unix_ms(),
    };
    let _ = write_state_atomic(state_dir, &record);
    emit_result(
        plan,
        &WorkerResult {
            status: "error".into(),
            code,
            reason: Some(reason.into()),
            touched: false,
            rolled_back: false,
            replaced_files: 0,
            retired_files: 0,
        },
    )
}

/// Constructs a `WorkerPlan` from NSIS `MSI_*` environment variables so `installer.nsi`
/// can invoke `msinsight-updater.exe worker --from-env` without PowerShell.
pub fn plan_from_env() -> Result<WorkerPlan, &'static str> {
    let mode = std::env::var("MSI_MODE").unwrap_or_else(|_| "install".into());
    let target_dir = std::env::var("MSI_TARGET").map_err(|_| "install_location")?;
    let task_id = std::env::var("MSI_TASK").unwrap_or_else(|_| "manual-repair".into());
    let target_version = std::env::var("MSI_VERSION").unwrap_or_default();
    let payload_dir = std::env::var("MSI_PAYLOAD").ok().filter(|s| !s.is_empty()).map(Into::into);
    let commit_file = std::env::var("MSI_COMMIT").ok().filter(|s| !s.is_empty()).map(Into::into);
    let parent_pid = std::env::var("MSI_PARENT").ok().and_then(|s| s.parse().ok()).unwrap_or(0);
    let expected_size = std::env::var("MSI_PAYLOAD_SIZE")
        .ok()
        .and_then(|s| s.parse().ok())
        .or_else(|| std::env::var("MSI_SIZE").ok().and_then(|s| s.parse().ok()));
    let scope = match std::env::var("MSI_SCOPE").as_deref() {
        Ok("user") => InstallScope::User,
        _ => InstallScope::Machine,
    };
    let error_code = std::env::var("MSI_ERROR").ok().and_then(|s| s.parse().ok());

    Ok(WorkerPlan {
        schema_version: 1,
        mode,
        task_id,
        target_dir: target_dir.into(),
        payload_dir,
        commit_file,
        state_dir: None,
        parent_pid,
        backend_pid: 0,
        expected_sha256: std::env::var("MSI_HASH").ok().filter(|s| !s.is_empty()),
        expected_size,
        target_version,
        scope,
        installer_path: std::env::var("MSI_INSTALLER").ok().filter(|s| !s.is_empty()).map(Into::into),
        result_file: None,
        error_code,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staging_space_probes_plugins_dir_before_stage_exists() {
        let plugins = Path::new(r"C:\Temp\nsis-plugins");
        let payload = plugins.join("online-stage").join("payload");
        assert_eq!(check_staging_space(Some(&payload), 80, |path| {
            assert_eq!(path, plugins);
            Some(80)
        }), Ok(()));
    }

    #[test]
    fn staging_space_never_passes_an_unknown_or_insufficient_volume() {
        let payload = Path::new(r"C:\Temp\nsis-plugins\online-stage\payload");
        assert_eq!(check_staging_space(Some(payload), 80, |_| None), Err(super::super::EXIT_STAGE_SPACE_QUERY));
        assert_eq!(check_staging_space(Some(payload), 80, |_| Some(79)), Err(super::super::EXIT_STAGE_SPACE));
        assert_eq!(check_staging_space(None, 80, |_| panic!("missing payload")), Err(super::super::EXIT_STAGE_SPACE_QUERY));
    }

    fn manual_plan(target: &std::path::Path, mode: &str) -> WorkerPlan {
        WorkerPlan {
            schema_version: 1,
            mode: mode.into(),
            task_id: "manual-repair".into(),
            target_dir: target.to_path_buf(),
            payload_dir: None,
            commit_file: None,
            state_dir: None,
            parent_pid: 0,
            backend_pid: 0,
            expected_sha256: None,
            expected_size: None,
            target_version: "26.2.4.beta".into(),
            scope: InstallScope::User,
            installer_path: None,
            result_file: None,
            error_code: None,
        }
    }

    #[test]
    fn manual_cancel_only_marks_needs_repair_after_mutation_started() {
        let target = std::env::temp_dir().join(format!(
            "msinsight-worker-manual-cancel-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&target);
        fs::create_dir_all(&target).unwrap();

        assert_eq!(run_worker(&manual_plan(&target, "manual-start")), EXIT_OK);
        assert_eq!(run_worker(&manual_plan(&target, "manual-cancelled")), EXIT_OK);
        let state_dir = target.join(".msinsight-update");
        assert_eq!(read_state(&state_dir).unwrap().phase, "cancelled");

        assert_eq!(run_worker(&manual_plan(&target, "manual-mutate")), EXIT_OK);
        assert_eq!(run_worker(&manual_plan(&target, "manual-cancelled")), EXIT_OK);
        assert_eq!(read_state(&state_dir).unwrap().phase, "needs_repair");

        let _ = fs::remove_dir_all(&target);
    }

    #[test]
    fn early_failure_after_prepared_updates_state_from_prepared() {
        let target = std::env::temp_dir().join(format!(
            "msinsight-worker-early-abort-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&target);
        let state_dir = target.join(".msinsight-update");
        fs::create_dir_all(&state_dir).unwrap();
        let plan = manual_plan(&target, "install");
        let key = installation_key(&target);
        let prepared = UpdateStateRecord {
            schema_version: 1,
            installation_key: key.clone(),
            task_id: plan.task_id.clone(),
            version: plan.target_version.clone(),
            phase: "prepared".into(),
            reason: None,
            error_code: None,
            updated_at_ms: now_unix_ms(),
        };
        write_state_atomic(&state_dir, &prepared).unwrap();

        assert_eq!(
            emit_aborted_after_prepared(&state_dir, &key, &plan, "aborted", "ready_timeout", 223),
            223
        );
        let after_timeout = read_state(&state_dir).unwrap();
        assert_eq!(after_timeout.phase, "aborted");
        assert_eq!(after_timeout.reason.as_deref(), Some("ready_timeout"));
        assert_eq!(after_timeout.error_code, Some(223));

        assert_eq!(
            emit_aborted_after_prepared(
                &state_dir,
                &key,
                &plan,
                "cancelled",
                "cancelled",
                EXIT_CANCELLED,
            ),
            EXIT_CANCELLED
        );
        let after_cancel = read_state(&state_dir).unwrap();
        assert_eq!(after_cancel.phase, "cancelled");
        assert_eq!(after_cancel.reason.as_deref(), Some("cancelled"));

        let _ = fs::remove_dir_all(&target);
    }

    #[test]
    fn mismatched_payload_identity_version_aborts_before_mutating_files() {
        let payload = std::env::temp_dir().join(format!(
            "msinsight-worker-identity-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&payload);
        fs::create_dir_all(payload.join("resources")).unwrap();
        let identity_file = payload.join("resources").join("update-package.json");

        assert!(validate_payload_identity(&payload, "1.0.0").is_err());
        let mut files = std::collections::BTreeMap::new();
        for name in ["MindStudio-Insight.exe", "msinsight-updater.exe", "resources/profiler/server/profiler_server.exe"] {
            let path = payload.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"payload").unwrap();
            files.insert(name, serde_json::json!({"size":7,"sha256":super::super::sha256_file(&path).unwrap().0}));
        }
        for (pkg_ver, plan_ver, expect_ok) in [
            ("26.0.10.0", "26.0.10", true),
            ("V7.0.RC1", "7.0.0-rc.1", true),
            ("26.2.3.BETA", "26.2.3-beta", true),
            ("26.1.1", "26.1.2", false),
        ] {
            fs::write(
                &identity_file,
                serde_json::json!({
                    "schemaVersion": 1,
                    "productId": "msinsight",
                    "version": pkg_ver, "files": files, "os":"windows", "arch":"x86_64",
                    "installerProtocol": 2,
                })
                .to_string(),
            )
            .unwrap();
            let res = validate_payload_identity(&payload, plan_ver);
            assert_eq!(res.is_ok(), expect_ok, "{pkg_ver} vs {plan_ver}");
        }

        assert!(validate_payload_identity(&payload, "26.1.1").is_ok());
        fs::write(payload.join("config-extra"), b"extra").unwrap();
        assert!(validate_payload_identity(&payload, "26.1.1").is_err());
        fs::remove_file(payload.join("config-extra")).unwrap();
        fs::write(payload.join("msinsight-updater.exe"), b"changed").unwrap();
        assert!(matches!(validate_payload_identity(&payload, "26.1.1"), Err("checksum")));
        fs::remove_file(payload.join("msinsight-updater.exe")).unwrap();
        assert!(validate_payload_identity(&payload, "26.1.1").is_err());
        let _ = fs::remove_dir_all(&payload);
    }
}
