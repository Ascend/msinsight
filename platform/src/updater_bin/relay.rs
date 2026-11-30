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

#[cfg(windows)]
use super::{
    append_relay_event, EXIT_BUSY, EXIT_CHECKSUM, EXIT_READY_TIMEOUT, EXIT_REPAIR, EXIT_SPACE,
};
use super::{
    installation_key, read_state, sha256_file, versions_match, InstallScope, RelayPlan,
    UpdateStateRecord, EXIT_CANCELLED, EXIT_LAYOUT, EXIT_LOCATION, EXIT_NEEDS_REPAIR, EXIT_OK,
    EXIT_ROLLED_BACK, EXIT_TRUST_FAILED,
};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
use super::platform_win as plat;

fn emit_line(line: &str) {
    let mut out = io::stdout();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

fn abort_path_for(commit_file: &Path) -> PathBuf {
    let mut os = commit_file.as_os_str().to_os_string();
    os.push(".abort");
    PathBuf::from(os)
}

fn ready_path_for(commit_file: &Path) -> PathBuf {
    let mut os = commit_file.as_os_str().to_os_string();
    os.push(".ready");
    PathBuf::from(os)
}

fn verify_product_info(application: &Path, target_version: &str) -> bool {
    let mut cmd = Command::new(application);
    cmd.arg("--msinsight-product-info")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let Ok(mut child) = cmd.spawn() else {
        return false;
    };
    let deadline = Instant::now() + Duration::from_secs(30);
    let exited = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let Some(status) = exited else {
        return false;
    };
    if !status.success() {
        return false;
    }
    let mut stdout = Vec::new();
    if let Some(mut out) = child.stdout.take() {
        use std::io::Read;
        if out.read_to_end(&mut stdout).is_err() {
            return false;
        }
    }
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&stdout) else {
        return false;
    };
    let pid_ok = val["productId"].as_str() == Some("msinsight");
    let ver_ok = val["version"]
        .as_str()
        .map(|v| versions_match(v, target_version))
        .unwrap_or(false);
    pid_ok && ver_ok
}

#[cfg(windows)]
fn exit_code_to_signal(code: i32) -> &'static str {
    match code {
        EXIT_BUSY => "BUSY",
        EXIT_REPAIR | EXIT_NEEDS_REPAIR => "REPAIR",
        EXIT_LAYOUT => "LAYOUT",
        EXIT_CHECKSUM => "CHECKSUM",
        super::EXIT_REGISTRATION => "REGISTRATION_ACCESS",
        EXIT_LOCATION => "LOCATION",
        EXIT_TRUST_FAILED => "TRUST_FAILED",
        EXIT_SPACE => "SPACE",
        super::EXIT_STAGE_SPACE => "STAGE_SPACE",
        super::EXIT_STAGE_SPACE_QUERY => "STAGE_SPACE_QUERY",
        EXIT_READY_TIMEOUT => "READY_TIMEOUT",
        EXIT_CANCELLED => "CANCELLED",
        _ => "INSTALLER_FAILED",
    }
}

