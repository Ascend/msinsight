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
use super::*;

#[test]
fn unsigned_validation_policy_is_not_an_ipc_command() {
    for message in ["updater|unsigned|true", "updater|validationOnly|true", "updater|skip-signature"] {
        assert!(Request::parse(message).is_none());
    }
}

fn candidate() -> AvailableUpdate {
    parse_manifest(
        include_bytes!("../bundle/update-meta.multiplatform.example.json"),
        &semver::Version::parse("7.0.0").unwrap(),
    )
    .unwrap()
    .unwrap()
}

fn no_worker() -> Sender {
    Arc::new(|_| panic!("An unavailable installer must not schedule any work"))
}

#[test]
fn product_version_is_bound_to_build_metadata_not_the_renderer() {
    assert_eq!(
        build_product_version(r#"{"version":"26.2.0"}"#).unwrap(),
        "26.2.0"
    );
    assert!(build_product_version(r#"{"version":"7.0.RC1"}"#).is_ok());
    for invalid in
        [r#"{}"#, r#"{"version":1}"#, r#"{"version":"invalid"}"#, "bad json"]
    {
        assert_eq!(build_product_version(invalid), Err("version"));
    }
    let mut updater = Updater::new(PathBuf::new());
    assert_eq!(
        updater.current,
        build_product_version(include_str!(
            "../../modules/framework/src/version_info.json"
        ))
        .unwrap()
    );
    updater.current.clear();
    updater.request(
        Request::Check { version: "999.0.0".into(), startup: false },
        no_worker(),
    );
    assert_eq!(updater.snapshot.message.as_deref(), Some("version"));
    assert_eq!(updater.snapshot.source, "manual");
    assert!(updater.current.is_empty());
}

#[test]
fn unsupported_installation_is_blocked_before_download_or_preparation() {
    let mut updater = Updater::new(PathBuf::new());
    updater.update = Some(candidate());
    updater.snapshot.candidate = Some(candidate().candidate);
    updater.snapshot.stage = Stage::Available;
    updater.snapshot.installation_supported = false;
    updater.request(Request::Start, no_worker());
    assert!(matches!(updater.snapshot.stage, Stage::Error));
    assert_eq!(
        updater.snapshot.message.as_deref(),
        Some("platform_installation_pending")
    );
    assert!(updater.snapshot.task_id.is_none());
    assert!(updater.cancellation.is_none());
    assert!(!updater.is_coordinating());
}

#[test]
fn a_late_download_cannot_bypass_the_platform_installation_gate() {
    let directory = std::env::temp_dir().join(format!(
        "msinsight-bridge-test-{}-{}",
        std::process::id(),
        identifier("cache"),
    ));
    fs::create_dir(&directory).unwrap();
    let path = directory.join("inert-package.zip");
    fs::write(&path, b"synthetic package; never executed").unwrap();
    let mut updater = Updater::new(PathBuf::new());
    updater.snapshot.installation_supported = false;
    assert!(!updater.worker_event(
        WorkerEvent::Downloaded(Ok(Some(
            CachedPackage::open(path.clone()).unwrap()
        ))),
        no_worker(),
    ));
    assert_eq!(
        updater.snapshot.message.as_deref(),
        Some("platform_installation_pending")
    );
    assert!(updater.downloaded.is_some() && path.is_file());
    assert!(!updater.is_coordinating());
    drop(updater);
    assert!(directory
        .canonicalize()
        .unwrap()
        .starts_with(std::env::temp_dir().canonicalize().unwrap()));
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn bridge_capability_is_separate_from_installation_capability() {
    assert!(bridge_supported());
    let script = initialization_script();
    assert!(script.contains("window.self === window.top"));
    assert!(script.contains("window.msinsightUpdaterSupported = true;"));
    assert!(script.contains("window.msinsightUpdaterSupported = false;"));
    assert!(!script.contains("Object.defineProperty(window, 'top'"));
    let snapshot: serde_json::Value =
        serde_json::from_str(&Updater::new(PathBuf::new()).json()).unwrap();
    assert_eq!(
        snapshot["installationSupported"],
        install_control::installation_supported()
    );
}

#[test]
fn persisted_check_round_trips_and_atomically_replaces_in_same_update_directory() {
    let dir = std::env::temp_dir().join(format!(
        "msinsight-persisted-check-{}-{}",
        std::process::id(),
        line!()
    ));
    let _ = fs::remove_dir_all(&dir);
    save_persisted_check(&dir, "source".into(), 100, None, None).unwrap();
    let first = load_persisted_check(&dir).expect("first persisted check");
    assert_eq!(first.last_checked_at, 100);
    save_persisted_check(&dir, "source".into(), 200, None, None).unwrap();
    let second = load_persisted_check(&dir).expect("second persisted check");
    assert_eq!(second.last_checked_at, 200);
    assert!(!dir
        .join(format!("last_check.json.tmp.{}", std::process::id()))
        .exists());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_shared_event_can_move_file_drops_and_updates_between_threads() {
    let (send, receive) = std::sync::mpsc::channel();
    let worker = thread::spawn(move || {
        send.send(AppEvent::FileDrop(PathBuf::from("input.pt.trace.json")))
            .unwrap();
        send.send(AppEvent::UpdateWorker(WorkerEvent::Checked(Ok(None))))
            .unwrap();
    });
    assert!(matches!(receive.recv().unwrap(), AppEvent::FileDrop(_)));
    assert!(matches!(
        receive.recv().unwrap(),
        AppEvent::UpdateWorker(WorkerEvent::Checked(Ok(None)))
    ));
    worker.join().unwrap();
}

#[test]
fn shared_state_script_embeds_only_a_serialized_snapshot() {
    let mut updater = Updater::new(PathBuf::new());
    let mut update = candidate();
    update.candidate.notes =
        "Text ');throw new Error(); // </script>\n\"".into();
    updater.snapshot.candidate = Some(update.candidate);
    let script = updater.state_script();
    let json = script
        .strip_prefix(
            "window.dispatchEvent(new CustomEvent('msinsight:update', {detail:",
        )
        .unwrap()
        .strip_suffix("}));")
        .unwrap();
    let state: serde_json::Value = serde_json::from_str(json).unwrap();
    assert_eq!(
        state["candidate"]["notes"],
        "Text ');throw new Error(); // </script>\n\""
    );
    assert!(state["installationSupported"].is_boolean());
}

#[test]
fn history_commands_have_no_url_arguments_and_never_start_an_installation() {
    assert!(matches!(Request::parse("updater|history"), Some(Request::History { refresh: false })));
    assert!(matches!(Request::parse("updater|history|refresh"), Some(Request::History { refresh: true })));
    assert!(Request::parse("updater|history|https://untrusted.invalid").is_none());
    let mut updater = Updater::new(PathBuf::new());
    updater.snapshot.stage = Stage::Downloading;
    updater.snapshot.received = 123;
    updater.request_history(String::new(), false, no_worker());
    assert_eq!(updater.snapshot.history.stage, "disabled");
    assert!(matches!(updater.snapshot.stage, Stage::Downloading));
    assert_eq!(updater.snapshot.received, 123);
    updater.request_history("http://example.invalid/meta.json".into(), false, no_worker());
    assert_eq!(updater.snapshot.history.stage, "error");
    assert_eq!(updater.snapshot.history.message, Some("source"));
    assert!(matches!(updater.snapshot.stage, Stage::Downloading));
}

#[test]
fn history_deduplicates_pending_requests_and_reuses_results_for_the_same_source() {
    let mut updater = Updater::new(PathBuf::new());
    updater.history_source = "https://example.invalid/meta.json".into();
    for stage in ["loading", "ready", "empty", "unavailable"] {
        updater.snapshot.history.stage = stage;
        updater.request_history(updater.history_source.clone(), false, no_worker());
        assert_eq!(updater.snapshot.history.stage, stage);
    }
}

#[test]
fn persisted_check_with_malformed_sha_or_url_is_ignored_without_panicking() {
    let dir = std::env::temp_dir().join(format!(
        "msinsight-malformed-check-{}",
        std::process::id()
    ));
    let update_dir = dir.join("update");
    let _ = fs::create_dir_all(&update_dir);
    let malformed = serde_json::json!({
        "lastCheckedAt": 1700000000u64,
        "candidate": {
            "version": "99.0.0",
            "publishedAt": "2026-11-25",
            "notes": "note",
            "notesEn": null,
            "sizeBytes": 1024,
            "releaseUrl": null
        },
        "update": {
            "candidate": {
                "version": "99.0.0",
                "publishedAt": "2026-11-25",
                "notes": "note",
                "notesEn": null,
                "sizeBytes": 1024,
                "releaseUrl": null
            },
            "package": {
                "url": "https://example.invalid/pkg.exe",
                "sha256": "short",
                "sizeBytes": 1024,
                "fileName": "MindStudio-Insight.exe",
                "format": "nsis",
                "installerProtocol": 2
            },
            "ignoredComponents": 0
        }
    });
    fs::write(
        update_dir.join("last_check.json"),
        serde_json::to_vec(&malformed).unwrap(),
    )
    .unwrap();
    let updater = Updater::new(dir.clone());
    assert_eq!(updater.snapshot.stage, Stage::Idle);
    assert!(updater.snapshot.candidate.is_none());
    assert!(updater.action_token().is_none());
    let _ = fs::remove_dir_all(&dir);
}

fn known_history() -> Vec<Release> {
    release_history::parse_history(
        br#"{"schemaVersion":1,"productId":"msinsight","releases":[{"version":"26.1.0"}]}"#,
    ).unwrap()
}

#[test]
fn failed_check_finishes_pending_history_with_or_without_previous_releases() {
    for has_history in [false, true] {
        let mut updater = Updater::new(PathBuf::new());
        updater.snapshot.stage = Stage::Checking;
        updater.history_source = configured_source();
        if has_history {
            updater.snapshot.history.stage = "error";
            updater.snapshot.history.releases = known_history();
        }
        updater.request(Request::History { refresh: false }, no_worker());
        assert_eq!(updater.snapshot.history.stage, "loading");
        updater.worker_event(WorkerEvent::Checked(Err("network")), no_worker());
        assert!(!updater.history_pending_from_check);
        let history = &updater.snapshot.history;
        if has_history {
            assert_eq!(history.stage, "ready");
            assert_eq!(history.releases[0].version, "26.1.0");
            assert_eq!(history.message, None);
        } else {
            assert_eq!(history.stage, "error");
            assert_eq!(history.message, Some("network"));
        }
    }
}

#[test]
fn failed_history_refresh_keeps_same_source_releases_until_history_url_is_removed() {
    let mut updater = Updater::new(PathBuf::new());
    updater.worker_event(WorkerEvent::Checked(Ok(Some(candidate()))), no_worker());
    let token = updater.action_token().unwrap().to_owned();
    updater.history_source = configured_source();
    updater.snapshot.history.releases = known_history();
    for (result, stage) in [(Err("network"), "error"), (Ok(None), "unavailable")] {
        updater.history_request = Some("refresh".into());
        updater.worker_event(WorkerEvent::HistoryLoaded {
            request: "refresh".into(), source: configured_source(), result,
        }, no_worker());
        assert_eq!(updater.snapshot.stage, Stage::Available);
        assert_eq!(updater.snapshot.candidate.as_ref().unwrap().version, "26.2.0");
        assert!(updater.validate_start_token(Some(&token)));
        let history = &updater.snapshot.history;
        assert_eq!(history.stage, stage);
        if stage == "error" {
            assert_eq!(history.message, Some("network"));
            assert_eq!(history.releases[0].version, "26.1.0");
        }
    }
    assert!(updater.snapshot.history.releases.is_empty());
}

#[test]
fn invalid_or_changed_source_clears_history_and_supersedes_pending_work() {
    for source in ["", "http://example.invalid/meta", "https://other.invalid/meta"] {
        let mut updater = Updater::new(PathBuf::new());
        updater.snapshot.stage = Stage::Checking;
        updater.history_source = configured_source();
        updater.snapshot.history.releases = known_history();
        updater.history_request = Some("old".into());
        updater.request_history(source.into(), false, no_worker());
        assert!(updater.snapshot.history.releases.is_empty());
        assert!(updater.history_request.is_none());
        assert_eq!(updater.history_pending_from_check, source.starts_with("https:"));
    }
}

#[test]
fn stale_history_results_cannot_replace_the_current_request_or_update_state() {
    let mut updater = Updater::new(PathBuf::new());
    updater.snapshot.stage = Stage::Error;
    updater.snapshot.message = Some("checksum".into());
    updater.history_request = Some("new".into());
    updater.snapshot.history.stage = "loading";
    updater.worker_event(WorkerEvent::HistoryLoaded {
        request: "old".into(), source: configured_source(), result: Ok(Some(Vec::new())),
    }, no_worker());
    assert_eq!(updater.snapshot.history.stage, "loading");
    updater.worker_event(WorkerEvent::HistoryLoaded {
        request: "new".into(), source: configured_source(), result: Err("network"),
    }, no_worker());
    assert_eq!(updater.snapshot.history.stage, "error");
    assert_eq!(updater.snapshot.message.as_deref(), Some("checksum"));
    assert!(matches!(updater.snapshot.stage, Stage::Error));
}
