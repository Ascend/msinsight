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

use super::test_http::{response, HttpServer};
use std::sync::mpsc::{channel, Receiver};

// Keep loopback sources local to the event-loop thread, even under parallel tests.
thread_local! {
    pub(super) static TEST_SOURCE: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

const META: &str = "/update-meta.json";
const HISTORY: &str = "/history.json";

fn history_server(paths: &'static [&str]) -> HttpServer {
    let server = HttpServer::start(paths.len(), move |index, request, _| {
        let path = paths[index];
        assert_eq!(request.split_whitespace().nth(1), Some(path));
        let body = if path == META {
            include_str!("../bundle/update-meta.multiplatform.example.json")
                .replace("history.example.json", "history.json")
        } else {
            json!({"schemaVersion": 1, "productId": "msinsight",
                "releases": [{"version": "26.1.0", "notes": index.to_string()}]}).to_string()
        };
        response("200 OK", &[], body.as_bytes())
    });
    TEST_SOURCE.set(Some(server.url(META)));
    server
}

fn event_channel() -> (Sender, Receiver<WorkerEvent>) {
    let (tx, rx) = channel();
    (Arc::new(move |event| tx.send(event).unwrap()), rx)
}

fn next_event(rx: &Receiver<WorkerEvent>) -> WorkerEvent {
    rx.recv_timeout(Duration::from_secs(6)).unwrap()
}

fn check_request(startup: bool) -> Request {
    Request::Check { version: "7.0.0".into(), startup }
}

#[test]
fn startup_check_defers_history_and_reuses_one_manifest_with_or_without_candidate() {
    for (current, stage) in [("7.0.0", Stage::Available), ("26.2.0", Stage::Current)] {
        let server = history_server(&[META, HISTORY]);
        let mut updater = Updater::new(PathBuf::new());
        updater.current = current.into();
        let (send, rx) = event_channel();
        updater.request(check_request(true), send.clone());
        updater.worker_event(next_event(&rx), send.clone());
        assert_eq!(updater.snapshot.stage, stage);
        assert_eq!(updater.snapshot.history.stage, "idle");
        assert!(updater.history_request.is_none());
        updater.request(Request::History { refresh: false }, send.clone());
        updater.worker_event(next_event(&rx), send);
        assert_eq!(updater.snapshot.history.stage, "ready");
        assert_eq!(updater.snapshot.history.releases[0].version, "26.1.0");
        assert_eq!(server.finish().iter().filter(|r| r.contains(META)).count(), 1);
    }
}

#[test]
fn history_waits_for_check_and_reuses_the_previous_manifest_on_failure() {
    let server = history_server(&[META, HISTORY, HISTORY]);
    let dir = TestDirectory::new();
    let mut updater = Updater::new(dir.0.clone());
    updater.current = "7.0.0".into();
    let (send, rx) = event_channel();
    updater.request(check_request(true), send.clone());
    updater.request(Request::History { refresh: false }, send.clone());
    assert_eq!(updater.snapshot.history.stage, "loading");
    assert!(updater.history_request.is_none());
    updater.worker_event(next_event(&rx), send.clone());
    assert!(updater.lock_install_authorization().is_ok());
    updater.worker_event(next_event(&rx), send.clone());
    assert_eq!(updater.snapshot.history.stage, "ready");

    updater.snapshot.history.stage = "error";
    updater.snapshot.stage = Stage::Checking;
    updater.request(Request::History { refresh: false }, send.clone());
    updater.worker_event(WorkerEvent::Checked(Err("network")), send.clone());
    updater.worker_event(next_event(&rx), send);
    assert_eq!(updater.snapshot.stage, Stage::Error);
    assert_eq!(updater.snapshot.history.stage, "ready");
    assert_eq!(updater.snapshot.history.releases[0].notes, "2");
    server.finish();
}

#[test]
fn refresh_and_manual_check_supersede_loading_history_and_ignore_late_responses() {
    let server = history_server(&[META, HISTORY, META, HISTORY, META, HISTORY]);
    let mut updater = Updater::new(PathBuf::new());
    updater.current = "7.0.0".into();
    let (send, rx) = event_channel();
    updater.request(Request::History { refresh: false }, send.clone());
    let original = next_event(&rx);
    updater.request(Request::History { refresh: true }, send.clone());
    let refreshed = next_event(&rx);
    updater.worker_event(original, send.clone());
    assert_eq!(updater.snapshot.history.stage, "loading");
    updater.request(check_request(false), send.clone());
    updater.worker_event(next_event(&rx), send.clone());
    assert_eq!(updater.snapshot.stage, Stage::Available);
    updater.worker_event(next_event(&rx), send.clone());
    updater.worker_event(refreshed, send);
    assert_eq!(updater.snapshot.history.stage, "ready");
    assert_eq!(updater.snapshot.history.releases[0].notes, "5");
    server.finish();
}

struct DownloadFixture {
    directory: TestDirectory,
    cache: PathBuf,
    package: Package,
}

impl DownloadFixture {
    fn updater_with_candidate(&self) -> Updater {
        let mut updater = Updater::new(self.directory.0.clone());
        updater.current = "7.0.0".to_owned();
        let mut update = available();
        update.package = self.package.clone();
        update.package.installer_protocol = Some(2);
        updater.worker_event(WorkerEvent::Checked(Ok(Some(update))), sender());
        updater
    }

    fn new(payload: &[u8], url: String) -> Self {
        let directory = TestDirectory::new();
        let cache = directory.0.join("update");
        fs::create_dir(&cache).unwrap();
        let mut package = fixture_package(payload);
        package.url = url;
        Self {
            directory,
            cache,
            package,
        }
    }

    fn ready(&self) -> PathBuf {
        self.cache.join(format!(
            "package-{}.exe",
            &self.package.sha256.as_ref().unwrap()[..32]
        ))
    }

    fn partial(&self) -> PathBuf {
        self.ready().with_extension("exe.part")
    }

    fn download(
        &self,
        sender: Sender,
        log: Option<&UpdateLog>,
    ) -> Result<Option<CachedPackage>, &'static str> {
        download_logged(
            &self.package,
            &self.cache,
            &AtomicBool::new(false),
            &sender,
            log,
            "download-fixture",
        )
    }
}

fn receive_download(receiver: &std::sync::mpsc::Receiver<WorkerEvent>) -> WorkerEvent {
    loop {
        match receiver.recv_timeout(Duration::from_secs(5)).unwrap() {
            event @ WorkerEvent::Downloaded(_) => return event,
            WorkerEvent::Progress { .. } => {}
            _ => panic!("Unexpected event from a download worker"),
        }
    }
}

fn fixture_package(bytes: &[u8]) -> Package {
    Package {
        url: "https://example.invalid/package.exe".into(),
        size_bytes: Some(bytes.len() as u64),
        sha256: Some(format!("{:x}", Sha256::digest(bytes))),
        ..Package::default()
    }
}

#[test]
fn managed_cache_cleanup_understands_all_three_package_containers() {
    for extension in ["exe", "zip", "dmg"] {
        let directory = TestDirectory::new();
        let cache = directory.0.join("update");
        fs::create_dir(&cache).unwrap();
        let path =
            cache.join(format!("package-{}.{extension}", "c".repeat(32)));
        let unrelated = cache.join(format!("saved-user.{extension}"));
        fs::write(&path, b"fixture package").unwrap();
        fs::write(&unrelated, b"keep").unwrap();
        let active = CachedPackage::open(path.clone()).unwrap();
        package_cache::cleanup(&cache);
        assert!(path.exists(), "{extension}: active");
        drop(active);
        package_cache::cleanup(&cache);
        assert!(!path.exists(), "{extension}: orphan");
        assert_eq!(fs::read(unrelated).unwrap(), b"keep");
    }
}

#[cfg(windows)]
#[test]
fn metadata_supports_explicit_product_schema_notes_and_platform_packages() {
    let mut meta = manifest();
    meta["schemaVersion"] = json!(1);
    meta["productId"] = json!("msinsight");
    meta["displayVersion"] = json!("26.2.0");
    let mut package = meta["packages"]["win"].clone();
    package["os"] = json!("windows");
    package["arch"] = json!("x64");
    package["type"] = json!("full");
    package["version"] = json!("26.2.0");
    package["fileName"] = json!("MindStudio-Insight_26.2.0_win.exe");
    meta["packages"] = json!({"windows-x64": package});
    meta.as_object_mut().unwrap().remove("notes");
    meta["releaseNotes"] = json!("User-facing changes");
    let update = resolve(&meta).unwrap().unwrap();
    assert_eq!(update.candidate.notes, "User-facing changes");
    assert_eq!(update.package.arch.as_deref(), Some("x64"));
}

#[cfg(windows)]
#[test]
fn metadata_rejects_wrong_product_schema_package_version_type_and_platform() {
    for (field, bad) in [
        ("schemaVersion", json!(2)),
        ("productId", json!("other-product")),
        ("displayVersion", json!("27.0.0")),
    ] {
        let mut meta = manifest();
        meta[field] = bad;
        assert!(resolve(&meta).is_err(), "{field}");
    }
    for (field, bad) in [
        ("version", json!("27.0.0")),
        ("os", json!("linux")),
        ("arch", json!("arm64")),
        ("type", json!("component")),
        ("fileName", json!("../user.exe")),
        ("fileName", json!("package.zip")),
    ] {
        let mut meta = manifest();
        meta["packages"]["win"][field] = bad;
        assert!(matches!(resolve(&meta), Err("package")), "{field}");
    }
}

#[test]
fn metadata_requires_sha256_and_normalizes_valid_uppercase() {
    let mut meta = manifest();
    meta["packages"][TARGET_PACKAGE_KEY].as_object_mut().unwrap().remove("sha256");
    assert!(matches!(resolve(&meta), Err("checksum_missing")));
    for bad in ["", "abc", &"g".repeat(64), &"a".repeat(65)] {
        meta["packages"][TARGET_PACKAGE_KEY]["sha256"] = json!(bad);
        assert!(matches!(resolve(&meta), Err("checksum")));
    }
    meta["packages"][TARGET_PACKAGE_KEY]["sha256"] = json!("A".repeat(64));
    assert_eq!(
        resolve(&meta).unwrap().unwrap().package.sha256,
        Some("a".repeat(64))
    );
}

#[cfg(windows)]
#[test]
fn installation_requires_a_compatible_protocol_even_for_legacy_discovery() {
    let mut meta = manifest();
    meta["schemaVersion"] = json!(1);
    meta["productId"] = json!("msinsight");
    meta["packages"]["win"]
        .as_object_mut()
        .unwrap()
        .remove("installerProtocol");
    assert!(matches!(resolve(&meta), Err("installer_protocol")));
    meta.as_object_mut().unwrap().remove("schemaVersion");
    let legacy = resolve(&meta).unwrap().unwrap();
    let mut updater = Updater::new(PathBuf::new());
    updater.update = Some(legacy);
    updater.snapshot.stage = Stage::Available;
    updater.request(Request::Start, sender());
    assert_eq!(snapshot(&updater)["message"], "installer_protocol");
    assert!(!updater.is_coordinating());
    meta["packages"]["win"]["installerProtocol"] = json!(3);
    assert!(matches!(resolve(&meta), Err("installer_protocol")));
}