#[cfg(windows)]
pub fn run_relay(plan: &RelayPlan) -> i32 {
    let cancel_file = abort_path_for(&plan.commit_file);
    let ready_file = ready_path_for(&plan.commit_file);

    if cancel_file.exists() {
        emit_line("CANCELLED");
        return EXIT_CANCELLED;
    }

    // 1. Hold read-only share handle while verifying SHA-256 + size (prevents TOCTOU tampering)
    let _installer_lock = {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;
        match std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&plan.installer_path)
        {
            Ok(f) => f,
            Err(_) => {
                emit_line("TRUST_FAILED");
                append_relay_event(
                    &plan.log_dir,
                    &plan.task_id,
                    &plan.target_version,
                    "digest_verification",
                    "blocked",
                    "installer_missing",
                    None,
                );
                return EXIT_TRUST_FAILED;
            }
        }
    };
    match sha256_file(&plan.installer_path) {
        Ok((sha, size))
            if size == plan.expected_size && sha.eq_ignore_ascii_case(&plan.expected_sha256) =>
        {
            append_relay_event(
                &plan.log_dir,
                &plan.task_id,
                &plan.target_version,
                "digest_verification",
                "completed",
                "verified_digest",
                None,
            );
        }
        _ => {
            emit_line("TRUST_FAILED");
            append_relay_event(
                &plan.log_dir,
                &plan.task_id,
                &plan.target_version,
                "digest_verification",
                "blocked",
                "checksum",
                None,
            );
            return EXIT_TRUST_FAILED;
        }
    }

    // 2. Detect install scope (HKCU UserScope vs HKLM MachineScope)
    let Some(target_dir) = plan.application_path.parent() else {
        emit_line("LOCATION");
        return EXIT_LOCATION;
    };
    let Some(scope) = plat::detect_install_scope(target_dir) else {
        emit_line("LOCATION");
        append_relay_event(
            &plan.log_dir,
            &plan.task_id,
            &plan.target_version,
            "installation_precheck",
            "blocked",
            "installation_location",
            None,
        );
        return EXIT_LOCATION;
    };


    let needs_elevation = match scope {
        InstallScope::User if !plat::is_dir_writable(target_dir) => {
            emit_line("USER_DIR_READ_ONLY");
            return EXIT_LOCATION;
        }
        InstallScope::User => false,
        InstallScope::Machine => true,
    };
    let scope_arg = match scope {
        InstallScope::User => "user",
        InstallScope::Machine => "machine",
    };

    if cancel_file.exists() {
        emit_line("CANCELLED");
        return EXIT_CANCELLED;
    }

    let args = vec![
        "/AU".to_owned(),
        format!("/WAITPID={}", plan.parent_pid),
        format!("/COMMITFILE=\"{}\"", plan.commit_file.to_string_lossy()),
        format!("/UPDATELOCATION=\"{}\"", target_dir.to_string_lossy()),
        format!("/UPDATETASK={}", plan.task_id),
        format!("/TARGETVERSION={}", plan.target_version),
        format!("/SCOPE={scope_arg}"),
    ];

    let mut launched = match plat::launch_installer(&plan.installer_path, &args, needs_elevation) {
        Ok(proc) => proc,
        Err(reason) => {
            emit_line("DENIED");
            append_relay_event(
                &plan.log_dir,
                &plan.task_id,
                &plan.target_version,
                "authorization",
                "failed",
                reason,
                None,
            );
            return EXIT_CANCELLED;
        }
    };
    drop(_installer_lock);

    // 3. Poll state.json for phase == "prepared"
    let state_dir = target_dir.join(".msinsight-update");
    let expected_key = installation_key(target_dir);
    let deadline = Instant::now() + Duration::from_secs(600);
    let readiness = loop {
        if cancel_file.exists() {
            break "CANCELLED";
        }
        if let Some(code) = launched.try_exit_code() {
            break exit_code_to_signal(code);
        }
        if Instant::now() >= deadline {
            break "READY_TIMEOUT";
        }
        if let Some(state) = read_state(&state_dir) {
            if state.schema_version == 1
                && state.installation_key == expected_key
                && state.task_id == plan.task_id
                && versions_match(&state.version, &plan.target_version)
                && state.phase == "prepared"
            {
                if launched.try_exit_code().is_some() {
                    break "INSTALLER_FAILED";
                }
                if fs::write(&ready_file, b"ready").is_err() { break "INSTALLER_FAILED"; }
                break "READY";
            }
        }
        thread::sleep(Duration::from_millis(100));
    };

    if readiness != "READY" {
        emit_line(readiness);
        append_relay_event(
            &plan.log_dir,
            &plan.task_id,
            &plan.target_version,
            "installer_readiness",
            "blocked",
            readiness,
            None,
        );
        let _ = fs::write(&cancel_file, b"abort");
        let _ = launched.wait_timeout(Duration::from_secs(65));
        return EXIT_LAYOUT;
    }

    emit_line("READY");
    append_relay_event(
        &plan.log_dir,
        &plan.task_id,
        &plan.target_version,
        "installer_started",
        "accepted",
        if needs_elevation {
            "waiting_for_application_elevated"
        } else {
            "waiting_for_application_user_scope"
        },
        None,
    );

    // 4. Wait for installer completion, verify version, relaunch as original ordinary user
    let exit_code = match launched.wait_timeout(Duration::from_secs(600)) {
        Some(code) => code,
        None => {
            append_relay_event(&plan.log_dir, &plan.task_id, &plan.target_version,
                "installation_wait", "pending", "installer_still_running", None);
            let log_dir = plan.log_dir.clone();
            thread::spawn(move || plat::show_warning_dialog(&format!(
                "安装仍未结束。请勿强制关闭安装器。若进度长期不变，请将升级日志提供给管理员：{}\nInstallation is still running. Do not terminate it. Contact support with the upgrade logs if progress stops.", log_dir.display())));
            launched.wait_exit_code()
        }
    };
    let _ = fs::remove_file(&ready_file);

    if cancel_file.exists() {
        append_relay_event(
            &plan.log_dir,
            &plan.task_id,
            &plan.target_version,
            "installation_cancelled",
            "cancelled",
            "application_cancelled",
            Some(exit_code),
        );
    } else if exit_code != EXIT_OK {
        let current_state = read_state(&state_dir);
        let is_cancelled = is_cancelled_after_exit(exit_code, &plan.task_id, current_state.as_ref());
        if is_cancelled {
            append_relay_event(
                &plan.log_dir,
                &plan.task_id,
                &plan.target_version,
                "installation_cancelled",
                "cancelled",
                "installer_cancelled",
                Some(exit_code),
            );
        } else {
            append_relay_event(
                &plan.log_dir,
                &plan.task_id,
                &plan.target_version,
                "installation_finished",
                "failed",
                "installer_exit",
                Some(exit_code),
            );
            let msg = if is_preserved_after_failed_exit(
                exit_code,
                &plan.task_id,
                current_state.as_ref(),
            ) {
                "已保留旧版，可以重新打开。请查看升级日志；若提示登记失败，请让管理员检查此安装的注册表权限后重试。\nThe previous installation was preserved. Reopen the app and check the update log. For registration failures, ask IT to check permissions before retrying."
            } else {
                "更新可能仅部分完成。请从可信发行页获取本机架构的完整安装包，修复原安装目录后再打开应用。不要删除用户数据。\nProgram files may be partially updated. Repair the original location using a trusted full installer before reopening. Do not delete your user data."
            };
            plat::show_warning_dialog(msg);
        }
    } else if !plan.commit_file.exists() {
        append_relay_event(
            &plan.log_dir,
            &plan.task_id,
            &plan.target_version,
            "installation_finished",
            "unknown",
            "commit_missing",
            Some(exit_code),
        );
    } else if !verify_product_info(&plan.application_path, &plan.target_version) {
        append_relay_event(
            &plan.log_dir,
            &plan.task_id,
            &plan.target_version,
            "installation_finished",
            "unknown",
            "version_mismatch",
            Some(exit_code),
        );
        plat::show_warning_dialog(
            "Update completion could not be verified. Repair using a trusted full installer before reopening.",
        );
    } else {
        append_relay_event(
            &plan.log_dir,
            &plan.task_id,
            &plan.target_version,
            "installation_finished",
            "completed",
            "installer_reported_success",
            Some(exit_code),
        );
        match plat::relaunch_application(&plan.application_path) {
            Ok(mut child) => {
                thread::sleep(Duration::from_secs(2));
                if let Ok(Some(status)) = child.try_wait() {
                    plat::show_warning_dialog("文件已更新，但新版提前退出。请从原安装位置重新打开；仍无法启动时，请用可信完整包修复。\nThe updated app exited early. Reopen it from the installed location; if startup still fails, repair with a trusted full installer.");
                    append_relay_event(
                        &plan.log_dir,
                        &plan.task_id,
                        &plan.target_version,
                        "restart",
                        "unknown",
                        "process_exited_early",
                        status.code(),
                    );
                } else {
                    append_relay_event(
                        &plan.log_dir,
                        &plan.task_id,
                        &plan.target_version,
                        "restart",
                        "requested",
                        "window_health_not_yet_verified",
                        None,
                    );
                }
            }
            Err(_) => {
                plat::show_warning_dialog("新版未能自动启动。请从原位置手动打开；如仍失败，请用可信完整安装包修复。\nAutomatic restart failed. Start the installed app manually; if it still fails, repair with a trusted full installer.");
                append_relay_event(
                    &plan.log_dir,
                    &plan.task_id,
                    &plan.target_version,
                    "restart",
                    "failed",
                    "relaunch_failed",
                    None,
                );
            }
        }
        if let Some(state) = read_state(&state_dir).filter(|s| s.task_id == plan.task_id) {
            if let Some(reason) = state.reason.as_deref() {
                append_relay_event(&plan.log_dir, &plan.task_id, &plan.target_version, "finalization", "warning", reason, None);
                let message = match reason {
                    "display_registration" => "更新已完成，Windows 应用列表信息未完全刷新，无需重装。 / Update completed; some Windows app list details were not refreshed.",
                    "backup_cleanup" => "更新已完成，但旧备份未完全清理。请将升级日志提供给管理员，无需重装。 / Update completed; old backup cleanup was incomplete. Contact support with the update log.",
                    "display_and_backup_cleanup" => "更新已完成，应用列表刷新及备份清理未完成。请查看升级日志，无需重装。 / Update completed; app list refresh and backup cleanup need attention.",
                    _ => "",
                };
                if !message.is_empty() { plat::show_warning_dialog(message); }
            }
        }
        if plan.installer_path.parent() == plan.commit_file.parent() {
            let _ = fs::remove_file(&plan.installer_path);
        }
    }

    for marker in [&ready_file, &plan.commit_file, &cancel_file] {
        let _ = fs::remove_file(marker);
    }
    exit_code
}

