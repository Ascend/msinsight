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
pub fn installation_supported() -> bool {
    crate::update_metadata::Target::new(
        std::env::consts::OS,
        std::env::consts::ARCH,
    )
    .is_some()
}
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

#[cfg(windows)]
#[path = "install_windows.rs"]
mod windows;
#[cfg(windows)]
pub use windows::authorize_installer;

#[cfg(any(unix, test))]
#[path = "install_unix.rs"]
mod unix;
#[cfg(unix)]
pub use unix::authorize_installer;

pub struct InstallTicket {
    commit_path: PathBuf,
    ready_path: Option<PathBuf>,
    committed: bool,
}

impl InstallTicket {
    pub fn pending(commit_path: PathBuf) -> Self {
        Self { commit_path, ready_path: None, committed: false }
    }
    pub fn reserve(commit_path: PathBuf) -> Result<Self, &'static str> {
        let mut marker = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&commit_path)
            .map_err(|_| "handoff")?;
        if marker.write_all(b"pending").and_then(|_| marker.flush()).is_err() {
            let _ = fs::remove_file(&commit_path);
            return Err("handoff");
        }
        Ok(Self::pending(commit_path))
    }
    pub fn require_ready(&mut self) -> Result<(), &'static str> {
        let mut path = self.commit_path.as_os_str().to_os_string();
        path.push(".ready");
        self.ready_path = Some(PathBuf::from(path));
        self.ensure_ready()
    }
    pub fn ensure_ready(&self) -> Result<(), &'static str> {
        if let Some(path) = &self.ready_path {
            let mut bytes = Vec::new();
            fs::File::open(path)
                .and_then(|file| file.take(16).read_to_end(&mut bytes))
                .map_err(|_| "installer_not_ready")?;
            if bytes != b"ready" {
                return Err("installer_not_ready");
            }
        }
        Ok(())
    }
    pub fn commit(&mut self) -> Result<(), &'static str> {
        self.ensure_ready()?;
        // A relay that already exited may have removed the reservation. Never recreate it.
        let mut marker = OpenOptions::new()
            .write(true)
            .truncate(true)
            .open(&self.commit_path)
            .map_err(|_| "handoff")?;
        marker
            .write_all(b"commit")
            .and_then(|_| marker.flush())
            .map_err(|_| "handoff")?;
        self.committed = true;
        Ok(())
    }
    pub fn abort(&self) {
        let mut marker = self.commit_path.as_os_str().to_os_string();
        marker.push(".abort");
        let _ = fs::write(PathBuf::from(marker), b"abort");
    }
}

impl Drop for InstallTicket {
    fn drop(&mut self) {
        if !self.committed {
            self.abort();
        }
    }
}

pub struct InstallActions<'a> {
    pub verify: &'a dyn Fn() -> Result<(), &'static str>,
    pub authorize: &'a dyn Fn() -> Result<InstallTicket, &'static str>,
}

pub fn prepare_installation(
    cancelled: &AtomicBool,
    actions: &InstallActions<'_>,
) -> Result<InstallTicket, &'static str> {
    if cancelled.load(Ordering::Acquire) {
        return Err("cancelled");
    }
    (actions.verify)()?;
    if cancelled.load(Ordering::Acquire) {
        return Err("cancelled");
    }
    let ticket = (actions.authorize)()?;
    if cancelled.load(Ordering::Acquire) {
        return Err("cancelled");
    }
    ticket.ensure_ready()?;
    Ok(ticket)
}