#[test]
fn installation_reserves_a_new_marker_before_any_authorization_or_stop() {
    let directory = TestDirectory::new();
    let marker = directory.0.join("reserved.commit");
    let ticket = InstallTicket::reserve(marker.clone()).unwrap();
    assert_eq!(fs::read(&marker).unwrap(), b"pending");
    assert!(matches!(InstallTicket::reserve(marker.clone()), Err("handoff")));
    assert_eq!(fs::read(&marker).unwrap(), b"pending");
    drop(ticket);
    assert!(directory.0.join("reserved.commit.abort").exists());
    assert!(matches!(
        InstallTicket::reserve(directory.0.join("missing/failed.commit")),
        Err("handoff")
    ));
}

#[test]
fn confirmed_installer_readiness_allows_the_reserved_ticket_to_commit() {
    let directory = TestDirectory::new();
    let marker = directory.0.join("confirmed.commit");
    let mut ticket = InstallTicket::reserve(marker.clone()).unwrap();
    fs::write(directory.0.join("confirmed.commit.ready"), b"ready").unwrap();
    ticket.require_ready().unwrap();
    ticket.commit().unwrap();
    drop(ticket);
    assert_eq!(fs::read(marker).unwrap(), b"commit");
    assert!(!directory.0.join("confirmed.commit.abort").exists());
}

#[test]
fn installer_readiness_is_rechecked_before_commit_without_recreating_a_lost_marker(
) {
    let directory = TestDirectory::new();
    let marker = directory.0.join("ready.commit");
    let ready = directory.0.join("ready.commit.ready");
    let mut ticket = InstallTicket::reserve(marker.clone()).unwrap();
    assert_eq!(ticket.require_ready(), Err("installer_not_ready"));
    fs::write(&ready, b"ready").unwrap();
    assert_eq!(ticket.require_ready(), Ok(()));
    fs::remove_file(&ready).unwrap();
    assert_eq!(ticket.commit(), Err("installer_not_ready"));
    assert_eq!(fs::read(&marker).unwrap(), b"pending");
    fs::write(&ready, b"ready").unwrap();
    fs::remove_file(&marker).unwrap();
    assert_eq!(ticket.commit(), Err("handoff"));
    assert!(!marker.exists());
}

#[test]
fn component_information_cannot_trigger_an_independent_or_same_version_update()
{
    let mut meta = manifest();
    meta["components"] = json!({"insightbot": {"version":"999.0.0","url":"https://example.invalid/not-used"}});
    assert_eq!(resolve(&meta).unwrap().unwrap().ignored_components, 1);
    meta["version"] = json!("7.0.0");
    meta["packages"] = json!({});
    assert!(resolve(&meta).unwrap().is_none());
}

#[test]
fn cache_identity_includes_digest_not_only_version_and_url() {
    let directory = TestDirectory::new();
    let file = directory.0.join("unchanged-name.exe");
    fs::write(&file, b"inert").unwrap();
    let mut updater = Updater::new(PathBuf::new());
    updater.update = Some(available());
    updater.downloaded = Some(CachedPackage::open(file).unwrap());
    let mut changed = available();
    changed.package.sha256 = Some("1".repeat(64));
    assert!(!updater
        .worker_event(WorkerEvent::Checked(Ok(Some(changed))), sender()));
    assert!(updater.downloaded.is_none());
}

#[test]
fn cached_package_verification_checks_bytes_size_and_cancellation() {
    let directory = TestDirectory::new();
    let file = directory.0.join("cached.exe");
    let bytes = b"synthetic package data";
    fs::write(&file, bytes).unwrap();
    let package = fixture_package(bytes);
    assert_eq!(
        verify_package(&file, &package, &AtomicBool::new(false), None, ""),
        Ok(())
    );
    assert_eq!(
        verify_package(&file, &package, &AtomicBool::new(true), None, ""),
        Err("cancelled")
    );
    fs::write(&file, b"tampered").unwrap();
    assert_eq!(
        verify_package(&file, &package, &AtomicBool::new(false), None, ""),
        Err("checksum")
    );
    assert_eq!(fs::read(&file).unwrap(), b"tampered");
}

#[test]
fn missing_hash_fails_before_any_package_network_request() {
    let directory = TestDirectory::new();
    let package = Package {
        url: "https://example.invalid/never-requested".into(),
        ..Package::default()
    };
    assert!(matches!(
        download(&package, &directory.0, &AtomicBool::new(false), &sender()),
        Err("checksum_missing")
    ));
    assert_eq!(fs::read_dir(&directory.0).unwrap().count(), 0);
}

#[test]
fn preparation_cancellation_does_not_delete_the_verified_package_or_exit() {
    let directory = TestDirectory::new();
    let file = directory.0.join("cached.exe");
    fs::write(&file, b"keep").unwrap();
    let mut updater = Updater::new(PathBuf::new());
    updater.downloaded = Some(CachedPackage::open(file.clone()).unwrap());
    updater.snapshot.stage = Stage::Preparing;
    updater.cancellation = Some(Arc::new(AtomicBool::new(false)));
    updater.request(Request::Cancel, sender());
    assert!(matches!(updater.snapshot.stage, Stage::Downloaded));
    assert!(file.exists());
}

#[test]
fn preparation_write_errors_keep_the_package_and_do_not_request_exit() {
    for reason in ["write", "prepare_write"] {
        let directory = TestDirectory::new();
        let mut updater = Updater::new(directory.0.clone());
        let package = managed_cache_file(&directory, "");
        updater.downloaded = Some(CachedPackage::open(package.clone()).unwrap());
        updater.snapshot.stage = Stage::Preparing;

        assert!(!updater.worker_event(WorkerEvent::InstallerStarted(Err(reason)), sender()));
        let state = snapshot(&updater);
        assert_eq!(state["stage"], "error");
        assert_eq!(state["errorStage"], "update");
        assert_eq!(state["message"], "prepare_write");
        assert_eq!(updater.downloaded.as_ref().unwrap().path, package);
        assert!(package.is_file());
    }
}

#[test]
fn retry_after_installation_error_reuses_downloaded_package_without_redownload() {
    let directory = TestDirectory::new();
    let cache = directory.0.join("update");
    fs::create_dir(&cache).unwrap();
    let package_path = cache.join(format!("package-{}.exe", "f".repeat(32)));
    fs::write(&package_path, b"valid-package").unwrap();
    let cached = CachedPackage::open(package_path.clone()).unwrap();
    let mut updater = Updater::new(directory.0.clone());
    updater.downloaded = Some(cached);
    updater.authorize_candidate_with_fresh_token();
    updater.snapshot.error_stage = Some("update");
    updater.snapshot.installation_supported = true;
    updater.update = Some(AvailableUpdate {
        candidate: Candidate {
            version: "26.2.0".into(),
            published_at: None,
            notes: String::new(),
            notes_en: None,
            size_bytes: Some(13),
            release_url: None,
        },
        package: Package {
            sha256: Some("f".repeat(64)),
            size_bytes: Some(13),
            format: Some("nsis".to_string()),
            installer_protocol: Some(2),
            ..Default::default()
        },
        ignored_components: 0,
        metadata: Vec::new(),
    });
    updater.request(Request::Start, sender());
    assert_eq!(updater.snapshot.stage, Stage::Preparing);
    assert!(package_path.exists());
}

#[test]
fn late_cancellation_aborts_a_ticket_instead_of_requesting_exit() {
    let directory = TestDirectory::new();
    let commit = directory.0.join("ticket.commit");
    let mut updater = Updater::new(PathBuf::new());
    updater.cancellation = Some(Arc::new(AtomicBool::new(true)));
    assert!(!updater.worker_event(
        WorkerEvent::InstallerStarted(Ok(InstallTicket::pending(
            commit.clone()
        ))),
        sender()
    ));
    assert!(!commit.exists());
    assert!(directory.0.join("ticket.commit.abort").exists());
    assert_eq!(snapshot(&updater)["stage"], "available");
}

#[test]
fn lost_installer_readiness_never_requests_application_exit() {
    let directory = TestDirectory::new();
    let marker = directory.0.join("lost.commit");
    let ready = directory.0.join("lost.commit.ready");
    let mut ticket = InstallTicket::reserve(marker.clone()).unwrap();
    fs::write(&ready, b"ready").unwrap();
    ticket.require_ready().unwrap();
    fs::remove_file(&ready).unwrap();
    let mut updater = Updater::new(PathBuf::new());
    assert!(!updater
        .worker_event(WorkerEvent::InstallerStarted(Ok(ticket)), sender()));
    assert_eq!(snapshot(&updater)["message"], "handoff");
    assert_eq!(fs::read(marker).unwrap(), b"pending");
    assert!(directory.0.join("lost.commit.abort").exists());
}

#[test]
fn update_logs_are_structured_bounded_and_exclude_private_payloads() {
    let directory = TestDirectory::new();
    let log = UpdateLog::new(&directory.0);
    log.record("fixture_event", json!({
        "taskId":"update-123","phase":"checksum","outcome":"failed","expectedSha256":"a".repeat(64),
        "apiKey":"private-credential","Authorization":"Bearer private-credential",
        "notes":"private-conversation","url":"https://example.invalid/?token=private-credential",
        "reason":"https://private.invalid/?token=private-credential",
    }));
    let text =
        fs::read_to_string(log.directory().join("upgrade.log")).unwrap();
    assert!(
        !text.contains("private-credential")
            && !text.contains("private-conversation")
    );
    let line = text.trim();
    let timestamp = line.split_whitespace().next().unwrap();
    assert!(timestamp.ends_with('Z'));
    assert!(line.contains("[WARN] [updater]"));
    assert!(line.contains("event=fixture_event"));
    assert!(line.contains("taskId=update-123"));
    assert!(line.contains("level=warn"));
    assert!(line.contains("timezone=UTC"));
    assert!(line.contains("timestampUtcMs="));
    assert!(line.contains(&format!("expectedSha256={}", "a".repeat(64))));
    for _ in 0..7 {
        fs::write(
            log.directory().join("upgrade.log"),
            vec![b'x'; 1024 * 1024],
        )
        .unwrap();
        log.record("rotated", json!({"outcome":"completed"}));
    }
    assert!(fs::read_dir(log.directory()).unwrap().count() <= 4);
}

#[test]
fn log_failure_is_observable_without_disabling_ordinary_application_state() {
    let directory = TestDirectory::new();
    fs::write(directory.0.join("upgrade-logs"), b"not a directory").unwrap();
    let updater = Updater::new(directory.0.clone());
    assert_eq!(snapshot(&updater)["stage"], "idle");
    assert_eq!(snapshot(&updater)["logsAvailable"], false);
}