#[cfg_attr(not(windows), allow(dead_code))]
fn is_cancelled_after_exit(
    exit_code: i32,
    task_id: &str,
    state: Option<&UpdateStateRecord>,
) -> bool {
    exit_code == EXIT_CANCELLED
        || state.is_some_and(|s| s.task_id == task_id && s.phase == "cancelled")
}

#[cfg_attr(not(windows), allow(dead_code))]
fn is_preserved_after_failed_exit(
    exit_code: i32,
    task_id: &str,
    state: Option<&UpdateStateRecord>,
) -> bool {
    let state_untouched = state.is_some_and(|s| {
        s.task_id == task_id
            && matches!(
                s.phase.as_str(),
                "prepared" | "aborted" | "cancelled" | "rolled_back"
            )
    });
    (100..=108).contains(&exit_code)
        || exit_code == EXIT_ROLLED_BACK
        || exit_code == EXIT_CANCELLED
        || state_untouched
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state_with(task_id: &str, phase: &str) -> UpdateStateRecord {
        UpdateStateRecord {
            schema_version: 1,
            installation_key: "k".into(),
            task_id: task_id.into(),
            version: "26.2.0".into(),
            phase: phase.into(),
            reason: None,
            error_code: None,
            updated_at_ms: 0,
        }
    }

    #[test]
    fn failed_exit_checks_state_before_claiming_partial_update() {
        let prepared = state_with("t1", "prepared");
        let aborted = state_with("t1", "aborted");
        let mutating = state_with("t1", "mutating");
        let needs_repair = state_with("t1", "needs_repair");
        let cancelled = state_with("t1", "cancelled");

        assert!(is_preserved_after_failed_exit(1, "t1", Some(&prepared)));
        assert!(is_preserved_after_failed_exit(1, "t1", Some(&aborted)));
        assert!(is_preserved_after_failed_exit(EXIT_ROLLED_BACK, "t1", None));
        assert!(is_preserved_after_failed_exit(EXIT_CANCELLED, "t1", None));
        assert!(!is_preserved_after_failed_exit(1, "t1", Some(&mutating)));
        assert!(!is_preserved_after_failed_exit(EXIT_NEEDS_REPAIR, "t1", Some(&needs_repair)));
        assert!(!is_preserved_after_failed_exit(1, "t1", Some(&state_with("other", "prepared"))));
        assert!(is_cancelled_after_exit(EXIT_CANCELLED, "t1", None));
        assert!(is_cancelled_after_exit(1, "t1", Some(&cancelled)));
    }
}
