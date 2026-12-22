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

//! Desktop updater. State belongs to the existing native event loop.
//! Platform adapters handle installation after package integrity verification.

#[path = "install_control.rs"]
mod install_control;
#[path = "package_cache.rs"]
mod package_cache;
#[path = "update_log.rs"]
mod update_log;
#[path = "release_history.rs"]
mod release_history;
#[path = "update_source.rs"]
pub(crate) mod update_source;
#[path = "update_proxy.rs"]
mod update_proxy;
#[path = "update_download.rs"]
mod update_download;
#[cfg(test)]
#[path = "update_test_http.rs"]
mod test_http;
use update_download::{download_logged, verify_package};
#[cfg(test)]
use update_download::{available_space, download, parse_content_range, receive_package};
pub use crate::update_metadata::AvailableUpdate;
use crate::update_metadata::{allowed_url, current_version, Candidate};
#[cfg(test)]
use crate::update_metadata::{parse_manifest, Package, MANIFEST_LIMIT};
#[cfg(test)]
pub use crate::update_support::bridge_supported;
pub use crate::update_support::initialization_script;
#[cfg(test)]
use crate::update_support::build_product_version;
use crate::update_support::{
    load_persisted_check, log_directory_command, product_version_string, save_persisted_check,
    UpdateError,
};
use install_control::{
    authorize_installer, prepare_installation, InstallActions, InstallTicket,
};
use package_cache::CachedPackage;
use release_history::{HistorySnapshot, Release};
#[cfg(test)]
use semver::Version;
use serde::Serialize;
use sha2::{Digest, Sha256};
#[cfg(test)]
use std::fs;
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};
use update_log::UpdateLog;
use crate::update_trust;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

const DEFAULT_MANIFEST_URL: &str =
    match option_env!("MSINSIGHT_UPDATE_MANIFEST_URL") {
        Some(value) => value,
        None => "https://raw.gitcode.com/vincent_wu1/msinsight/raw/release-meta/update-meta.json",
    };

#[derive(Clone, Copy, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Idle,
    Checking,
    Disabled,
    Current,
    Available,
    Downloading,
    Cancelling,
    Downloaded,
    Preparing,
    CancellingInstall,
    Installing,
    Error,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    installation_supported: bool,
    task_id: Option<String>,
    stage: Stage,
    candidate: Option<Candidate>,
    received: u64,
    total: Option<u64>,
    message: Option<String>,
    error_stage: Option<&'static str>,
    source: &'static str,
    history: HistorySnapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    action_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_checked_at: Option<u64>,
}

pub struct CheckContext {
    source: String,
    resolved: update_source::ResolvedManifest,
    client: ureq::Agent,
}