#[test]
fn update_request_logs_bind_the_task_to_the_candidate_check_without_network_or_installation(
) {
    let directory = TestDirectory::new();
    let file = directory.0.join("fixture.exe");
    fs::write(&file, b"inert").unwrap();
    let mut updater = Updater::new(directory.0.clone());
    updater.check_flight = CheckFlight::Idle { last_request_id: Some("check-fixture".into()) };
    updater.update = Some(available());
    updater.snapshot.candidate = Some(available().candidate);
    updater.downloaded = Some(CachedPackage::open(file).unwrap());
    let (tx, rx) = std::sync::mpsc::channel();
    updater.request(Request::Start, Arc::new(move |event| { tx.send(event).unwrap(); }));
    let event = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(!updater.worker_event(event, sender()));
    let text = fs::read_to_string(updater.log.directory().join("upgrade.log"))
        .unwrap();
    let request = text
        .lines()
        .find(|line| line.contains("event=update_requested"))
        .unwrap();
    let expected_task = snapshot(&updater)["taskId"].as_str().unwrap().to_owned();
    assert!(request.contains("requestId=check-fixture"));
    assert!(request.contains(&format!("taskId={expected_task}")));
    assert!(request.contains("targetVersion=26.2.0"));
    assert_eq!(snapshot(&updater)["message"], "checksum");
}

#[test]
fn old_log_pruning_does_not_touch_user_data() {
    use std::time::SystemTime;
    let directory = TestDirectory::new();
    let log = UpdateLog::new(&directory.0);
    log.record("first", json!({}));
    let old = log.directory().join("upgrade.1.log");
    fs::write(&old, b"old log").unwrap();
    let handle = OpenOptions::new().write(true).open(&old).unwrap();
    handle
        .set_times(fs::FileTimes::new().set_modified(
            SystemTime::now() - Duration::from_secs(32 * 24 * 60 * 60),
        ))
        .unwrap();
    drop(handle);
    let user = log.directory().join("user-history.json");
    fs::write(&user, b"keep").unwrap();
    log.record("next", json!({}));
    assert!(!old.exists());
    assert_eq!(fs::read(user).unwrap(), b"keep");
}

#[test]
fn streamed_package_checks_digest_size_and_unknown_length_without_false_progress(
) {
    use std::io::Cursor;
    let bytes = b"streamed package";
    let expected = format!("{:x}", Sha256::digest(bytes));
    for total in [Some(bytes.len() as u64), None] {
        let progress = Arc::new(std::sync::Mutex::new(Vec::new()));
        let collected = progress.clone();
        let send: Sender = Arc::new(move |event| {
            if let WorkerEvent::Progress { received, total } = event {
                collected.lock().unwrap().push((received, total));
            }
        });
        let mut output = Vec::new();
        assert_eq!(
            receive_package(
                &mut Cursor::new(bytes),
                &mut output,
                total,
                &expected,
                &AtomicBool::new(false),
                &send,
                None
            ),
            Ok(true)
        );
        assert_eq!(output, bytes);
        assert_eq!(
            progress.lock().unwrap().last().copied(),
            Some((bytes.len() as u64, total))
        );
    }
    let quiet: Sender = Arc::new(|_| {});
    assert_eq!(
        receive_package(
            &mut Cursor::new(b"corrupt package!"),
            &mut Vec::new(),
            None,
            &expected,
            &AtomicBool::new(false),
            &quiet,
            None
        ),
        Err("checksum")
    );
    assert_eq!(
        receive_package(
            &mut Cursor::new(bytes),
            &mut Vec::new(),
            Some(100),
            &expected,
            &AtomicBool::new(false),
            &quiet,
            None
        ),
        Err("download")
    );
}

#[test]
fn streamed_cancellation_is_observed_before_writing_a_received_chunk() {
    struct CancelReader<'a>(&'a AtomicBool);
    impl Read for CancelReader<'_> {
        fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
            self.0.store(true, Ordering::Release);
            output[0] = b'x';
            Ok(1)
        }
    }
    let cancelled = AtomicBool::new(false);
    let mut output = Vec::new();
    assert_eq!(
        receive_package(
            &mut CancelReader(&cancelled),
            &mut output,
            None,
            &"0".repeat(64),
            &cancelled,
            &sender(),
            None
        ),
        Ok(false)
    );
    assert!(output.is_empty());
}

#[test]
fn stream_read_and_disk_write_errors_are_separate_and_never_report_verified() {
    struct ReadFailure;
    impl Read for ReadFailure {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::Error::other("read failed"))
        }
    }
    struct WriteFailure;
    impl Write for WriteFailure {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            Err(std::io::Error::other("disk full"))
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    assert_eq!(
        receive_package(
            &mut ReadFailure,
            &mut Vec::new(),
            None,
            &"0".repeat(64),
            &AtomicBool::new(false),
            &sender(),
            None
        ),
        Err("network")
    );
    assert_eq!(
        receive_package(
            &mut std::io::Cursor::new(b"payload"),
            &mut WriteFailure,
            None,
            &"0".repeat(64),
            &AtomicBool::new(false),
            &sender(),
            None
        ),
        Err("write")
    );
}

#[test]
fn integrity_failure_discards_only_the_owned_cached_package_for_a_fresh_retry()
{
    let directory = TestDirectory::new();
    let cache = directory.0.join("update");
    fs::create_dir(&cache).unwrap();
    let package = cache.join(format!("package-{}.exe", "d".repeat(32)));
    let data = directory.0.join("saved-conversation.json");
    fs::write(&package, b"damaged").unwrap();
    fs::write(&data, b"keep").unwrap();
    let cached = CachedPackage::open(package.clone()).unwrap();
    let mut updater = Updater::new(directory.0.clone());
    updater.downloaded = Some(cached);
    assert!(!updater.worker_event(
        WorkerEvent::InstallerStarted(Err("checksum")),
        sender()
    ));
    assert!(updater.downloaded.is_none());
    assert!(!package.exists());
    assert_eq!(fs::read(data).unwrap(), b"keep");
}

#[test]
fn installer_failure_reasons_discard_bad_package_and_retry_clears_error_cache() {
    for reason in ["installer_signature", "installer_layout", "installer_mount"] {
        let directory = TestDirectory::new();
        let cache = directory.0.join("update");
        fs::create_dir(&cache).unwrap();
        let package = cache.join(format!("package-{}.exe", "e".repeat(32)));
        fs::write(&package, b"corrupt").unwrap();
        let cached = CachedPackage::open(package.clone()).unwrap();
        let mut updater = Updater::new(directory.0.clone());
        updater.downloaded = Some(cached);
        assert!(!updater.worker_event(
            WorkerEvent::InstallerStarted(Err(reason)),
            sender()
        ));
        assert!(updater.downloaded.is_none(), "Expected downloaded to be discarded for {reason}");
        assert!(!package.exists(), "Expected package file to be removed for {reason}");
    }
}

fn managed_cache_file(directory: &TestDirectory, suffix: &str) -> PathBuf {
    let root = directory.0.join("update");
    fs::create_dir_all(&root).unwrap();
    let path = root.join(format!("package-{}.exe{suffix}", "a".repeat(32)));
    fs::write(&path, b"synthetic package").unwrap();
    path
}

#[test]
fn startup_reclaims_orphans_but_never_other_files_or_directories() {
    let directory = TestDirectory::new();
    let package = managed_cache_file(&directory, "");
    let partial = managed_cache_file(&directory, ".part");
    fs::File::options().write(true).open(&partial).unwrap().set_modified(std::time::SystemTime::UNIX_EPOCH).unwrap();
    let root = directory.0.join("update");
    for name in
        ["user.exe", "package-custom.exe", "package-.exe", "saved-chat.json"]
    {
        fs::write(root.join(name), b"user content").unwrap();
    }
    let named_directory = root.join(format!("package-{}.exe", "b".repeat(32)));
    fs::create_dir(&named_directory).unwrap();
    let updater = Updater::new(directory.0.clone());
    assert!(matches!(updater.snapshot.stage, Stage::Idle));
    assert!(!package.exists() && !partial.exists());
    assert!(named_directory.is_dir());
    assert_eq!(fs::read(root.join("user.exe")).unwrap(), b"user content");
    assert!(root.join("package-custom.exe").exists());
    assert!(root.join("saved-chat.json").exists());
}

#[test]
fn cleanup_preserves_active_downloads_and_packages_from_other_instances() {
    let directory = TestDirectory::new();
    let path = managed_cache_file(&directory, "");
    let partial = managed_cache_file(&directory, ".part");
    let cached = CachedPackage::open(path.clone()).unwrap();
    let writing = OpenOptions::new().write(true).open(&partial).unwrap();
    let _other_instance = Updater::new(directory.0.clone());
    assert!(path.exists() && partial.exists());
    drop(cached);
    writing.set_modified(std::time::SystemTime::UNIX_EPOCH).unwrap();
    drop(writing);
    let _next_start = Updater::new(directory.0.clone());
    assert!(!path.exists() && !partial.exists());
}

#[test]
fn a_download_lease_survives_publication_and_event_transfer() {
    let directory = TestDirectory::new();
    let partial = managed_cache_file(&directory, ".part");
    let ready = directory
        .0
        .join("update")
        .join(format!("package-{}.exe", "a".repeat(32)));
    let writer = OpenOptions::new().write(true).open(&partial).unwrap();
    let mut cached = CachedPackage::open(partial.clone()).unwrap();
    let _during_download = Updater::new(directory.0.clone());
    assert!(partial.exists());
    fs::rename(&partial, &ready).unwrap();
    cached.path = ready.clone();
    drop(writer);
    let transferred = cached.clone();
    drop(cached);
    let _during_delivery = Updater::new(directory.0.clone());
    assert!(ready.exists());
    drop(transferred);
    let _after_exit = Updater::new(directory.0.clone());
    assert!(!ready.exists());
}

#[test]
fn legacy_fallback_cache_names_are_reclaimed_without_recursing() {
    let directory = TestDirectory::new();
    let root = directory.0.join("update");
    fs::create_dir(&root).unwrap();
    let orphan = root.join("package-123-123456789.exe");
    fs::write(&orphan, b"legacy fallback").unwrap();
    let nested = root.join("user-directory");
    fs::create_dir(&nested).unwrap();
    let nested_user_file =
        nested.join(format!("package-{}.exe", "e".repeat(32)));
    fs::write(&nested_user_file, b"do not recurse").unwrap();
    let _startup = Updater::new(directory.0.clone());
    assert!(!orphan.exists());
    assert_eq!(fs::read(nested_user_file).unwrap(), b"do not recurse");
}

#[cfg(windows)]
#[test]
fn cleanup_never_follows_a_cache_directory_junction() {
    use std::process::Stdio;
    let directory = TestDirectory::new();
    let external = directory.0.join("external");
    fs::create_dir(&external).unwrap();
    let name = format!("package-{}.exe", "f".repeat(32));
    let user_file = external.join(&name);
    fs::write(&user_file, b"user file outside cache").unwrap();
    let cache = directory.0.join("update");
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command",
            "$ErrorActionPreference='Stop';New-Item -ItemType Junction -Path $env:FIX_CACHE_LINK -Value $env:FIX_CACHE_TARGET | Out-Null"])
        .env("FIX_CACHE_LINK", &cache)
        .env("FIX_CACHE_TARGET", &external)
        .creation_flags(0x08000000)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let _startup = Updater::new(directory.0.clone());
    assert!(!package_cache::remove_unused(&cache.join(name)));
    assert_eq!(fs::read(user_file).unwrap(), b"user file outside cache");
}

