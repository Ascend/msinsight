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
use super::InstallTicket;
use std::{
    io::{BufRead, BufReader},
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

pub fn authorize_installer(
    installer: &Path,
    directory: &Path,
    logs: &Path,
    version: &str,
    task: &str,
    cancelled: &AtomicBool,
    package: &crate::update_metadata::Package,
) -> Result<InstallTicket, &'static str> {
    if !installer.is_file() {
        return Err("installer");
    }
    if cancelled.load(Ordering::Acquire) {
        return Err("cancelled");
    }
    let hash = package.sha256.as_deref().ok_or("checksum_missing")?;
    let size = package.size_bytes.ok_or("manifest")?;
    let meta = std::fs::metadata(installer).map_err(|_| "installer")?;
    if meta.len() != size {
        return Err("installer_signature");
    }
    if cancelled.load(Ordering::Acquire) {
        return Err("cancelled");
    }
    let application = std::env::current_exe().map_err(|_| "installer")?;
    let updater_bin = application
        .parent()
        .map(|dir| dir.join("msinsight-updater.exe"))
        .filter(|p| p.is_file())
        .ok_or("installer")?;
    let commit_path = directory.join(format!("{task}.commit"));
    if commit_path.exists() {
        return Err("handoff");
    }
    let mut ticket = InstallTicket::reserve(commit_path)?;

    // Stage relay binary in %TEMP% (strictly outside target_dir, because cache_dir
    // on Windows lives inside <target_dir>\.mindstudio_insight\update\).
    let relay_stage_dir = std::env::temp_dir().join("msinsight-update-relay");
    let _ = std::fs::create_dir_all(&relay_stage_dir);
    if let Ok(entries) = std::fs::read_dir(&relay_stage_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")) {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
    let staged_updater = relay_stage_dir.join(format!("{task}.updater.exe"));
    let _ = std::fs::remove_file(&staged_updater);
    std::fs::copy(&updater_bin, &staged_updater).map_err(|_| "prepare_write")?;
    let plan_path = directory.join(format!("{task}.relay-plan.json"));
    let plan = serde_json::json!({
        "schemaVersion": 1,
        "taskId": task,
        "installerPath": installer,
        "applicationPath": application,
        "commitFile": ticket.commit_path,
        "logDir": logs,
        "targetVersion": version,
        "parentPid": std::process::id(),
        "backendPid": 0,
        "expectedSha256": hash,
        "expectedSize": size,
    });
    std::fs::write(
        &plan_path,
        serde_json::to_vec(&plan).map_err(|_| "installer")?,
    )
    .map_err(|_| "prepare_write")?;
    let mut child = Command::new(&staged_updater)
        .args(["relay", "--plan"])
        .arg(&plan_path)
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "installer")?;
    let stdout = child.stdout.take().ok_or("installer")?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let result = BufReader::new(stdout).lines().next().and_then(Result::ok);
        let _ = tx.send(result);
        // Keep the ordinary-user relay independent of the application lifetime.
        let _ = child.wait();
    });
    let started = Instant::now();
    loop {
        if cancelled.load(Ordering::Acquire) {
            return Err("cancelled");
        }
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(Some(line)) if line.trim() == "READY" => {
                ticket.require_ready()?;
                return Ok(ticket);
            }
            Ok(Some(line)) if line.trim() == "INSTALLER_FAILED" => {
                return Err("installer_not_ready");
            }
            Ok(Some(line)) if line.trim() == "READY_TIMEOUT" => {
                return Err("installer_ready_timeout");
            }
            Ok(Some(line)) if line.trim() == "CANCELLED" => {
                return Err("cancelled");
            }
            Ok(Some(line)) if line.trim() == "DENIED" => {
                ticket.committed = true; // No elevated installer was started.
                return Err("authorization");
            }
            Ok(Some(line)) if line.trim() == "REGISTRATION_ACCESS" => {
                return Err("registration_access");
            }
            Ok(Some(line)) if line.trim() == "USER_DIR_READ_ONLY" => {
                ticket.committed = true;
                return Err("user_install_read_only");
            }
            Ok(Some(line)) if line.trim() == "LOCATION" => {
                ticket.committed = true;
                return Err("install_location");
            }
            Ok(Some(line)) if line.trim() == "TRUST_FAILED" => {
                return Err("installer_signature");
            }
            Ok(Some(line)) if line.trim() == "BUSY" => {
                return Err("installation_busy")
            }
            Ok(Some(line)) if line.trim() == "REPAIR" => {
                return Err("installation_repair")
            }
            Ok(Some(line)) if line.trim() == "LAYOUT" => {
                return Err("installer_layout")
            }
            Ok(Some(line)) if line.trim() == "CHECKSUM" => {
                return Err("checksum")
            }
            Ok(Some(line)) if line.trim() == "STAGE_SPACE" => {
                return Err("installer_stage_space");
            }
            Ok(Some(line)) if line.trim() == "STAGE_SPACE_QUERY" => {
                return Err("installer_stage_space_query");
            }
            Ok(Some(line)) if line.trim() == "SPACE" => {
                return Err("installer_space")
            }
            Ok(_) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("authorization")
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if started.elapsed() > Duration::from_secs(900) {
            return Err("authorization_timeout");
        }
    }
}