pub enum WorkerEvent {
    Checked(Result<Option<AvailableUpdate>, &'static str>),
    CheckResolved { update: Option<AvailableUpdate>, context: Arc<CheckContext> },
    Progress { received: u64, total: Option<u64> },
    Downloaded(Result<Option<CachedPackage>, &'static str>),
    InstallerStarted(Result<InstallTicket, &'static str>),
    HistoryLoaded {
        request: String,
        source: String,
        result: Result<Option<Vec<Release>>, &'static str>,
    },
}

#[allow(dead_code)]
pub enum AppEvent {
    FileDrop(PathBuf),
    #[cfg(feature = "default")]
    SaveReport(crate::report_save::Request),
    #[cfg(target_os = "macos")]
    OpenCitation(String),
    UpdateRequest(Request),
    UpdateWorker(WorkerEvent),
}

pub type Sender = Arc<dyn Fn(WorkerEvent) + Send + Sync>;

pub enum Request {
    Check { #[allow(dead_code)] version: String, startup: bool },
    Start,
    StartWithToken(String),
    Cancel,
    State,
    Logs,
    History { refresh: bool },
}

impl Request {
    pub fn parse(message: &str) -> Option<Self> {
        match message {
            "updater|start" => Some(Self::Start),
            "updater|cancel" => Some(Self::Cancel),
            "updater|state" => Some(Self::State),
            "updater|logs" => Some(Self::Logs),
            "updater|history" => Some(Self::History { refresh: false }),
            "updater|history|refresh" => Some(Self::History { refresh: true }),
            _ => {
                let parts: Vec<_> = message.split('|').collect();
                match parts.as_slice() {
                    ["updater", "start_token", token] if !token.is_empty() => {
                        Some(Self::StartWithToken((*token).to_owned()))
                    }
                    ["updater", "check", version, source]
                        if version.len() <= 128
                            && matches!(*source, "startup" | "manual") =>
                    {
                        Some(Self::Check {
                            version: (*version).to_owned(),
                            startup: *source == "startup",
                        })
                    }
                    _ => None,
                }
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum CandidateAuth {
    Invalid,
    Authorized { token: Option<String> },
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum CheckFlight {
    Idle { last_request_id: Option<String> },
    InFlight { request_id: String, had_downloaded: bool },
}

impl CheckFlight {
    fn request_id(&self) -> Option<&str> {
        match self {
            Self::Idle { last_request_id } => last_request_id.as_deref(),
            Self::InFlight { request_id, .. } => Some(request_id.as_str()),
        }
    }

    #[cfg(test)]
    fn had_downloaded(&self) -> bool {
        matches!(self, Self::InFlight { had_downloaded: true, .. })
    }

    fn finish(&mut self) -> bool {
        match std::mem::replace(self, Self::Idle { last_request_id: None }) {
            Self::Idle { last_request_id } => {
                *self = Self::Idle { last_request_id };
                false
            }
            Self::InFlight { request_id, had_downloaded } => {
                *self = Self::Idle { last_request_id: Some(request_id) };
                had_downloaded
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum InstallCoordination {
    Idle,
    Coordinating,
}

pub struct Updater {
    snapshot: Snapshot,
    cache_dir: PathBuf,
    update: Option<AvailableUpdate>,
    downloaded: Option<CachedPackage>,
    cancellation: Option<Arc<AtomicBool>>,
    checked_once: bool,
    check_flight: CheckFlight,
    cache_check_lock: Option<std::fs::File>,
    #[cfg(unix)]
    backend_pid: u32,
    install_coordination: InstallCoordination,
    current: String,
    log: UpdateLog,
    history_request: Option<String>,
    history_source: String,
    history_pending_from_check: bool,
    last_check: Option<Arc<CheckContext>>,
    candidate_auth: CandidateAuth,
}

fn random_identifier(prefix: &str) -> Option<String> {
    let mut random = [0; 16];
    getrandom::fill(&mut random).ok()?;
    Some(format!("{prefix}-{}", random.iter().map(|b| format!("{b:02x}")).collect::<String>()))
}

fn identifier(prefix: &str) -> String {
    if let Some(id) = random_identifier(prefix) { return id; }
    format!(
        "{prefix}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    )
}

impl Updater {
    pub fn new(cache_dir: PathBuf) -> Self {
        let log = UpdateLog::new(&cache_dir);
        log.record("updater_initialized", serde_json::json!({"os":std::env::consts::OS,"arch":std::env::consts::ARCH}));
        let current_version_str = product_version_string().unwrap_or_default();
        let mut initial_candidate = None;
        let mut initial_stage = Stage::Idle;
        let mut last_checked_at = None;
        let mut candidate_valid = true;
        let mut action_token = None;
        let mut initial_update = None;
        let mut initial_downloaded = None;
        let mut received = 0;
        let mut total = None;

        let directory = cache_dir.join("update");

        if !cache_dir.as_os_str().is_empty() {
            let persisted = load_persisted_check(&directory);
            // After a check has started, a missing record is not evidence that the bytes are obsolete.
            let legacy_orphans = persisted.is_none() && matches!(directory.join("last_check.lock").try_exists(), Ok(false));
            if let Some(persisted) = persisted.filter(|p| p.source_key == cache_source_key()) {
                last_checked_at = Some(persisted.last_checked_at);
                if let Some(cand) = persisted.candidate {
                    let is_newer = match (
                        current_version(&cand.version),
                        current_version(&current_version_str),
                    ) {
                        (Some(target), Some(curr)) => target.cmp_precedence(&curr).is_gt(),
                        _ => false,
                    };
                    if is_newer {
                        initial_candidate = Some(cand.clone());
                        candidate_valid = true;
                        let valid_update = persisted.update.filter(|u| {
                            u.candidate.version == cand.version
                                && allowed_url(&u.package.url)
                                && u.package.size_bytes.is_some_and(|s| s > 0)
                                && u.package.cache_extension().is_ok()
                                && u.package.sha256.as_deref().is_some_and(|sha| {
                                    sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit())
                                })
                        });
                        initial_update = valid_update;

                        if let Some(update) = &initial_update {
                            if let Some(name) = update.package.cache_file_name() {
                                let path = directory.join(name);
                                if let Ok(meta) = std::fs::metadata(&path) {
                                    if meta.is_file() && Some(meta.len()) == update.package.size_bytes {
                                        initial_downloaded = CachedPackage::open(path).ok();
                                    } else if let Ok(Some(lock)) = package_cache::PackageCacheLock::try_acquire(&path) {
                                        // A different downloader may have published a good file since the first stat.
                                        if std::fs::metadata(&path).is_ok_and(|m| m.is_file() && Some(m.len()) != update.package.size_bytes) {
                                            lock.remove_unused(&path);
                                        }
                                    }
                                }
                            }
                        }

                        if initial_downloaded.is_some() {
                            initial_stage = Stage::Downloaded;
                            let size = initial_update
                                .as_ref()
                                .and_then(|u| u.package.size_bytes)
                                .unwrap_or(0);
                            received = size;
                            total = Some(size);
                        } else if initial_update.is_some() {
                            initial_stage = Stage::Available;
                        } else {
                            initial_candidate = None;
                            candidate_valid = false;
                        }
                        if initial_update.is_some() {
                            action_token = random_identifier("token");
                            candidate_valid = action_token.is_some();
                        }
                    }
                }
            }
            if legacy_orphans {
                package_cache::cleanup(&directory);
            }
        }
        Self {
            snapshot: Snapshot {
                installation_supported: install_control::installation_supported(
                ),
                task_id: None,
                stage: initial_stage,
                candidate: initial_candidate,
                received,
                total,
                message: None,
                error_stage: None,
                source: "startup",
                history: HistorySnapshot { stage: "idle", ..Default::default() },
                action_token: action_token.clone(),
                last_checked_at,
            },
            cache_dir,
            update: initial_update,
            downloaded: initial_downloaded,
            cancellation: None,
            checked_once: false,
            check_flight: CheckFlight::Idle { last_request_id: None },
            #[cfg(unix)]
            backend_pid: 0,
            cache_check_lock: None,
            install_coordination: InstallCoordination::Idle,
            // The build already generates this product version for the frontend.
            current: current_version_str,
            log,
            history_request: None,
            history_source: String::new(),
            history_pending_from_check: false,
            last_check: None,
            candidate_auth: if candidate_valid {
                CandidateAuth::Authorized { token: action_token }
            } else {
                CandidateAuth::Invalid
            },
        }
    }
    #[cfg(unix)]
    pub fn configure_backend(&mut self, backend_pid: u32) {
        self.backend_pid = backend_pid;
    }
    #[cfg_attr(test, allow(dead_code))]
    pub fn installation_pending(&self) -> bool {
        matches!(self.snapshot.stage, Stage::Preparing | Stage::Installing)
            || self.is_coordinating()
    }
    fn is_coordinating(&self) -> bool {
        matches!(self.install_coordination, InstallCoordination::Coordinating)
    }
    fn is_candidate_valid(&self) -> bool {
        matches!(self.candidate_auth, CandidateAuth::Authorized { .. })
    }
    fn action_token(&self) -> Option<&str> {
        match &self.candidate_auth {
            CandidateAuth::Authorized { token } => token.as_deref(),
            CandidateAuth::Invalid => None,
        }
    }
    fn invalidate_candidate(&mut self) {
        self.candidate_auth = CandidateAuth::Invalid;
        self.snapshot.action_token = None;
    }
    fn authorize_candidate_with_fresh_token(&mut self) {
        let Some(token) = random_identifier("token") else { self.invalidate_candidate(); return; };
        self.candidate_auth = CandidateAuth::Authorized { token: Some(token.clone()) };
        self.snapshot.action_token = Some(token);
    }
    fn consume_action_token(&mut self) {
        if let CandidateAuth::Authorized { token } = &mut self.candidate_auth {
            *token = None;
        }
        self.snapshot.action_token = None;
    }
    pub fn json(&self) -> String {
        let mut value = serde_json::to_value(&self.snapshot).unwrap_or_else(
            |_| serde_json::json!({"stage":"error","message":"state"}),
        );
        value["logsAvailable"] = serde_json::json!(self.log.available());
        serde_json::to_string(&value).unwrap_or_else(|_| {
            r#"{"stage":"error","candidate":null,"message":"state","errorStage":"check"}"#.into()
        })
    }
    pub fn state_script(&self) -> String {
        format!(
            "window.dispatchEvent(new CustomEvent('msinsight:update', {{detail:{}}}));",
            self.json(),
        )
    }
    fn busy(&self) -> bool {
        matches!(
            self.snapshot.stage,
            Stage::Checking
                | Stage::Downloading
                | Stage::Cancelling
                | Stage::Preparing
                | Stage::CancellingInstall
                | Stage::Installing
        )
    }
    fn error(&mut self, stage: &'static str, error: UpdateError) {
        let code = error.as_code();
        self.log.record("update_blocked", serde_json::json!({"taskId":self.snapshot.task_id,"phase":stage,"reason":code,"outcome":"blocked"}));
        self.snapshot.stage = Stage::Error;
        self.snapshot.error_stage = Some(stage);
        self.snapshot.message = Some(code.to_owned());
    }
    fn discard_downloaded(&mut self) {
        if let Some(cached) = self.downloaded.take() {
            let path = cached.path.clone();
            drop(cached);
            if path.parent() == Some(self.cache_dir.join("update").as_path()) {
                package_cache::remove_unused(&path);
            }
        }
    }
    fn prune_confirmed_cache(&self) {
        if self.cache_dir.as_os_str().is_empty() { return; }
        let directory = self.cache_dir.join("update");
        let retain = self.update.as_ref().and_then(|u| u.package.cache_file_name()).map(|name| directory.join(name));
        let removed = package_cache::prune_after_check(&directory, retain.as_deref());
        self.log.record("cache_cleanup", serde_json::json!({"outcome":"attempted",
            "reason":if removed > 0 { "unused_files_removed" } else { "no_files_removed" }}));
    }
    fn refresh_action_token(&mut self) {
        if self.update.is_some() && self.is_candidate_valid() {
            self.authorize_candidate_with_fresh_token();
        } else {
            self.invalidate_candidate();
        }
    }
    fn persist_last_check(&mut self) {
        if self.cache_dir.as_os_str().is_empty() {
            return;
        }
        if let Err(error) = save_persisted_check(
            &self.cache_dir.join("update"),
            cache_source_key(),
            self.snapshot.last_checked_at.unwrap_or_default(),
            self.snapshot.candidate.clone(),
            self.update.clone(),
        ) {
            tracing::warn!(target: "msinsight_platform", event = "cache_check_write", %error);
            self.invalidate_candidate();
            self.error("check", UpdateError::from_code("cache_check_write"));
        }
    }
    fn lock_install_authorization(&self) -> Result<Option<std::fs::File>, &'static str> {
        if self.cache_dir.as_os_str().is_empty() { return Ok(None); }
        let directory = self.cache_dir.join("update");
        let lock = std::fs::File::open(directory.join("last_check.lock")).map_err(|_| "cache_check_write")?;
        lock.try_lock_shared().map_err(|_| "cache_check_busy")?;
        let matches = load_persisted_check(&directory).filter(|p| p.source_key == cache_source_key())
            .and_then(|p| p.update).zip(self.update.as_ref())
            .is_some_and(|(cached, current)| cached.package.sha256 == current.package.sha256
                && cached.candidate.version == current.candidate.version);
        if !matches { return Err("cache_check_again"); }
        Ok(Some(lock))
    }

    pub(crate) fn validate_start_token(&self, token: Option<&str>) -> bool {
        match (self.action_token(), token) {
            (Some(expected), Some(provided)) => expected == provided,
            _ => false,
        }
    }
    pub fn request(&mut self, request: Request, sender: Sender) {
        match request {
            Request::State => {}
            Request::History { refresh } => {
                self.request_history(configured_source(), refresh, sender);
            }
            Request::Logs => {
                self.log.record(
                    "log_view_requested",
                    serde_json::json!({"taskId":self.snapshot.task_id}),
                );
                if self.log.available()
                    && log_directory_command(self.log.directory())
                        .spawn()
                        .is_err()
                {
                    self.log.mark_unavailable();
                }
            }
            Request::Check { version: _, startup } => {
                if self.busy() || (startup && self.checked_once) {
                    return;
                }
                self.invalidate_candidate();
                self.snapshot.task_id = None;
                let mut had_downloaded = self.downloaded.is_some();
                self.checked_once = true;
                self.snapshot.source =
                    if startup { "startup" } else { "manual" };
                let version = self.current.clone();
                if current_version(&version).is_none() {
                    self.error("check", UpdateError::Version);
                    return;
                }
                self.snapshot.message = None;
                self.snapshot.error_stage = None;
                let url = configured_source();
                if url.trim().is_empty() {
                    self.snapshot.candidate = None;
                    self.update = None;
                    self.discard_downloaded();
                    self.snapshot.received = 0;
                    self.snapshot.total = None;
                    self.snapshot.stage = Stage::Disabled;
                    self.log.record("check_disabled", serde_json::json!({"reason":"source_not_configured","outcome":"not_attempted"}));
                    return;
                }
                if !self.cache_dir.as_os_str().is_empty() {
                    match crate::update_support::begin_persisted_check(&self.cache_dir.join("update")) {
                        Ok((lock, previous)) => {
                            self.cache_check_lock = Some(lock);
                            // A different instance may already have invalidated this in-memory candidate.
                            had_downloaded &= previous.filter(|p| p.source_key == cache_source_key())
                                .and_then(|p| p.update).zip(self.update.as_ref())
                                .is_some_and(|(old, current)| old.package.sha256 == current.package.sha256
                                    && old.candidate.version == current.candidate.version);
                        }
                        Err(e) => {
                            let code = if e.kind() == std::io::ErrorKind::WouldBlock { "cache_check_busy" } else { "cache_check_write" };
                            self.error("check", UpdateError::from_code(code));
                            return;
                        }
                    }
                }
                self.snapshot.stage = Stage::Checking;
                let log = self.log.clone();
                let request_id = identifier("check");
                self.check_flight = CheckFlight::InFlight {
                    request_id: request_id.clone(),
                    had_downloaded,
                };
                thread::spawn(move || {
                    let started = Instant::now();
                    log.record("check_started", serde_json::json!({"requestId":request_id,"currentVersion":version,"phase":"check","proxy":update_proxy::proxy_diagnostics()}));
                    let result =
                        check_logged(&url, &version, Some(&log), &request_id);
                    let reason = match &result {
                        Ok((Some(_), _)) => "newer_compatible",
                        Ok((None, _)) => "no_newer_version",
                        Err(reason) => reason,
                    };
                    log.record("check_finished", serde_json::json!({"requestId":request_id,"reason":reason,
                        "outcome":if result.is_ok(){"completed"}else{"failed"},"elapsedMs":started.elapsed().as_millis() as u64}));
                    sender(match result {
                        Ok((update, context)) => WorkerEvent::CheckResolved { update, context },
                        Err(reason) => WorkerEvent::Checked(Err(reason)),
                    });
                });
            }
            Request::Start => {
                self.handle_start(None, &sender);
            }
            Request::StartWithToken(token) => {
                self.handle_start(Some(&token), &sender);
            }
            Request::Cancel => {
                if let Some(cancelled) = &self.cancellation {
                    cancelled.store(true, Ordering::Release);
                }
                self.log.record("cancellation_requested", serde_json::json!({"taskId":self.snapshot.task_id,"outcome":"requested"}));
                if matches!(self.snapshot.stage, Stage::Preparing)
                    && !self.is_coordinating()
                {
                    self.snapshot.stage = if self.downloaded.is_some() {
                        Stage::Downloaded
                    } else {
                        Stage::Available
                    };
                    self.refresh_action_token();
                } else if self.is_coordinating() {
                    self.snapshot.stage = Stage::CancellingInstall;
                } else if matches!(
                    self.snapshot.stage,
                    Stage::Downloading | Stage::Cancelling
                ) {
                    self.snapshot.stage = Stage::Cancelling;
                } else if self.snapshot.stage == Stage::Downloaded {
                    self.discard_downloaded();
                    self.snapshot.received = 0;
                    self.snapshot.total = None;
                    self.snapshot.task_id = None;
                    self.snapshot.stage = Stage::Available;
                    self.refresh_action_token();
                }
            }
        }
    }
    pub fn worker_event(&mut self, event: WorkerEvent, sender: Sender) -> bool {
        match event {
            WorkerEvent::HistoryLoaded { request, source, result } => {
                if self.history_request.as_deref() != Some(&request) {
                    return false;
                }
                self.history_request = None;
                if source != configured_source() {
                    self.history_source.clear();
                    self.snapshot.history = HistorySnapshot { stage: "idle", ..Default::default() };
                    return false;
                }
                self.snapshot.history = match result {
                    Ok(Some(releases)) => HistorySnapshot {
                        stage: if releases.is_empty() { "empty" } else { "ready" },
                        releases, message: None,
                    },
                    Ok(None) => HistorySnapshot { stage: "unavailable", ..Default::default() },
                    Err(message) => HistorySnapshot {
                        stage: "error",
                        message: Some(message),
                        releases: if source == self.history_source {
                            std::mem::take(&mut self.snapshot.history.releases)
                        } else {
                            Vec::new()
                        },
                    },
                };
            }
            WorkerEvent::CheckResolved { update, context } => {
                self.last_check = Some(context);
                self.handle_checked(Ok(update), sender);
            }
            WorkerEvent::Checked(result) => self.handle_checked(result, sender),
            WorkerEvent::Progress { received, total } => {
                if matches!(self.snapshot.stage, Stage::Downloading) {
                    self.snapshot.received = received;
                    self.snapshot.total = total;
                }
            }
            WorkerEvent::Downloaded(result) => {
                let cancelled = self
                    .cancellation
                    .take()
                    .is_some_and(|c| c.load(Ordering::Acquire));
                match result {
                    Ok(Some(path)) if !cancelled => {
                        self.downloaded = Some(path);
                        if !self.snapshot.installation_supported {
                            self.error("update", UpdateError::PlatformInstallationPending);
                        } else {
                            self.snapshot.stage = Stage::Downloaded;
                            self.authorize_candidate_with_fresh_token();
                        }
                    }
                    Ok(path) => {
                        if let Some(path) = path {
                            let file = path.path.clone();
                            drop(path);
                            package_cache::remove_unused(&file);
                        }
                        self.snapshot.stage = Stage::Available;
                        self.refresh_action_token();
                    }
                    Err(_) if cancelled => {
                        self.snapshot.stage = Stage::Available;
                        self.refresh_action_token();
                    }
                    Err(message) => {
                        self.refresh_action_token();
                        self.error("update", UpdateError::from_code(message));
                    }
                }
            }
            WorkerEvent::InstallerStarted(result) => {
                self.install_coordination = InstallCoordination::Idle;
                let cancelled = self
                    .cancellation
                    .take()
                    .is_some_and(|flag| flag.load(Ordering::Acquire));
                if (cancelled && !matches!(&result, Err("installer_mount")))
                    || matches!(&result, Err("cancelled"))
                {
                    self.snapshot.stage = if self.downloaded.is_some() {
                        Stage::Downloaded
                    } else {
                        Stage::Available
                    };
                    self.refresh_action_token();
                    self.snapshot.task_id = None;
                    return false;
                }
                match result {
                    Ok(mut ticket) => {
                        // Keep another instance from revoking/replacing this authorization between the read and commit.
                        let _authorization = match self.lock_install_authorization() {
                            Ok(lock) => lock,
                            Err(reason) => {
                                self.invalidate_candidate();
                                self.error("check", UpdateError::from_code(reason));
                                return false;
                            }
                        };
                        if ticket.commit().is_err() {
                            self.refresh_action_token();
                            self.error("update", UpdateError::Handoff);
                            return false;
                        }
                        self.snapshot.stage = Stage::Installing;
                        self.log.record("safe_exit_committed", serde_json::json!({"taskId":self.snapshot.task_id,"phase":"handoff","outcome":"completed"}));
                        return true;
                    }
                    Err(reason) => {
                        let err = match reason {
                            "write" => UpdateError::PrepareWrite,
                            _ => UpdateError::from_code(reason),
                        };
                        if err.invalidates_cached_package() {
                            self.discard_downloaded();
                        }
                        self.refresh_action_token();
                        self.error("update", err);
                    }
                }
            }
        }
        false
    }

    fn handle_checked(&mut self, result: Result<Option<AvailableUpdate>, &'static str>, sender: Sender) {
        let failure = result.as_ref().err().copied();
        {
            let _cache_guard = self.cache_check_lock.take();
            let had_downloaded = self.check_flight.finish();
            match result {
                Ok(Some(update)) => {
                    let same = self.update.as_ref().is_some_and(|previous| {
                        previous.package.sha256 == update.package.sha256
                            && previous.package.size_bytes == update.package.size_bytes
                            && previous.candidate.version == update.candidate.version
                    });
                    let preserve_downloaded = same
                        && self.downloaded.as_ref().is_some_and(|cached| cached.path.is_file())
                        && self.snapshot.installation_supported;
                    if !same {
                        self.discard_downloaded();
                        self.snapshot.received = 0;
                        self.snapshot.total = update.package.size_bytes;
                    }
                    self.snapshot.message = None;
                    self.snapshot.error_stage = None;
                    self.snapshot.candidate = Some(update.candidate.clone());
                    if preserve_downloaded {
                        self.snapshot.stage = Stage::Downloaded;
                        let size = update.package.size_bytes.unwrap_or(0);
                        self.snapshot.received = size;
                        self.snapshot.total = Some(size);
                    } else {
                        self.snapshot.stage = Stage::Available;
                    }
                    self.update = Some(update);
                    self.authorize_candidate_with_fresh_token();
                }
                Ok(None) => {
                    self.invalidate_candidate();
                    self.discard_downloaded();
                    self.update = None;
                    self.snapshot.candidate = None;
                    if had_downloaded {
                        self.error("check", UpdateError::ReleaseWithdrawn);
                    } else {
                        self.snapshot.stage = Stage::Current;
                    }
                }
                Err(message) => {
                    // Never restore a downloaded package after withdrawal or trust failures.
                    let restore_downloaded = had_downloaded
                        && matches!(message, "network" | "release_rate_limit")
                        && self.update.is_some()
                        && self.downloaded.as_ref().is_some_and(|cached| cached.path.is_file())
                        && self.snapshot.installation_supported;
                    if restore_downloaded {
                        self.snapshot.stage = Stage::Downloaded;
                        let size = self.update.as_ref().and_then(|u| u.package.size_bytes).unwrap_or(0);
                        self.snapshot.received = size;
                        self.snapshot.total = Some(size);
                        self.snapshot.message = None;
                        self.snapshot.error_stage = None;
                        self.authorize_candidate_with_fresh_token();
                        self.persist_last_check();
                    } else {
                        if matches!(
                            message,
                            "release_missing" | "release_auth" | "release_state"
                                | "metadata_signature" | "trust_unconfigured" | "validation_build"
                        ) {
                            self.discard_downloaded();
                            self.snapshot.candidate = None;
                            self.update = None;
                            self.persist_last_check();
                            self.prune_confirmed_cache();
                        }
                        self.invalidate_candidate();
                        self.error("check", UpdateError::from_code(message));
                    }
                }
            }
            if failure.is_none() {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs();
                self.snapshot.last_checked_at = Some(now);
                self.persist_last_check();
                self.prune_confirmed_cache();
            }
        } // Release last_check.lock before scheduling independent history work.
        let pending = std::mem::take(&mut self.history_pending_from_check);
        if !pending && (failure.is_some() || self.snapshot.source != "manual") {
            return;
        }
        let source = configured_source();
        if let Some(context) = self.cached_check(&source) {
            self.start_history(source, Some(context), sender);
        } else if pending {
            if source != self.history_source {
                self.snapshot.history.releases.clear();
            }
            if self.snapshot.history.releases.is_empty() {
                self.snapshot.history.stage = "error";
                self.snapshot.history.message = Some(failure.unwrap_or("source"));
            } else {
                self.snapshot.history.stage = "ready";
            }
        }
    }

    fn cached_check(&self, source: &str) -> Option<Arc<CheckContext>> {
        self.last_check.as_ref().filter(|context| context.source == source).cloned()
    }

    fn request_history(&mut self, source: String, refresh: bool, sender: Sender) {
        if source.is_empty() || !allowed_url(&source) {
            self.history_request = None;
            self.history_pending_from_check = false;
            self.history_source.clear();
            self.snapshot.history = HistorySnapshot {
                stage: if source.is_empty() { "disabled" } else { "error" },
                message: (!source.is_empty()).then_some("source"),
                releases: Vec::new(),
            };
            return;
        }
        if !refresh && source == self.history_source
            && matches!(self.snapshot.history.stage, "loading" | "ready" | "empty" | "unavailable")
        {
            return;
        }
        if !refresh && self.snapshot.stage == Stage::Checking {
            self.begin_history(&source);
            self.history_pending_from_check = true;
            return;
        }
        let cached = if refresh { None } else { self.cached_check(&source) };
        self.start_history(source, cached, sender);
    }

    fn begin_history(&mut self, source: &str) {
        if source != self.history_source {
            self.snapshot.history.releases.clear();
            self.history_source = source.to_owned();
        }
        self.history_request = None;
        self.snapshot.history.stage = "loading";
        self.snapshot.history.message = None;
    }

    fn start_history(&mut self, source: String, cached: Option<Arc<CheckContext>>, sender: Sender) {
        self.begin_history(&source);
        self.history_pending_from_check = false;
        let request = identifier("history");
        self.history_request = Some(request.clone());
        let log = self.log.clone();
        thread::spawn(move || {
            let started = Instant::now();
            let deadline = started + Duration::from_secs(30);
            log.record("history_started", serde_json::json!({"requestId":request,"phase":"history"}));
            let context = match cached {
                Some(context) => Ok(context),
                None => CheckContext::fetch(&source, Some(&log), &request),
            };
            let result = context.and_then(|context| {
                release_history::load_history_with_resolved(
                    context.resolved.manifest_url.as_str(),
                    &context.resolved.bytes,
                    &mut |url| fetch_metadata_before(&context.client, url, deadline, Some(&log), &request),
                )
            });
            log.record("history_finished", serde_json::json!({
                "requestId":request,"phase":"history","outcome":if result.is_ok() {"completed"} else {"failed"},
                "reason":result.as_ref().err().copied(),"releaseCount":result.as_ref().ok().and_then(|r| r.as_ref()).map(Vec::len),
                "elapsedMs":started.elapsed().as_millis() as u64,
            }));
            sender(WorkerEvent::HistoryLoaded { request, source, result });
        });
    }
    fn handle_start(&mut self, token: Option<&str>, sender: &Sender) {
        if self.busy() || self.update.is_none() || !self.is_candidate_valid() {
            return;
        }
        #[cfg(not(test))]
        {
            if !self.validate_start_token(token) {
                self.log.record(
                    "unauthorized_start_rejected",
                    serde_json::json!({"reason": "invalid_or_missing_action_token"}),
                );
                return;
            }
        }
        #[cfg(test)]
        {
            if let Some(expected) = self.action_token() {
                if let Some(provided) = token {
                    if provided != expected {
                        return;
                    }
                }
            }
        }
        self.consume_action_token();
        if !self.snapshot.installation_supported {
            self.refresh_action_token();
            self.error("update", UpdateError::PlatformInstallationPending);
            return;
        }
        if self.update.as_ref().is_some_and(|update| {
            !update.package.installable()
        }) {
            self.refresh_action_token();
            self.error("update", UpdateError::InstallerProtocol);
            return;
        }
        let retrying_after_error = self.snapshot.error_stage.is_some();
        if retrying_after_error || self.snapshot.task_id.is_none() {
            self.snapshot.task_id = Some(identifier("update"));
        }
        self.snapshot.message = None;
        self.snapshot.error_stage = None;
        self.log.record(
            "update_requested",
            serde_json::json!({
                "taskId": self.snapshot.task_id,
                "requestId": self.check_flight.request_id(),
                "currentVersion": self.current,
                "targetVersion": self.snapshot.candidate.as_ref().map(|c| &c.version),
            }),
        );
        if self.downloaded.clone().is_some_and(|path| path.is_file()) {
            self.start_installer(sender.clone());
            return;
        }
        self.discard_downloaded();
        let package = self.update.as_ref().unwrap().package.clone();
        let directory = self.cache_dir.join("update");
        let cancelled = Arc::new(AtomicBool::new(false));
        self.cancellation = Some(cancelled.clone());
        self.snapshot.stage = Stage::Downloading;
        self.snapshot.received = 0;
        self.snapshot.total = package.size_bytes;
        let log = self.log.clone();
        let task = self.snapshot.task_id.clone().unwrap_or_default();
        let worker_sender = sender.clone();
        thread::spawn(move || {
            let result = download_logged(
                &package,
                &directory,
                &cancelled,
                &worker_sender,
                Some(&log),
                &task,
            );
            worker_sender(WorkerEvent::Downloaded(result));
        });
    }

    fn start_installer(&mut self, sender: Sender) {
        if !self.snapshot.installation_supported {
            self.refresh_action_token();
            self.error("update", UpdateError::PlatformInstallationPending);
            return;
        }
        if self.snapshot.task_id.is_none() {
            self.snapshot.task_id = Some(identifier("update"));
        }
        self.cancellation = Some(Arc::new(AtomicBool::new(false)));
        self.snapshot.stage = Stage::Preparing;
        self.coordinate_install(sender);
    }
    fn coordinate_install(&mut self, sender: Sender) {
        let Some(path) = self.downloaded.clone() else {
            self.refresh_action_token();
            self.error("update", UpdateError::Installer);
            return;
        };
        let Some(update) = self.update.as_ref() else {
            self.refresh_action_token();
            self.error("update", UpdateError::Package);
            return;
        };
        if !update.package.installable() {
            self.refresh_action_token();
            self.error("update", UpdateError::InstallerProtocol);
            return;
        }
        let package = update.package.clone();
        #[cfg(unix)]
        let metadata = update.metadata.clone();
        let version = update.candidate.version.clone();
        let directory = self.cache_dir.join("update");
        let log = self.log.clone();
        let task = self.snapshot.task_id.clone().unwrap_or_default();
        let cancelled = self
            .cancellation
            .clone()
            .unwrap_or_else(|| Arc::new(AtomicBool::new(false)));
        self.install_coordination = InstallCoordination::Coordinating;
        #[cfg(unix)]
        let backend_pid = self.backend_pid;
        thread::spawn(move || {
            let started = Instant::now();
            let actions = InstallActions {
                verify: &|| {
                    verify_package(
                        &path,
                        &package,
                        &cancelled,
                        Some(&log),
                        &task,
                    )
                },
                authorize: &|| {
                    log.record("authorization_requested",serde_json::json!({"taskId":task,"phase":"authorization","outcome":"requested"}));
                    #[cfg(windows)]
                    {
                        authorize_installer(
                            &path,
                            &directory,
                            log.directory(),
                            &version,
                            &task,
                            &cancelled,
                            &package,
                        )
                    }
                    #[cfg(unix)]
                    {
                        authorize_installer(
                            &path,
                            &directory,
                            log.directory(),
                            &version,
                            &task,
                            &cancelled,
                            backend_pid,
                            &metadata,
                            &package,
                        )
                    }
                },
            };
            let result = prepare_installation(&cancelled, &actions);
            log.record("installation_preparation_finished",serde_json::json!({"taskId":task,
                "reason":result.as_ref().err().copied(),"elapsedMs":started.elapsed().as_millis() as u64,
                "outcome":if result.is_ok(){"ready_for_handoff"}else{"blocked"}}));
            sender(WorkerEvent::InstallerStarted(result));
        });
    }
}

/// HTTPS redirect budget shared by metadata, history and package downloads.
/// Release CDNs answer with redirects; `https_only` forbids a downgrade on
/// every hop, and content authenticity rests on the trusted source plus the
/// SHA-256 digest chain.
pub(crate) const HTTPS_REDIRECT_LIMIT: u32 = 5;

fn agent(total: Duration) -> ureq::Agent {
    agent_with_redirects(total, HTTPS_REDIRECT_LIMIT)
}

pub(super) fn cache_source_key() -> String {
    format!("{:x}", Sha256::digest(format!("{}:{}:{}", std::env::consts::OS, std::env::consts::ARCH, configured_source())))
}

fn configured_source() -> String {
    #[cfg(test)]
    if let Some(source) = tests::TEST_SOURCE.with(|source| source.borrow().clone()) {
        return source;
    }
    if DEFAULT_MANIFEST_URL.is_empty() || cfg!(test) || cfg!(debug_assertions) {
        if let Ok(env_url) = std::env::var("MSINSIGHT_UPDATE_MANIFEST_URL") {
            let trimmed = env_url.trim();
            if !trimmed.is_empty() {
                return trimmed.to_owned();
            }
        }
    }
    DEFAULT_MANIFEST_URL.trim().to_owned()
}

#[cfg(target_os = "linux")]
fn tls_provider() -> TlsProvider {
    TlsProvider::Rustls
}

#[cfg(not(target_os = "linux"))]
fn tls_provider() -> TlsProvider {
    TlsProvider::NativeTls
}

pub(crate) fn agent_with_redirects(total: Duration, redirects: u32) -> ureq::Agent {
    let mut builder = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(redirects)
        .timeout_global(Some(total))
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_per_read(Some(Duration::from_secs(15)))
        .tls_config(
            TlsConfig::builder()
                .provider(tls_provider())
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        );

    #[cfg(not(test))]
    {
        builder = builder.https_only(true);
    }

    if let Some(proxy) = update_proxy::resolve_proxy() {
        builder = builder.proxy(Some(proxy));
    }

    builder.build().into()
}

#[cfg(test)]
fn check(
    url: &str,
    current: &str,
) -> Result<Option<AvailableUpdate>, &'static str> {
    check_logged(url, current, None, "").map(|(update, _)| update)
}

impl CheckContext {
    fn fetch(source: &str, log: Option<&UpdateLog>, request: &str) -> Result<Arc<Self>, &'static str> {
        let client = agent_with_redirects(Duration::from_secs(30), HTTPS_REDIRECT_LIMIT);
        let resolved = update_source::resolve_and_fetch(source, &client, log, request)?;
        Ok(Arc::new(Self { source: source.to_owned(), resolved, client }))
    }
}

fn check_logged(
    url: &str,
    current: &str,
    log: Option<&UpdateLog>,
    request: &str,
) -> Result<(Option<AvailableUpdate>, Arc<CheckContext>), &'static str> {
    let current = current_version(current).ok_or("version")?;
    let context = CheckContext::fetch(url, log, request)?;
    let result = update_trust::resolve(context.resolved.bytes.clone(), &current)?;
    if let (Some(log), Some(update)) = (log, &result) {
        let mut record = serde_json::json!({
            "requestId": request,
            "targetVersion": update.candidate.version,
            "sizeBytes": update.package.size_bytes,
            "packageName": update.package.file_name,
            "skippedComponents": update.ignored_components,
            "reason": "components_not_executed",
        });
        if let Some(rel) = &context.resolved.release {
            if let Some(id_num) = rel.id.as_deref().and_then(|id| id.parse::<u64>().ok()) {
                record["releaseId"] = serde_json::json!(id_num);
            }
        }
        log.record("candidate_selected", record);
    }
    Ok((result, context))
}

#[cfg(test)]
fn fetch_metadata(
    client: &ureq::Agent,
    url: &str,
    log: Option<&UpdateLog>,
    request: &str,
) -> Result<Vec<u8>, &'static str> {
    fetch_metadata_before(
        client,
        url,
        std::time::Instant::now() + Duration::from_secs(30),
        log,
        request,
    )
}

fn fetch_metadata_before(
    client: &ureq::Agent,
    url: &str,
    deadline: std::time::Instant,
    log: Option<&UpdateLog>,
    request: &str,
) -> Result<Vec<u8>, &'static str> {
    let (bytes, _) = update_source::fetch_document_with_retry(
        client,
        url,
        crate::update_metadata::MANIFEST_LIMIT,
        false,
        log,
        request,
        deadline,
        HTTPS_REDIRECT_LIMIT,
    )?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;
    use std::{fs::OpenOptions, io::{Read, Write}, process::Command};
    use std::sync::atomic::AtomicUsize;

    const TARGET_PACKAGE_KEY: &str = if cfg!(windows) {
        "win"
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "macos-arm64"
    } else if cfg!(target_os = "macos") {
        "macos-x64"
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        "linux-arm64"
    } else {
        "linux-x64"
    };

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            let mut nonce = [0u8; 16];
            getrandom::fill(&mut nonce).unwrap();
            let suffix: String =
                nonce.iter().map(|byte| format!("{byte:02x}")).collect();
            let directory = std::env::temp_dir()
                .join(format!("msinsight-updater-test-{suffix}"));
            fs::create_dir(&directory).unwrap();
            Self(directory)
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn manifest() -> Value {
        if cfg!(windows) {
            json!({
                "version": "26.2.0",
                "channel": "stable",
                "publishedAt": "2026-10-26",
                "notes": "Release notes are text, not executable content.",
                "releaseUrl": "https://example.invalid/releases/26.2.0",
                "packages": {
                    TARGET_PACKAGE_KEY: {"url": "https://example.invalid/update.exe", "sizeBytes": 4096, "sha256": "0".repeat(64), "installerProtocol": 2}
                }
            })
        } else {
            let (os, format, file_name) = if cfg!(target_os = "macos") {
                ("macos", "dmg", "update.dmg")
            } else {
                ("linux", "zip", "update.zip")
            };
            let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
            json!({
                "schemaVersion": 1,
                "productId": "msinsight",
                "version": "26.2.0",
                "channel": "stable",
                "publishedAt": "2026-10-26",
                "notes": "Release notes are text, not executable content.",
                "releaseUrl": "https://example.invalid/releases/26.2.0",
                "packages": {
                    TARGET_PACKAGE_KEY: {
                        "url": format!("https://example.invalid/{file_name}"),
                        "sizeBytes": 4096,
                        "sha256": "0".repeat(64),
                        "installerProtocol": 2,
                        "os": os,
                        "arch": arch,
                        "format": format,
                        "fileName": file_name
                    }
                }
            })
        }
    }

    fn resolve(value: &Value) -> Result<Option<AvailableUpdate>, &'static str> {
        parse_manifest(
            &serde_json::to_vec(value).unwrap(),
            &Version::parse("7.0.0").unwrap(),
        )
    }

    fn available() -> AvailableUpdate {
        resolve(&manifest()).unwrap().unwrap()
    }

    fn sender() -> Sender {
        Arc::new(|_| panic!("This unit test must not start background work"))
    }

    fn snapshot(updater: &Updater) -> Value {
        serde_json::from_str(&updater.json()).unwrap()
    }

    #[test]
    fn parses_exact_update_commands_and_check_sources() {
        assert!(matches!(
            Request::parse("updater|state"),
            Some(Request::State)
        ));
        assert!(matches!(
            Request::parse("updater|start"),
            Some(Request::Start)
        ));
        assert!(matches!(
            Request::parse("updater|cancel"),
            Some(Request::Cancel)
        ));
        for source in ["startup", "manual"] {
            let command = format!("updater|check|7.0.RC1|{source}");
            assert!(matches!(
                Request::parse(&command),
                Some(Request::Check { version, startup })
                    if version == "7.0.RC1" && startup == (source == "startup")
            ));
        }
    }

    #[test]
    fn rejects_unknown_commands_extra_fields_and_oversized_versions() {
        for command in [
            "",
            "showLogInExplorer",
            "updater|install",
            "updater|start|extra",
            "updater|check|7.0.0",
            "updater|check|7.0.0|other",
            "updater|check|7.0.0|manual|extra",
        ] {
            assert!(Request::parse(command).is_none(), "{command}");
        }
        assert!(Request::parse(&format!(
            "updater|check|{}|manual",
            "1".repeat(129)
        ))
        .is_none());
        assert!(Request::parse(&format!(
            "updater|check|{}|manual",
            "1".repeat(128)
        ))
        .is_some());
    }

    #[test]
    fn normalizes_product_versions_without_lexicographic_comparison() {
        assert_eq!(current_version("  v7.0.2 "), Version::parse("7.0.2").ok());
        assert_eq!(
            current_version("7.0.RC2"),
            Version::parse("7.0.0-rc.2").ok()
        );
        assert!(
            current_version("7.0.RC10").unwrap()
                > current_version("7.0.RC2").unwrap()
        );
        assert!(
            current_version("7.0.0").unwrap()
                > current_version("7.0.RC10").unwrap()
        );
        assert!(
            current_version("7.0.10").unwrap()
                > current_version("7.0.2").unwrap()
        );
        for invalid in ["", "7", "7.0", "7.0.RCx", "7.0.RC-1", "latest"] {
            assert!(current_version(invalid).is_none(), "{invalid}");
        }
    }

    #[test]
    fn accepts_https_without_credentials_or_fragments_only() {
        assert!(allowed_url(
            "https://example.invalid/releases/update.exe?download=1"
        ));
        for invalid in [
            "http://example.invalid/a",
            "file:///tmp/a",
            "javascript:alert(1)",
            "https://user:password@example.invalid/a",
            "https://example.invalid/a#fragment",
            "",
        ] {
            assert!(!allowed_url(invalid), "{invalid}");
        }
    }

    #[test]
    fn resolves_release_metadata_and_the_native_package() {
        let update = available();
        assert_eq!(update.candidate.version, "26.2.0");
        assert_eq!(
            update.candidate.published_at.as_deref(),
            Some("2026-10-26")
        );
        assert_eq!(update.candidate.size_bytes, Some(4096));
        assert_eq!(update.package.url, manifest()["packages"][TARGET_PACKAGE_KEY]["url"].as_str().unwrap());
    }

    #[test]
    fn permits_optional_notes_size_channel_and_legacy_release_date() {
        let mut value = manifest();
        for key in ["notes", "channel", "publishedAt"] {
            value.as_object_mut().unwrap().remove(key);
        }
        value["releaseDate"] = json!("2026-10-25");
        value["packages"][TARGET_PACKAGE_KEY].as_object_mut().unwrap().remove("sizeBytes");
        let update = resolve(&value).unwrap().unwrap();
        assert!(update.candidate.notes.is_empty());
        assert_eq!(update.candidate.size_bytes, None);
        assert_eq!(
            update.candidate.published_at.as_deref(),
            Some("2026-10-25")
        );
    }

    #[test]
    fn filters_equal_and_older_versions_without_downgrading() {
        for version in ["7.0.0", "6.9.99"] {
            let mut value = manifest();
            value["version"] = json!(version);
            assert!(resolve(&value).unwrap().is_none());
        }
    }

    #[test]
    fn accepts_prerelease_versions_and_refuses_non_stable_channels() {
        let mut value = manifest();
        value["version"] = json!("26.2.0-rc.1");
        assert!(resolve(&value).unwrap().is_some());
        value = manifest();
        value["channel"] = json!("beta");
        assert!(matches!(resolve(&value), Err("release")));
    }

    #[test]
    fn refuses_invalid_or_oversized_metadata() {
        let current = Version::parse("7.0.0").unwrap();
        for bytes in [&b"not json"[..], &b"{}"[..]] {
            assert!(matches!(parse_manifest(bytes, &current), Err("manifest")));
        }
        assert!(matches!(
            parse_manifest(&vec![b' '; MANIFEST_LIMIT as usize + 1], &current),
            Err("manifest")
        ));
        let mut at_limit = serde_json::to_vec(&manifest()).unwrap();
        at_limit.resize(MANIFEST_LIMIT as usize, b' ');
        assert!(parse_manifest(&at_limit, &current).unwrap().is_some());
        for key in ["version", "packages"] {
            let mut value = manifest();
            value.as_object_mut().unwrap().remove(key);
            assert!(matches!(resolve(&value), Err("manifest")));
        }
        let mut value = manifest();
        value["version"] = json!("26.2.RC1");
        assert!(resolve(&value).unwrap().is_some());
        value["version"] = json!("26.2.RC");
        assert!(matches!(resolve(&value), Err("manifest")));
    }

    #[test]
    fn does_not_substitute_another_platform_package() {
        let mut value = manifest();
        let other_platform = if cfg!(target_os = "macos") { "win" } else { "mac" };
        value["packages"] =
            json!({other_platform: {"url": "https://example.invalid/app.dmg"}});
        assert!(matches!(resolve(&value), Err("package")));
    }

    #[test]
    fn rejects_insecure_packages_and_discards_insecure_release_links() {
        let mut value = manifest();
        value["packages"][TARGET_PACKAGE_KEY]["url"] =
            json!("http://example.invalid/update.exe");
        assert!(matches!(resolve(&value), Err("source")));
        value = manifest();
        value["releaseUrl"] = json!("javascript:alert(1)");
        value["packages"][TARGET_PACKAGE_KEY]["sizeBytes"] = json!(0);
        let update = resolve(&value).unwrap().unwrap();
        assert_eq!(update.candidate.release_url, None);
        assert_eq!(update.package.size_bytes, None);
    }

    #[test]
    fn fails_fast_before_network_for_invalid_source_or_current_version() {
        assert!(matches!(
            check("http://example.invalid/manifest", "7.0.0"),
            Err("source")
        ));
        assert!(matches!(
            check("https://example.invalid/manifest", "invalid"),
            Err("version")
        ));
    }

    #[test]
    fn serializes_the_frontend_snapshot_with_camel_case_fields() {
        let updater = Updater::new(PathBuf::new());
        assert_eq!(
            snapshot(&updater),
            json!({
                "stage": "idle", "candidate": null, "received": 0, "total": null, "taskId": null, "logsAvailable": false,
                "message": null, "errorStage": null, "source": "startup", "installationSupported": true,
                "history": {"stage":"idle","releases":[],"message":null}
            })
        );
    }

    #[test]
    fn busy_requests_do_not_spawn_duplicate_background_work() {
        let mut updater = Updater::new(PathBuf::new());
        for stage in [
            Stage::Checking,
            Stage::Downloading,
            Stage::Cancelling,
            Stage::Installing,
        ] {
            updater.snapshot.stage = stage;
            let before = updater.json();
            updater.request(
                Request::Check { version: "7.0.0".into(), startup: false },
                sender(),
            );
            updater.request(Request::Start, sender());
            assert_eq!(updater.json(), before);
        }
        updater.snapshot.stage = Stage::Idle;
        updater.checked_once = true;
        updater.request(
            Request::Check { version: "7.0.0".into(), startup: true },
            sender(),
        );
        updater.request(Request::Start, sender());
        assert!(matches!(updater.snapshot.stage, Stage::Idle));
    }

    #[test]
    fn checked_results_update_or_clear_candidates_without_launching_installers()
    {
        let directory = TestDirectory::new();
        let file = directory.0.join("inert-cache");
        fs::write(&file, b"inert").unwrap();
        let mut updater = Updater::new(PathBuf::new());
        assert!(!updater.worker_event(
            WorkerEvent::Checked(Ok(Some(available()))),
            sender()
        ));
        assert_eq!(snapshot(&updater)["stage"], "available");
        assert_eq!(snapshot(&updater)["candidate"]["version"], "26.2.0");
        updater.downloaded = Some(CachedPackage::open(file).unwrap());
        updater.worker_event(
            WorkerEvent::Checked(Ok(Some(available()))),
            sender(),
        );
        assert!(updater.downloaded.is_some());
        let mut rotated = available();
        rotated.package.url = "https://example.invalid/new-package.exe".into();
        updater.worker_event(WorkerEvent::Checked(Ok(Some(rotated))), sender());
        assert!(updater.downloaded.is_some());
        let mut changed = available();
        changed.package.sha256 = Some("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff".into());
        updater.worker_event(WorkerEvent::Checked(Ok(Some(changed))), sender());
        assert!(updater.downloaded.is_none());
        updater.worker_event(WorkerEvent::Checked(Ok(None)), sender());
        assert_eq!(snapshot(&updater)["stage"], "current");
        assert!(updater.update.is_none());
        assert!(updater.snapshot.candidate.is_none());
    }

    #[test]
    fn check_errors_preserve_known_candidate_and_report_the_check_stage() {
        let mut updater = Updater::new(PathBuf::new());
        updater.worker_event(
            WorkerEvent::Checked(Ok(Some(available()))),
            sender(),
        );
        updater.worker_event(WorkerEvent::Checked(Err("network")), sender());
        assert_eq!(snapshot(&updater)["stage"], "error");
        assert_eq!(snapshot(&updater)["errorStage"], "check");
        assert!(updater.update.is_some());
        assert!(updater.snapshot.candidate.is_some());
    }

    #[test]
    fn progress_only_applies_while_downloading() {
        let mut updater = Updater::new(PathBuf::new());
        updater.worker_event(
            WorkerEvent::Progress { received: 12, total: Some(24) },
            sender(),
        );
        assert_eq!(updater.snapshot.received, 0);
        updater.snapshot.stage = Stage::Downloading;
        updater.worker_event(
            WorkerEvent::Progress { received: 12, total: Some(24) },
            sender(),
        );
        assert_eq!(updater.snapshot.received, 12);
        assert_eq!(updater.snapshot.total, Some(24));
        updater.snapshot.stage = Stage::Cancelling;
        updater.worker_event(
            WorkerEvent::Progress { received: 24, total: Some(24) },
            sender(),
        );
        assert_eq!(updater.snapshot.received, 12);
    }

    #[test]
    fn cancellation_sets_the_flag_and_discards_a_racing_completed_download() {
        let directory = TestDirectory::new();
        let path = directory.0.join(format!("package-{}.exe", "c".repeat(32)));
        fs::write(&path, b"unit test bytes").unwrap();
        let mut updater = Updater::new(directory.0.clone());
        let cancelled = Arc::new(AtomicBool::new(false));
        updater.snapshot.stage = Stage::Downloading;
        updater.cancellation = Some(cancelled.clone());
        updater.request(Request::Cancel, sender());
        assert!(cancelled.load(Ordering::Acquire));
        assert_eq!(snapshot(&updater)["stage"], "cancelling");
        assert!(!updater.worker_event(
            WorkerEvent::Downloaded(Ok(Some(
                CachedPackage::open(path.clone()).unwrap()
            ))),
            sender()
        ));
        assert!(!path.exists());
        assert_eq!(snapshot(&updater)["stage"], "available");
        assert!(updater.cancellation.is_none());
    }

    #[test]
    fn cancelled_network_error_returns_to_available_instead_of_error() {
        let mut updater = Updater::new(PathBuf::new());
        updater.snapshot.stage = Stage::Cancelling;
        updater.cancellation = Some(Arc::new(AtomicBool::new(true)));
        updater.worker_event(WorkerEvent::Downloaded(Err("network")), sender());
        assert_eq!(snapshot(&updater)["stage"], "available");
    }

    #[test]
    fn download_errors_do_not_request_application_exit() {
        let mut updater = Updater::new(PathBuf::new());
        assert!(!updater
            .worker_event(WorkerEvent::Downloaded(Err("write")), sender()));
        assert_eq!(snapshot(&updater)["stage"], "error");
        assert_eq!(snapshot(&updater)["message"], "write");
        assert_eq!(snapshot(&updater)["errorStage"], "update");
    }

    #[test]
    fn installer_result_is_an_exit_request_not_an_install_success_state() {
        let mut updater = Updater::new(PathBuf::new());
        updater.snapshot.stage = Stage::Installing;
        assert!(!updater.worker_event(
            WorkerEvent::InstallerStarted(Err("authorization")),
            sender()
        ));
        assert_eq!(snapshot(&updater)["message"], "authorization");
        let directory = TestDirectory::new();
        let ticket =
            InstallTicket::reserve(directory.0.join("confirmed.commit"))
                .unwrap();
        assert!(updater
            .worker_event(WorkerEvent::InstallerStarted(Ok(ticket)), sender()));
        assert_ne!(snapshot(&updater)["stage"], "succeeded");
    }

    #[test]
    fn already_cancelled_download_never_connects_or_creates_a_partial_file() {
        let directory = TestDirectory::new();
        let events = Arc::new(AtomicUsize::new(0));
        let count = events.clone();
        let send: Sender = Arc::new(move |_| {
            count.fetch_add(1, Ordering::Relaxed);
        });
        let package = Package {
            url: "https://example.invalid/never-requested".into(),
            ..Package::default()
        };
        assert!(download(
            &package,
            &directory.0,
            &AtomicBool::new(true),
            &send
        )
        .unwrap()
        .is_none());
        assert_eq!(fs::read_dir(&directory.0).unwrap().count(), 0);
        assert_eq!(events.load(Ordering::Relaxed), 0);
    }

    #[cfg(windows)]
    #[test]
    fn missing_installer_is_rejected_without_starting_a_process() {
        let directory = TestDirectory::new();
        let result = authorize_installer(
            &directory.0.join("missing.exe"),
            &directory.0,
            &directory.0,
            "26.2.0",
            "test",
            &AtomicBool::new(false),
            &Package::default(),
        );
        assert!(matches!(result, Err("installer")));
    }

    include!("updater_tests.rs");
}

#[cfg(test)]
#[path = "updater_bridge_tests.rs"]
mod bridge_tests;