#[test]
fn changed_candidate_releases_and_reclaims_its_previous_package() {
    let directory = TestDirectory::new();
    let mut updater = Updater::new(directory.0.clone());
    let path = managed_cache_file(&directory, "");
    updater.downloaded = Some(CachedPackage::open(path.clone()).unwrap());
    updater.update = Some(available());
    updater.snapshot.received = 4096;
    updater.snapshot.total = Some(4096);
    let mut changed = available();
    changed.package.sha256 = Some("1".repeat(64));
    changed.package.size_bytes = Some(8192);
    updater.worker_event(WorkerEvent::Checked(Ok(Some(changed))), sender());
    assert_eq!(updater.snapshot.received, 0);
    assert_eq!(updater.snapshot.total, Some(8192));
    assert!(updater.downloaded.is_none());
    assert!(!path.exists());
}

#[test]
fn same_candidate_keeps_its_verified_package_until_no_update_is_available() {
    let directory = TestDirectory::new();
    let mut updater = Updater::new(directory.0.clone());
    let path = managed_cache_file(&directory, "");
    updater.downloaded = Some(CachedPackage::open(path.clone()).unwrap());
    updater.update = Some(available());
    updater.worker_event(WorkerEvent::Checked(Ok(Some(available()))), sender());
    assert!(updater.downloaded.is_some() && path.exists());
    updater.worker_event(WorkerEvent::Checked(Ok(None)), sender());
    assert!(updater.downloaded.is_none() && !path.exists());
}

#[test]
fn downloaded_state_and_package_preserved_when_check_returns_same_or_none() {
    let directory = TestDirectory::new();
    let mut updater = Updater::new(directory.0.clone());
    let path = managed_cache_file(&directory, "");
    updater.downloaded = Some(CachedPackage::open(path.clone()).unwrap());
    updater.update = Some(available());
    updater.snapshot.stage = Stage::Downloaded;

    updater.snapshot.candidate = Some(updater.update.as_ref().unwrap().candidate.clone());
    updater.persist_last_check();

    // Simulate check initiation while in Stage::Downloaded
    updater.request(Request::Check {
        version: "7.0.0".into(),
        startup: false,
    }, sender());
    assert!(updater.check_flight.had_downloaded());

    // Set stage to Checking to simulate worker executing check
    updater.snapshot.stage = Stage::Checking;

    // Same update checked -> should stay in Stage::Downloaded with 100% progress
    updater.worker_event(WorkerEvent::Checked(Ok(Some(available()))), sender());
    assert!(matches!(updater.snapshot.stage, Stage::Downloaded));
    assert!(updater.downloaded.is_some() && path.exists());
    assert_eq!(
        updater.snapshot.received,
        updater.update.as_ref().unwrap().package.size_bytes.unwrap()
    );
    assert_eq!(
        updater.snapshot.total,
        updater.update.as_ref().unwrap().package.size_bytes
    );
    assert!(!updater.check_flight.had_downloaded());

    // Now simulate checking again while in Downloaded, but server returns Ok(None) (withdrawn release)
    updater.checked_once = false;
    updater.request(Request::Check {
        version: "7.0.0".into(),
        startup: false,
    }, sender());
    assert!(updater.check_flight.had_downloaded());
    updater.snapshot.stage = Stage::Checking;

    updater.worker_event(WorkerEvent::Checked(Ok(None)), sender());
    // Withdrawn release must block installation: transition to Error("release_withdrawn") and discard package
    assert!(matches!(updater.snapshot.stage, Stage::Error));
    assert_eq!(updater.snapshot.message.as_deref(), Some("release_withdrawn"));
    assert_eq!(updater.snapshot.error_stage.as_deref(), Some("check"));
    assert!(updater.downloaded.is_none());
    assert!(updater.update.is_none());
    assert!(updater.snapshot.candidate.is_none());
    assert!(!path.exists());
    assert!(!updater.check_flight.had_downloaded());
}

#[test]
fn http_redirect_limit_enforced_to_five_hops() {
    let server = HttpServer::start(12, |_, request, port| {
        let path = request.split_whitespace().nth(1).unwrap();
        if path == "/target" {
            response("200 OK", &[], b"DONE")
        } else {
            let hop: u32 = path.strip_prefix("/hop/").unwrap().parse().unwrap();
            let next = if hop > 1 {
                format!("/hop/{}", hop - 1)
            } else {
                "/target".into()
            };
            response(
                "302 Found",
                &[("Location", format!("http://127.0.0.1:{port}{next}"))],
                b"",
            )
        }
    });
    let client = agent_with_redirects(Duration::from_secs(5), HTTPS_REDIRECT_LIMIT);
    assert_eq!(
        client.get(server.url("/hop/5")).call().unwrap().status(),
        200
    );
    assert!(client.get(server.url("/hop/6")).call().is_err());
    assert_eq!(server.finish().len(), 12);
}

#[test]
fn cache_cleanup_failure_does_not_disable_the_application_or_remove_user_data()
{
    let directory = TestDirectory::new();
    fs::write(directory.0.join("update"), b"not a cache directory").unwrap();
    let updater = Updater::new(directory.0.clone());
    assert!(matches!(updater.snapshot.stage, Stage::Idle));
    assert_eq!(
        fs::read(directory.0.join("update")).unwrap(),
        b"not a cache directory"
    );
}

#[test]
fn draft_flags_and_build_metadata_do_not_become_a_new_stable_release() {
    for flag in ["draft", "prerelease"] {
        let mut meta = manifest();
        meta[flag] = json!(true);
        assert!(matches!(resolve(&meta), Err("release")));
    }
    let mut meta = manifest();
    meta["schemaVersion"] = json!(1);
    meta.as_object_mut().unwrap().remove("productId");
    assert!(matches!(resolve(&meta), Err("manifest")));
    meta.as_object_mut().unwrap().remove("schemaVersion");
    meta["version"] = json!("7.0.0+build2");
    assert!(parse_manifest(
        &serde_json::to_vec(&meta).unwrap(),
        &Version::parse("7.0.0+build1").unwrap()
    )
    .unwrap()
    .is_none());
}

#[test]
fn withdrawn_bot_preparation_commands_are_not_accepted() {
    assert!(matches!(Request::parse("updater|logs"), Some(Request::Logs)));
    assert!(Request::parse("updater|prepared|update-123|ready").is_none());
    assert!(Request::parse("updater|logs|C:/private").is_none());
}

#[test]
fn install_preparation_keeps_verification_authorization_and_cancellation_without_bot() {
    use std::cell::RefCell;
    for scenario in ["ready", "verify_failed", "authorization_failed", "cancelled", "not_ready"] {
        let directory = TestDirectory::new();
        let marker = directory.0.join("minimal.commit");
        let ready = directory.0.join("minimal.commit.ready");
        let cancelled = AtomicBool::new(false);
        let trace = RefCell::new(Vec::new());
        let actions = InstallActions {
            verify: &|| {
                trace.borrow_mut().push("verify");
                if scenario == "verify_failed" { Err("checksum") } else { Ok(()) }
            },
            authorize: &|| {
                trace.borrow_mut().push("authorize");
                if scenario == "authorization_failed" { return Err("authorization"); }
                let mut ticket = InstallTicket::reserve(marker.clone())?;
                fs::write(&ready, b"ready").unwrap();
                ticket.require_ready()?;
                if scenario == "cancelled" { cancelled.store(true, Ordering::Release); }
                if scenario == "not_ready" { fs::remove_file(&ready).unwrap(); }
                Ok(ticket)
            },
        };
        let result = prepare_installation(&cancelled, &actions);
        match scenario {
            "ready" => {
                let mut ticket = result.unwrap();
                assert_eq!(fs::read(&marker).unwrap(), b"pending");
                ticket.commit().unwrap();
                assert_eq!(fs::read(&marker).unwrap(), b"commit");
            },
            "verify_failed" => {
                assert!(matches!(result, Err("checksum")));
                assert_eq!(*trace.borrow(), ["verify"]);
                assert!(!marker.exists());
            },
            "authorization_failed" => assert!(matches!(result, Err("authorization"))),
            "cancelled" => assert!(matches!(result, Err("cancelled"))),
            "not_ready" => assert!(matches!(result, Err("installer_not_ready"))),
            _ => unreachable!(),
        }
        if ["cancelled", "not_ready"].contains(&scenario) {
            assert_eq!(fs::read(&marker).unwrap(), b"pending");
            assert!(directory.0.join("minimal.commit.abort").exists());
        }
    }
}


#[test]
fn enterprise_proxy_resolution_handles_windows_and_macos_formats() {
    let proxy = update_proxy::parse_windows_proxy("127.0.0.1:8080", None).unwrap();
    assert_eq!(proxy.protocol(), ureq::ProxyProtocol::Http);
    assert_eq!(proxy.host(), "127.0.0.1");
    assert_eq!(proxy.port(), 8080);

    let proxy = update_proxy::parse_windows_proxy(
        "https=proxy.corp:8443;http=proxy.corp:8080;socks=socks.corp:1080",
        Some("*.internal;<local>"),
    ).unwrap();
    assert_eq!(proxy.protocol(), ureq::ProxyProtocol::Http);
    assert_eq!(proxy.host(), "proxy.corp");
    assert_eq!(proxy.port(), 8443);

    let proxy = update_proxy::parse_windows_proxy(
        "socks=127.0.0.1:1080",
        None,
    ).unwrap();
    assert_eq!(proxy.protocol(), ureq::ProxyProtocol::Socks5);
    assert_eq!(proxy.host(), "127.0.0.1");
    assert_eq!(proxy.port(), 1080);

    let scutil_out = "<dictionary> {\n  ExceptionsList : <array> {\n    0 : *.local\n    1 : 169.254/16\n  }\n  HTTPEnable : 1\n  HTTPPort : 8080\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : 1\n  HTTPSPort : 8443\n  HTTPSProxy : 10.0.0.1\n  SOCKSEnable : 0\n}";
    let proxy = update_proxy::parse_macos_scutil_proxy(scutil_out).unwrap();
    assert_eq!(proxy.host(), "10.0.0.1");
    assert_eq!(proxy.port(), 8443);
}

#[test]
fn proxy_diagnostics_never_leaks_credentials_or_hostnames() {
    let diag = update_proxy::proxy_diagnostics();
    assert!(diag.is_object());
    assert!(diag.get("configured").is_some());
    assert!(diag.get("source").is_some());
    assert!(diag.get("host").is_none());
    assert!(diag.get("port").is_none());
    assert!(diag.get("username").is_none());
    assert!(diag.get("password").is_none());
}

#[test]
fn competing_download_waits_for_another_process_and_reuses_publication() {
    const KEY: &str = "MSINSIGHT_UT_COMPETING_CACHE";
    const BYTES: &[u8] = b"published by the first downloader";
    if let Some(dir) = std::env::var_os(KEY) {
        let cache = PathBuf::from(dir);
        let mut pkg = fixture_package(BYTES);
        pkg.url = "https://127.0.0.1:1/never-requested".into();
        let ready = cache.join(format!("package-{}.exe", &pkg.sha256.as_ref().unwrap()[..32]));
        assert!(package_cache::PackageCacheLock::try_acquire(&ready).unwrap().is_none());
        fs::write(cache.join("contender"), b"ready").unwrap();
        let progress: Sender = Arc::new(|event| assert!(matches!(event, WorkerEvent::Progress { .. })));
        let cached = download_logged(&pkg, &cache, &AtomicBool::new(false), &progress, None, "second").unwrap().unwrap();
        assert_eq!(fs::read(&cached.path).unwrap(), BYTES);
        return;
    }
    let fixture = DownloadFixture::new(BYTES, "https://127.0.0.1:1/never-requested".into());
    let lock = package_cache::PackageCacheLock::try_acquire(&fixture.ready()).unwrap().unwrap();
    fs::write(fixture.partial(), &BYTES[..4]).unwrap();
    let mut child = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "updater::tests::competing_download_waits_for_another_process_and_reuses_publication"])
        .env(KEY, &fixture.cache).spawn().unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !fixture.cache.join("contender").exists() {
        assert!(Instant::now() < deadline && child.try_wait().unwrap().is_none());
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(fs::read(fixture.partial()).unwrap(), &BYTES[..4]);
    fs::write(fixture.partial(), BYTES).unwrap();
    fs::rename(fixture.partial(), fixture.ready()).unwrap();
    drop(lock);
    assert!(child.wait().unwrap().success());
}

#[test]
fn download_resumes_via_http_range_206() {
    let payload = b"Hello, this is a simulated 64-byte payload for testing range resume!!";
    let server = HttpServer::start(1, move |_, request, _| {
        assert!(request.to_ascii_lowercase().contains("range: bytes=30-"));
        response(
            "206 Partial Content",
            &[(
                "Content-Range",
                format!("bytes 30-{}/{}", payload.len() - 1, payload.len()),
            )],
            &payload[30..],
        )
    });
    let fixture = DownloadFixture::new(payload, server.url("/update.exe"));
    fs::write(fixture.partial(), &payload[..30]).unwrap();
    let events = Arc::new(std::sync::Mutex::new(Vec::new()));
    let recorded = events.clone();
    let send: Sender = Arc::new(move |event| {
        if let WorkerEvent::Progress { received, total } = event {
            recorded.lock().unwrap().push((received, total));
        }
    });
    assert!(fixture.download(send, None).unwrap().is_some());
    server.finish();
    assert_eq!(fs::read(fixture.ready()).unwrap(), payload);
    assert!(!fixture.partial().exists());
    let events = events.lock().unwrap();
    assert_eq!(events.first().unwrap().0, 30);
    assert_eq!(events.last().unwrap().0, payload.len() as u64);
}

#[test]
fn download_falls_back_when_server_ignores_range_and_returns_200() {
    let payload = b"Full content payload when server returns 200 OK directly ignoring range!";
    let server = HttpServer::start(1, move |_, _, _| response("200 OK", &[], payload));
    let fixture = DownloadFixture::new(payload, server.url("/update.exe"));
    fs::write(fixture.partial(), b"bad prefix that should be truncated").unwrap();
    assert!(fixture.download(Arc::new(|_| {}), None).unwrap().is_some());
    server.finish();
    assert_eq!(fs::read(fixture.ready()).unwrap(), payload);
}

#[test]
fn download_cleans_partial_on_checksum_failure() {
    let payload = b"Server will send this corrupted payload";
    let server = HttpServer::start(1, move |_, _, _| response("200 OK", &[], payload));
    let mut fixture = DownloadFixture::new(payload, server.url("/update.exe"));
    fixture.package.sha256 = Some("0".repeat(64));
    assert_eq!(
        fixture.download(Arc::new(|_| {}), None).err(),
        Some("checksum")
    );
    server.finish();
    assert!(!fixture.partial().exists());
}

#[test]
fn download_cache_hit_returns_existing_ready_file_without_network() {
    let payload = b"Pre-existing verified package bytes";
    let fixture = DownloadFixture::new(payload, "http://127.0.0.1:1/nonexistent.exe".into());
    fs::write(fixture.ready(), payload).unwrap();
    let cached = fixture.download(Arc::new(|_| {}), None).unwrap().unwrap();
    assert_eq!(cached.path, fixture.ready());
}

#[test]
fn proxy_parsing_handles_ipv6_percent_encoding_and_protocols() {
    let proxy = update_proxy::parse_proxy_spec("[::1]:8080", None, &[]).unwrap();
    assert_eq!(proxy.protocol(), ureq::ProxyProtocol::Http);
    assert_eq!(proxy.host(), "[::1]");
    assert_eq!(proxy.port(), 8080);

    let proxy = update_proxy::parse_proxy_spec("http://[::1]:8080", None, &[]).unwrap();
    assert_eq!(proxy.protocol(), ureq::ProxyProtocol::Http);
    assert_eq!(proxy.host(), "[::1]");
    assert_eq!(proxy.port(), 8080);

    let proxy = update_proxy::parse_proxy_spec(
        "http://user%40corp:pass%23word@[::1]:8080",
        None,
        &["127.0.0.1"],
    )
    .unwrap();
    assert_eq!(proxy.protocol(), ureq::ProxyProtocol::Http);
    assert_eq!(proxy.host(), "[::1]");
    assert_eq!(proxy.port(), 8080);

    let proxy = update_proxy::parse_proxy_spec(
        "socks5://user%40domain:sec%24ret@127.0.0.1:1080",
        None,
        &[],
    )
    .unwrap();
    assert_eq!(proxy.protocol(), ureq::ProxyProtocol::Socks5);
    assert_eq!(proxy.host(), "127.0.0.1");
    assert_eq!(proxy.port(), 1080);

    let proxy = update_proxy::parse_proxy_spec("::1", None, &[]).unwrap();
    assert_eq!(proxy.host(), "[::1]");

    let proxy = update_proxy::parse_windows_proxy("[::1]:8080", None).unwrap();
    assert_eq!(proxy.host(), "[::1]");
    assert_eq!(proxy.port(), 8080);
}

#[test]
fn content_range_parsing_and_validation() {
    assert_eq!(parse_content_range("bytes 30-63/64"), Some((30, 63, Some(64))));
    assert_eq!(parse_content_range("bytes 0-100/*"), Some((0, 100, None)));
    assert_eq!(parse_content_range("bytes 100-200/500"), Some((100, 200, Some(500))));
    for bad in ["bytes 7-X/20", "bytes 7-5/20", "bytes 1-20/20", "bytes 1-2/x"] {
        assert_eq!(parse_content_range(bad), None);
    }
    assert_eq!(parse_content_range("invalid-header"), None);
    assert_eq!(parse_content_range("bytes */64"), None);
    assert_eq!(parse_content_range("bytes 30/64"), None);
}

#[test]
fn download_falls_back_when_content_range_mismatches() {
    let payload = b"Payload for testing Content-Range mismatch fallback from partial to full!!";
    let server = HttpServer::start(2, move |index, request, _| {
        if index == 0 {
            response(
                "206 Partial Content",
                &[(
                    "Content-Range",
                    format!("bytes 0-{}/{}", payload.len() - 1, payload.len()),
                )],
                payload,
            )
        } else {
            assert!(!request.to_ascii_lowercase().contains("range:"));
            response("200 OK", &[], payload)
        }
    });
    let fixture = DownloadFixture::new(payload, server.url("/update.exe"));
    fs::write(fixture.partial(), &payload[..30]).unwrap();
    let log = UpdateLog::new(&fixture.directory.0);
    assert!(fixture
        .download(Arc::new(|_| {}), Some(&log))
        .unwrap()
        .is_some());
    server.finish();
    assert_eq!(fs::read(fixture.ready()).unwrap(), payload);
    assert!(!fixture.partial().exists());
    assert!(fs::read_to_string(log.directory().join("upgrade.log"))
        .unwrap()
        .contains("download_range_mismatch"));
}

#[test]
fn download_retries_transient_network_error_with_backoff_and_resumes() {
    let payload = b"Robust download retry with automatic resume on transient network glitch!";
    let server = HttpServer::start(2, move |index, request, _| {
        if index == 0 {
            response(
                "200 OK",
                &[("Content-Length", payload.len().to_string())],
                &payload[..25],
            )
        } else {
            assert!(request.to_ascii_lowercase().contains("range: bytes=25-"));
            response(
                "206 Partial Content",
                &[(
                    "Content-Range",
                    format!("bytes 25-{}/{}", payload.len() - 1, payload.len()),
                )],
                &payload[25..],
            )
        }
    });
    let fixture = DownloadFixture::new(payload, server.url("/update.exe"));
    let log = UpdateLog::new(&fixture.directory.0);
    assert!(fixture
        .download(Arc::new(|_| {}), Some(&log))
        .unwrap()
        .is_some());
    server.finish();
    assert_eq!(fs::read(fixture.ready()).unwrap(), payload);
    assert!(fs::read_to_string(log.directory().join("upgrade.log"))
        .unwrap()
        .contains("download_retry_scheduled"));
}

#[test]
fn download_retry_is_cancel_responsive() {
    let directory = TestDirectory::new();
    let cache_dir = directory.0.join("update");
    fs::create_dir_all(&cache_dir).unwrap();

    let package = Package {
        url: "http://127.0.0.1:1/nonexistent.exe".into(),
        size_bytes: Some(100),
        sha256: Some("a".repeat(64)),
        ..Package::default()
    };

    let cancelled = Arc::new(AtomicBool::new(false));
    let cancelled_clone = cancelled.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(20));
        cancelled_clone.store(true, Ordering::Release);
    });

    let sender: Sender = Arc::new(|_| {});
    let started = Instant::now();
    let result = download_logged(&package, &cache_dir, &cancelled, &sender, None, "test_cancel_retry");
    assert!(result.is_ok_and(|r| r.is_none()));
    assert!(started.elapsed() < Duration::from_secs(5));
}
#[test]
fn available_space_reports_non_zero_for_current_dir() {
    let current = std::env::current_dir().unwrap();
    let space = available_space(&current);
    assert!(space.is_some());
    assert!(space.unwrap() > 0);
}

#[test]
fn download_rejects_insufficient_disk_space_upfront() {
    let directory = TestDirectory::new();
    let cache_dir = directory.0.join("update");
    fs::create_dir_all(&cache_dir).unwrap();

    let package = Package {
        url: "http://127.0.0.1:1/huge.exe".into(),
        size_bytes: Some(u64::MAX / 2),
        sha256: Some("b".repeat(64)),
        ..Package::default()
    };

    let cancelled = AtomicBool::new(false);
    let sender: Sender = Arc::new(|_| {});
    let log = UpdateLog::new(&directory.0);
    let result = download_logged(&package, &cache_dir, &cancelled, &sender, Some(&log), "test_space");
    assert!(matches!(result, Err("installer_space")));

    let log_text = fs::read_to_string(log.directory().join("upgrade.log")).unwrap();
    assert!(log_text.contains("download_space_insufficient"));
}

#[test]
fn metadata_fetch_retries_transient_network_error_and_succeeds() {
    use std::io::{BufRead, BufReader};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();

    let server_thread = std::thread::spawn(move || {
        // Attempt 1: read request headers and respond with 500 error (transient network error)
        let (mut stream1, _) = listener.accept().unwrap();
        let mut reader1 = BufReader::new(stream1.try_clone().unwrap());
        let mut line = String::new();
        loop {
            line.clear();
            if reader1.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                break;
            }
        }
        let response1 = "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        stream1.write_all(response1.as_bytes()).unwrap();
        stream1.flush().unwrap();
        drop(stream1);

        // Attempt 2: respond with 200 OK and valid manifest
        let (mut stream2, _) = listener.accept().unwrap();
        let mut reader2 = BufReader::new(stream2.try_clone().unwrap());
        loop {
            line.clear();
            if reader2.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                break;
            }
        }
        let manifest = r#"{"schemaVersion":1,"product":"MindStudio Insight","version":"26.0.8","packages":{}}"#;
        let response2 = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            manifest.len(),
            manifest
        );
        stream2.write_all(response2.as_bytes()).unwrap();
        stream2.flush().unwrap();
    });

    let directory = TestDirectory::new();
    let log = UpdateLog::new(&directory.0);
    let client = agent(Duration::from_secs(5));
    let url = format!("http://127.0.0.1:{port}/meta.json");

    let result = fetch_metadata(&client, &url, Some(&log), "test_meta_retry");
    server_thread.join().unwrap();

    assert!(result.is_ok());
    let bytes = result.unwrap();
    assert!(String::from_utf8_lossy(&bytes).contains("MindStudio Insight"));

    let log_text = fs::read_to_string(log.directory().join("upgrade.log")).unwrap();
    assert!(log_text.contains("metadata_retry_scheduled"));
    assert!(log_text.contains("attempts=2"));
}

#[test]
fn configured_source_security_policy() {
    std::env::set_var("MSINSIGHT_UPDATE_MANIFEST_URL", "https://example.com/test-meta.json");
    let src = configured_source();
    assert_eq!(src, "https://example.com/test-meta.json");
    std::env::remove_var("MSINSIGHT_UPDATE_MANIFEST_URL");
}
#[test]
fn download_completion_transitions_to_downloaded_and_waits_for_explicit_start_to_install() {
    let mut updater = Updater::new(PathBuf::new());
    updater.snapshot.installation_supported = true;
    let directory = TestDirectory::new();
    let package_path = directory.0.join("test-package.exe");
    fs::write(&package_path, b"test package").unwrap();
    let cached = CachedPackage::open(package_path).unwrap();

    let dummy_sender: Sender = Arc::new(|_| {});
    // 1. Downloaded event transitions to Downloaded stage without starting installation
    assert!(!updater.worker_event(WorkerEvent::Downloaded(Ok(Some(cached))), dummy_sender.clone()));
    assert_eq!(updater.snapshot.stage, Stage::Downloaded);
    assert!(!updater.is_coordinating());

    // 2. Cancellation in Downloaded stage cleans up and returns to Available
    updater.request(Request::Cancel, dummy_sender);
    assert_eq!(updater.snapshot.stage, Stage::Available);
    assert!(updater.downloaded.is_none());
}

#[test]
fn candidate_valid_blocks_start_after_failed_check() {
    let mut updater = Updater::new(PathBuf::new());
    updater.snapshot.installation_supported = true;
    updater.update = Some(available());
    updater.snapshot.stage = Stage::Checking;
    updater.invalidate_candidate();

    // Simulate check failure
    updater.worker_event(WorkerEvent::Checked(Err("release_missing")), sender());
    assert_eq!(updater.snapshot.stage, Stage::Error);
    assert_eq!(updater.snapshot.message.as_deref(), Some("release_missing"));
    assert!(!updater.is_candidate_valid());

    // Request::Start should be blocked because candidate_valid is false
    updater.request(Request::Start, sender());
    assert_eq!(updater.snapshot.stage, Stage::Error);
    assert!(!updater.is_coordinating());
}

#[test]
fn gitcode_latest_resolves_and_updates_via_check_logged() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();

    let server = std::thread::spawn(move || {
        for _ in 0..2 {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0u8; 2048];
            let read_len = stream.read(&mut request).unwrap();
            let req_str = String::from_utf8_lossy(&request[..read_len]);

            if req_str.contains("/api/v5/repos/Ascend/msinsight/releases/latest") {
                let release_json = serde_json::json!({
                    "tag_name": "v8.0.0",
                    "release_status": "latest",
                    "prerelease": false,
                    "id": 1001,
                    "assets": [
                        {
                            "name": "update-meta.json",
                            "browser_download_url": format!("http://127.0.0.1:{port}/assets/update-meta.json")
                        }
                    ]
                })
                .to_string();
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    release_json.len(),
                    release_json
                );
                stream.write_all(response.as_bytes()).unwrap();
            } else if req_str.contains("/assets/update-meta.json") {
                let manifest_bytes = include_bytes!("../bundle/update-meta.multiplatform.example.json");
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    manifest_bytes.len()
                );
                stream.write_all(response.as_bytes()).unwrap();
                stream.write_all(manifest_bytes).unwrap();
            }
        }
    });

    let configured = format!(
        "http://127.0.0.1:{port}/api/v5/repos/Ascend/msinsight/releases/latest?type=latest"
    );
    let (result, _) = check_logged(&configured, "7.0.0", None, "test_check_gitcode").unwrap();
    assert!(result.is_some());
    let update = result.unwrap();
    assert_eq!(update.candidate.version, "26.2.0");

    server.join().unwrap();
}

#[test]
fn check_early_return_invalidates_candidate_and_blocks_start() {
    let mut updater = Updater::new(PathBuf::new());
    updater.authorize_candidate_with_fresh_token();
    updater.update = Some(available());
    updater.snapshot.stage = Stage::Available;

    // Trigger check with invalid version -> early return
    updater.current = "not-a-semver".to_owned();
    updater.request(
        Request::Check {
            version: "not-a-semver".to_owned(),
            startup: false,
        },
        sender(),
    );

    assert!(!updater.is_candidate_valid());
    assert_eq!(updater.snapshot.stage, Stage::Error);

    // Start must be blocked because candidate is invalid
    updater.request(Request::Start, sender());
    assert_eq!(updater.snapshot.stage, Stage::Error);
}

#[test]
fn action_token_enforced_on_start() {
    let payload = b"token verification package";
    let server = HttpServer::start(1, move |_, _, _| response("200 OK", &[], payload));
    let fixture = DownloadFixture::new(payload, server.url("/update.exe"));
    let mut updater = fixture.updater_with_candidate();
    let (tx, rx) = std::sync::mpsc::channel();
    let send: Sender = Arc::new(move |event| {
        tx.send(event).unwrap();
    });
    assert_eq!(updater.snapshot.stage, Stage::Available);
    let token = updater
        .snapshot
        .action_token
        .clone()
        .expect("action token required");

    // Invalid token -> rejected, stage stays Available
    updater.request(Request::StartWithToken("wrong_token".to_owned()), sender());
    assert_eq!(updater.snapshot.stage, Stage::Available);

    // Valid token -> accepted, enters Downloading
    updater.request(Request::StartWithToken(token), send);
    assert_eq!(updater.snapshot.stage, Stage::Downloading);
    updater.worker_event(receive_download(&rx), sender());
    assert_eq!(updater.snapshot.stage, Stage::Downloaded);
    server.finish();
}

#[test]
fn validate_start_token_fails_closed_in_all_unauthorized_cases() {
    let mut updater = Updater::new(PathBuf::new());
    assert_eq!(updater.snapshot.action_token, None);

    // action_token is None -> always false
    assert!(!updater.validate_start_token(None));
    assert!(!updater.validate_start_token(Some("any_token")));

    // When candidate checked, action_token is present
    updater.current = "7.0.0".to_owned();
    updater.worker_event(WorkerEvent::Checked(Ok(Some(available()))), sender());
    let token = updater.snapshot.action_token.clone().unwrap();

    // With token set:
    assert!(!updater.validate_start_token(None));
    assert!(!updater.validate_start_token(Some("wrong_token")));
    assert!(updater.validate_start_token(Some(&token)));
}

#[test]
fn action_token_refreshes_on_cancel_and_error_allowing_retry() {
    let payload = b"token retry package";
    let server = HttpServer::start(4, move |index, _, _| {
        if index == 0 {
            response("200 OK", &[], payload)
        } else {
            response("503 Service Unavailable", &[], b"")
        }
    });
    let fixture = DownloadFixture::new(payload, server.url("/update.exe"));
    let mut updater = fixture.updater_with_candidate();
    let (tx, rx) = std::sync::mpsc::channel();
    let send: Sender = Arc::new(move |event| {
        tx.send(event).unwrap();
    });
    let token1 = updater.snapshot.action_token.clone().unwrap();

    // Start consumes token1
    updater.request(Request::StartWithToken(token1.clone()), send.clone());
    assert_eq!(updater.snapshot.stage, Stage::Downloading);
    assert_eq!(updater.snapshot.action_token, None);

    // Cancel download -> transitions to Available and generates new token
    let completed = receive_download(&rx);
    updater.request(Request::Cancel, sender());
    updater.worker_event(completed, sender());
    assert_eq!(updater.snapshot.stage, Stage::Available);
    let token2 = updater
        .snapshot
        .action_token
        .clone()
        .expect("new token generated on cancel");
    assert_ne!(token1, token2);

    // Old token cannot be reused
    assert!(!updater.validate_start_token(Some(&token1)));
    assert!(updater.validate_start_token(Some(&token2)));

    // Start with token2
    updater.request(Request::StartWithToken(token2), send);
    assert_eq!(updater.snapshot.stage, Stage::Downloading);

    // Download error -> transitions to Error and generates new token for retry
    updater.worker_event(receive_download(&rx), sender());
    assert_eq!(updater.snapshot.stage, Stage::Error);
    let token3 = updater
        .snapshot
        .action_token
        .clone()
        .expect("new token generated on download failure for retry");
    assert!(updater.validate_start_token(Some(&token3)));
    assert!(!updater.validate_start_token(None));
    server.finish();
}

#[test]
fn commit_failure_refreshes_action_token_allowing_retry() {
    let directory = TestDirectory::new();
    let marker = directory.0.join("failed_commit.commit");
    let ticket = InstallTicket::reserve(marker.clone()).unwrap();
    fs::remove_file(&marker).unwrap();
    let mut updater = Updater::new(PathBuf::new());
    updater.update = Some(available());
    updater.authorize_candidate_with_fresh_token();
    updater.consume_action_token();

    assert!(!updater.worker_event(WorkerEvent::InstallerStarted(Ok(ticket)), sender()));
    assert_eq!(snapshot(&updater)["message"], "handoff");
    assert_eq!(snapshot(&updater)["stage"], "error");
    assert!(updater.action_token().is_some());
    assert_eq!(updater.action_token(), updater.snapshot.action_token.as_deref());
}

#[test]
fn retry_after_cancelled_or_failed_installer_generates_fresh_task_id() {
    let payload = b"fresh task package";
    let server = HttpServer::start(1, move |_, _, _| response("200 OK", &[], payload));
    let fixture = DownloadFixture::new(payload, server.url("/update.exe"));
    let mut updater = fixture.updater_with_candidate();
    let (tx, rx) = std::sync::mpsc::channel();
    let send: Sender = Arc::new(move |event| {
        tx.send(event).unwrap();
    });
    updater.snapshot.task_id = Some("task-old".to_string());
    updater.refresh_action_token();

    // Cancelled installer clears task_id
    updater.worker_event(WorkerEvent::InstallerStarted(Err("cancelled")), sender());
    assert!(updater.snapshot.task_id.is_none());

    // Next start generates fresh task_id
    let token = updater.action_token().unwrap().to_owned();
    updater.request(Request::StartWithToken(token), send);
    assert!(updater.snapshot.task_id.is_some());
    assert_ne!(updater.snapshot.task_id.as_deref(), Some("task-old"));
    updater.worker_event(receive_download(&rx), sender());
    server.finish();
}

#[test]
fn candidate_and_last_checked_persist_across_restarts() {
    let directory = TestDirectory::new();
    let cache_dir = directory.0.clone();
    let mut updater1 = Updater::new(cache_dir.clone());
    assert_eq!(updater1.snapshot.stage, Stage::Idle);
    assert!(updater1.snapshot.candidate.is_none());
    assert!(updater1.snapshot.last_checked_at.is_none());

    let update = available();
    updater1.worker_event(WorkerEvent::Checked(Ok(Some(update))), sender());
    assert_eq!(updater1.snapshot.stage, Stage::Available);
    assert!(updater1.snapshot.candidate.is_some());
    assert!(updater1.snapshot.last_checked_at.is_some());
    let checked_time = updater1.snapshot.last_checked_at.unwrap();

    // Simulate application restart with the same cache_dir
    let updater2 = Updater::new(cache_dir);
    assert_eq!(updater2.snapshot.stage, Stage::Available);
    assert_eq!(updater2.snapshot.candidate.as_ref().unwrap().version, "26.2.0");
    assert_eq!(updater2.snapshot.last_checked_at, Some(checked_time));
    assert!(updater2.is_candidate_valid());
    assert!(updater2.action_token().is_some());
    assert!(updater2.update.is_some());
}

#[test]
fn downloaded_package_persists_across_restarts_and_retains_downloaded_stage() {
    let directory = TestDirectory::new();
    let cache_dir = directory.0.clone();
    let update_dir = cache_dir.join("update");
    fs::create_dir_all(&update_dir).unwrap();

    let payload = b"test package payload";
    let sha = update_trust::hex(&Sha256::digest(payload));
    let mut updater1 = Updater::new(cache_dir.clone());
    let mut update = available();
    update.package.sha256 = Some(sha.clone());
    update.package.size_bytes = Some(payload.len() as u64);
    let ext = update.package.cache_extension().unwrap();
    let package_path = update_dir.join(format!("package-{}.{}", &sha[..32].to_ascii_lowercase(), ext));
    fs::write(&package_path, payload).unwrap();

    updater1.worker_event(WorkerEvent::Checked(Ok(Some(update))), sender());
    let cached = CachedPackage::open(package_path.clone()).unwrap();
    updater1.worker_event(WorkerEvent::Downloaded(Ok(Some(cached))), sender());
    assert_eq!(updater1.snapshot.stage, Stage::Downloaded);

    // Simulate restart with downloaded package present
    let updater2 = Updater::new(cache_dir);
    assert_eq!(updater2.snapshot.stage, Stage::Downloaded);
    assert!(updater2.downloaded.is_some());
    assert!(updater2.update.is_some());
    assert!(package_path.exists());
}

#[test]
fn transient_check_failure_keeps_verified_package_and_successful_check_clears_error() {
    let directory = TestDirectory::new();
    let cache_dir = directory.0.clone();
    let update_dir = cache_dir.join("update");
    fs::create_dir_all(&update_dir).unwrap();

    let payload = b"verified installer bytes";
    let sha = update_trust::hex(&Sha256::digest(payload));
    let mut updater = Updater::new(cache_dir);
    let mut update = available();
    update.package.sha256 = Some(sha.clone());
    update.package.size_bytes = Some(payload.len() as u64);
    let package_path = update_dir.join(update.package.cache_file_name().unwrap());
    fs::write(&package_path, payload).unwrap();

    updater.snapshot.installation_supported = true;
    updater.worker_event(WorkerEvent::Checked(Ok(Some(update.clone()))), sender());
    let cached = CachedPackage::open(package_path.clone()).unwrap();
    updater.worker_event(WorkerEvent::Downloaded(Ok(Some(cached))), sender());
    assert_eq!(updater.snapshot.stage, Stage::Downloaded);

    // Transient network error during manual check keeps the downloaded package
    updater.worker_event(WorkerEvent::Checked(Err("network")), sender());
    assert_eq!(updater.snapshot.stage, Stage::Error);
    assert_eq!(updater.snapshot.error_stage, Some("check"));
    assert!(package_path.exists());

    // Subsequent successful check for the same release restores Downloaded and clears error
    updater.worker_event(WorkerEvent::Checked(Ok(Some(update))), sender());
    assert_eq!(updater.snapshot.stage, Stage::Downloaded);
    assert_eq!(updater.snapshot.error_stage, None);
    assert_eq!(updater.snapshot.message, None);
    assert!(updater.downloaded.is_some());
    assert!(package_path.exists());
}

#[test]
fn restart_rejects_truncated_package_and_falls_back_to_available() {
    let directory = TestDirectory::new();
    let cache_dir = directory.0.clone();
    let update_dir = cache_dir.join("update");
    fs::create_dir_all(&update_dir).unwrap();

    let mut updater1 = Updater::new(cache_dir.clone());
    let update = available();
    let sha = update.package.sha256.clone().unwrap();
    let ext = update.package.cache_extension().unwrap();
    let package_path = update_dir.join(format!("package-{}.{}", &sha[..32].to_ascii_lowercase(), ext));
    // Write truncated/corrupt bytes that do not match expected sha256/size
    fs::write(&package_path, b"bad").unwrap();

    updater1.worker_event(WorkerEvent::Checked(Ok(Some(update))), sender());
    let updater2 = Updater::new(cache_dir);
    assert_eq!(updater2.snapshot.stage, Stage::Available);
    assert!(updater2.downloaded.is_none());
    assert!(!package_path.exists());
}

#[test]
fn malformed_last_check_sha256_does_not_panic_startup() {
    let directory = TestDirectory::new();
    let cache_dir = directory.0.clone();
    let update_dir = cache_dir.join("update");
    fs::create_dir_all(&update_dir).unwrap();

    let mut updater1 = Updater::new(cache_dir.clone());
    let mut update = available();
    update.package.sha256 = Some("abc".to_owned());
    updater1.worker_event(WorkerEvent::Checked(Ok(Some(update))), sender());

    let updater2 = Updater::new(cache_dir);
    assert_eq!(updater2.snapshot.stage, Stage::Idle);
    assert!(updater2.snapshot.candidate.is_none());
    assert!(updater2.downloaded.is_none());
}

#[test]
fn handle_start_refreshes_action_token_on_unsupported_installation() {
    let mut updater = Updater::new(PathBuf::new());
    updater.snapshot.installation_supported = false;
    let mut update = available();
    update.package.installer_protocol = Some(2);
    updater.update = Some(update);
    updater.authorize_candidate_with_fresh_token();

    updater.request(Request::Start, sender());
    assert_eq!(updater.snapshot.stage, Stage::Error);
    assert_eq!(updater.snapshot.message.as_deref(), Some("platform_installation_pending"));
    // Verify action token is refreshed on synchronous error so user can retry
    assert!(updater.snapshot.action_token.is_some());
    assert!(updater.action_token().is_some());
}

#[test]
fn manifest_redirect_exhaustion_returns_manifest_without_retry() {
    let server = HttpServer::start(6, |index, _request, port| {
        let next = format!("http://127.0.0.1:{port}/r{}", index + 1);
        response("302 Found", &[("Location", next)], &[])
    });
    let url = server.url("/update-meta.json");
    let client: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into();
    let result = super::update_source::fetch_document_with_retry(
        &client,
        &url,
        1024,
        false,
        None,
        "req-redirect",
        std::time::Instant::now() + Duration::from_secs(5),
        5,
    );
    assert_eq!(result, Err("manifest"));
}

#[test]
fn proxy_handles_uppercase_schemes_windows_prefixes_and_macos_ipv6() {
    let upper = super::update_proxy::parse_proxy_spec("HTTP://proxy.corp:8080", None, &[]);
    assert_eq!(upper.as_ref().map(|p| p.uri().to_string()).as_deref(), Some("http://proxy.corp:8080/"));

    let win = super::update_proxy::parse_windows_proxy("HTTP=proxy.corp:8080;HTTPS=proxy.corp:8443", None);
    assert_eq!(win.as_ref().map(|p| p.uri().to_string()).as_deref(), Some("http://proxy.corp:8443/"));

    let scutil = "\
<dictionary> {
  HTTPSEnable : 1
  HTTPSProxy : ::1
  HTTPSPort : 8443
}";
    let mac = super::update_proxy::parse_macos_scutil_proxy(scutil);
    assert_eq!(mac.as_ref().map(|p| p.uri().to_string()).as_deref(), Some("http://[::1]:8443/"));
}

#[test]
fn download_oversized_size_bytes_returns_installer_space_without_panic() {
    let dir = TestDirectory::new();
    let mut pkg = available().package;
    pkg.size_bytes = Some(u64::MAX);
    let cancel = AtomicBool::new(false);
    let result = super::update_download::download_logged(
        &pkg,
        &dir.0,
        &cancel,
        &sender(),
        None,
        "t-oversize",
    );
    assert!(matches!(result, Err("installer_space")));
}

#[test]
fn update_log_retains_offset_and_content_range() {
    let dir = TestDirectory::new();
    let log = UpdateLog::new(&dir.0);
    log.record(
        "download_range_mismatch",
        serde_json::json!({
            "taskId": "t4",
            "offset": 1234,
            "contentRange": "bytes 0-10/100",
            "attempt": 1
        }),
    );
    let content = fs::read_to_string(dir.0.join("upgrade-logs").join("upgrade.log")).unwrap();
    assert!(content.contains("offset=1234"));
    assert!(content.contains("contentRange=\"bytes 0-10/100\""));
}

#[test]
fn second_window_cannot_commit_after_authorization_is_withdrawn() {
    let fixture = DownloadFixture::new(b"two windows", "https://example.invalid/p.exe".into());
    let mut updater = fixture.updater_with_candidate();
    let (writer, _) = crate::update_support::begin_persisted_check(&fixture.cache).unwrap();
    assert!(matches!(updater.lock_install_authorization(), Err("cache_check_busy")));
    drop(writer);
    let ticket = InstallTicket::reserve(fixture.cache.join("pending.commit")).unwrap();
    assert!(!updater.worker_event(WorkerEvent::InstallerStarted(Ok(ticket)), sender()));
    assert_eq!(updater.snapshot.message.as_deref(), Some("cache_check_again"));
    assert!(updater.action_token().is_none());
}

#[test]
fn failed_withdrawal_write_cannot_restore_old_restart_authorization() {
    let fixture = DownloadFixture::new(b"installer", "https://example.invalid/update.exe".into());
    let mut updater = fixture.updater_with_candidate();
    let cache = &fixture.cache;
    assert!(load_persisted_check(cache).unwrap().candidate.is_some());
    let (guard, _) = crate::update_support::begin_persisted_check(cache).unwrap();
    updater.cache_check_lock = Some(guard);
    assert!(crate::update_support::begin_persisted_check(cache).is_err());
    fs::create_dir(cache.join(format!("last_check.json.tmp.{}", std::process::id()))).unwrap();
    updater.worker_event(WorkerEvent::Checked(Err("release_auth")), sender());
    assert!(load_persisted_check(cache).is_none());
    assert!(Updater::new(fixture.directory.0.clone()).update.is_none());
}

#[test]
fn restart_keeps_cached_bytes_but_not_install_authorization_after_inconclusive_check() {
    for complete in [true, false] {
        let bytes = b"verified installer bytes";
        let fixture = DownloadFixture::new(bytes, "https://127.0.0.1:1/no-download".into());
        let mut updater = fixture.updater_with_candidate();
        let candidate = updater.update.clone().unwrap();
        let path = if complete { fixture.ready() } else { fixture.partial() };
        let expected = if complete { &bytes[..] } else { &bytes[..5] };
        fs::write(&path, expected).unwrap();
        let (guard, _) = crate::update_support::begin_persisted_check(&fixture.cache).unwrap();
        updater.cache_check_lock = Some(guard);
        if !complete {
            updater.worker_event(WorkerEvent::Checked(Err("network")), sender());
        }
        drop(updater);
        let mut restarted = Updater::new(fixture.directory.0.clone());
        assert!(restarted.action_token().is_none());
        assert!(restarted.update.is_none());
        assert_eq!(fs::read(&path).unwrap(), expected);
        restarted.worker_event(WorkerEvent::Checked(Ok(Some(candidate))), sender());
        if complete {
            let (tx, rx) = std::sync::mpsc::channel();
            let events: Sender = Arc::new(move |event| tx.send(event).unwrap());
            restarted.request(Request::Start, events);
            assert!(matches!(receive_download(&rx), WorkerEvent::Downloaded(Ok(Some(_)))));
        }
        assert_eq!(fs::read(path).unwrap(), expected);
    }
}

#[test]
fn retained_partial_resumes_at_existing_offset_after_fresh_confirmation() {
    let bytes = b"abcdefghi";
    let server = HttpServer::start(1, |_, request, _| {
        assert!(request.to_ascii_lowercase().contains("range: bytes=3-"));
        response("206 Partial Content", &[("Content-Range", "bytes 3-8/9".into())], b"defghi")
    });
    let fixture = DownloadFixture::new(bytes, server.url("/update.exe"));
    let updater = fixture.updater_with_candidate();
    let candidate = updater.update.clone().unwrap();
    fs::write(fixture.partial(), &bytes[..3]).unwrap();
    drop(crate::update_support::begin_persisted_check(&fixture.cache).unwrap());
    drop(updater);
    let mut restarted = Updater::new(fixture.directory.0.clone());
    assert!(restarted.action_token().is_none());
    restarted.worker_event(WorkerEvent::Checked(Ok(Some(candidate))), sender());
    let (tx, rx) = std::sync::mpsc::channel();
    restarted.request(Request::Start, Arc::new(move |e| tx.send(e).unwrap()));
    assert!(matches!(receive_download(&rx), WorkerEvent::Downloaded(Ok(Some(_)))));
    assert_eq!(fs::read(fixture.ready()).unwrap(), bytes);
    assert_eq!(server.finish().len(), 1);
}

#[test]
fn withdrawal_after_interrupted_check_reclaims_unauthorized_complete_package() {
    let fixture = DownloadFixture::new(b"cached", "https://example.invalid/pkg.exe".into());
    let updater = fixture.updater_with_candidate();
    fs::write(fixture.ready(), b"cached").unwrap();
    fs::write(fixture.partial(), b"ca").unwrap();
    drop(crate::update_support::begin_persisted_check(&fixture.cache).unwrap());
    drop(updater);
    let mut restarted = Updater::new(fixture.directory.0.clone());
    assert!(fixture.ready().is_file());
    restarted.worker_event(WorkerEvent::Checked(Err("release_state")), sender());
    assert!(!fixture.ready().exists());
    assert!(!fixture.partial().exists());
    assert!(restarted.action_token().is_none());
}

#[test]
fn offline_startup_check_preserves_verified_downloaded_package() {
    let fixture = DownloadFixture::new(b"installer-payload", "https://example.invalid/pkg.exe".to_owned());
    let mut updater = fixture.updater_with_candidate();
    fs::write(fixture.ready(), b"installer-payload").unwrap();
    updater.downloaded = Some(CachedPackage::open(fixture.ready()).unwrap());
    updater.snapshot.stage = Stage::Downloaded;
    updater.snapshot.installation_supported = true;
    updater.snapshot.source = "startup";
    updater.check_flight = CheckFlight::InFlight {
        request_id: "check-startup".into(),
        had_downloaded: true,
    };
    updater.invalidate_candidate();

    updater.worker_event(WorkerEvent::Checked(Err("network")), sender());
    assert_eq!(updater.snapshot.stage, Stage::Downloaded);
    assert!(updater.is_candidate_valid());
    assert!(updater.action_token().is_some());
    assert!(updater.snapshot.action_token.is_some());
    assert!(updater.snapshot.message.is_none());

    // Non-transient startup check errors (e.g., release withdrawn / missing) must NOT restore Downloaded.
    updater.snapshot.source = "startup";
    updater.snapshot.stage = Stage::Downloaded;
    updater.check_flight = CheckFlight::InFlight {
        request_id: "check-withdrawn".into(),
        had_downloaded: true,
    };
    updater.worker_event(WorkerEvent::Checked(Err("release_missing")), sender());
    assert_eq!(updater.snapshot.stage, Stage::Error);
    assert_eq!(updater.snapshot.message.as_deref(), Some("release_missing"));
    assert!(!updater.is_candidate_valid());

    let reopened = Updater::new(updater.cache_dir.clone());
    assert!(reopened.update.is_none() && reopened.action_token().is_none());

    // Manual check failure still reports check error.
    updater.snapshot.source = "manual";
    updater.check_flight = CheckFlight::InFlight {
        request_id: "check-manual".into(),
        had_downloaded: true,
    };
    updater.worker_event(WorkerEvent::Checked(Err("network")), sender());
    assert_eq!(updater.snapshot.stage, Stage::Error);
    assert_eq!(updater.snapshot.error_stage, Some("check"));
    assert_eq!(updater.snapshot.message.as_deref(), Some("network"));
}

#[test]
fn update_error_round_trips_wire_codes_and_package_invalidation() {
    for code in [
        "version",
        "release_withdrawn",
        "platform_installation_pending",
        "installer_protocol",
        "installer",
        "package",
        "handoff",
        "source",
        "cancelled",
        "checksum",
        "checksum_missing",
        "installer_signature",
        "installer_layout",
        "installer_mount",
        "network",
        "manifest",
        "release",
        "write",
        "prepare_write",
        "installer_space",
        "authorization",
        "install_location",
        "custom_unknown_code",
    ] {
        assert_eq!(UpdateError::from_code(code).as_code(), code);
    }
    assert_eq!(UpdateError::from_code("prepare_write"), UpdateError::PrepareWrite);
    assert!(UpdateError::Checksum.invalidates_cached_package());
    assert!(UpdateError::InstallerMount.invalidates_cached_package());
    assert!(!UpdateError::Network.invalidates_cached_package());
    assert!(!UpdateError::Authorization.invalidates_cached_package());
}

#[test]
fn transient_manual_check_failure_preserves_downloaded_package_and_action_token() {
    let dir = std::env::temp_dir().join(format!(
        "msinsight-manual-offline-preserve-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    let pkg_path = dir.join("update").join("pkg.exe");
    fs::create_dir_all(pkg_path.parent().unwrap()).unwrap();
    fs::write(&pkg_path, b"payload").unwrap();

    let mut updater = Updater::new(dir.clone());
    let update = AvailableUpdate {
        candidate: Candidate {
            version: "26.2.0".into(),
            published_at: Some("2026-11-25".into()),
            notes: "notes".into(),
            notes_en: None,
            size_bytes: Some(7),
            release_url: None,
        },
        package: fixture_package(b"payload"),
        ignored_components: 0,
        metadata: Vec::new(),
    };
    updater.worker_event(WorkerEvent::Checked(Ok(Some(update))), sender());
    let cached = CachedPackage::open(pkg_path).unwrap();
    updater.snapshot.stage = Stage::Downloading;
    updater.worker_event(WorkerEvent::Downloaded(Ok(Some(cached))), sender());
    assert_eq!(updater.snapshot.stage, Stage::Downloaded);
    assert!(updater.action_token().is_some());

    updater.snapshot.source = "manual".into();
    updater.snapshot.stage = Stage::Checking;
    updater.check_flight = CheckFlight::InFlight {
        request_id: "req-manual".into(),
        had_downloaded: true,
    };
    updater.worker_event(WorkerEvent::Checked(Err("network")), sender());
    assert_eq!(updater.snapshot.stage, Stage::Downloaded);
    assert!(updater.snapshot.message.is_none());
    assert!(updater.snapshot.error_stage.is_none());
    assert!(updater.action_token().is_some());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn package_download_404_fails_immediately_without_network_retries() {
    let server = HttpServer::start(1, |_, _, _| response("404 Not Found", &[], b""));
    let fixture = DownloadFixture::new(b"expected payload", server.url("/missing.exe"));
    let mut updater = fixture.updater_with_candidate();
    let (tx, rx) = std::sync::mpsc::channel();
    updater.request(
        Request::StartWithToken(updater.snapshot.action_token.clone().unwrap()),
        Arc::new(move |event| {
            tx.send(event).unwrap();
        }),
    );
    updater.worker_event(receive_download(&rx), sender());
    assert_eq!(updater.snapshot.stage, Stage::Error);
    assert_eq!(updater.snapshot.error_stage, Some("update"));
    assert_eq!(updater.snapshot.message.as_deref(), Some("download"));
    assert_eq!(server.finish().len(), 1);
}
