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
use serde_json::json;
use crate::updater::test_http::{response, HttpServer};

const LATEST_PATH: &str = "/api/v5/repos/Ascend/msinsight/releases/latest?type=latest";

fn client() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into()
}

fn release_response(port: u16, version: &str, asset: &str) -> Vec<u8> {
    let release = json!({
        "tag_name": format!("v{version}"), "release_status": "latest",
        "prerelease": false, "id": 999,
        "assets": [{"name": "update-meta.json", "browser_download_url": format!("http://127.0.0.1:{port}{asset}")}]
    });
    response("200 OK", &[], release.to_string().as_bytes())
}

#[test]
fn parse_source_recognizes_gitcode_latest_url() {
    let source = parse_source(
        "https://api.gitcode.com/api/v5/repos/Ascend/msinsight/releases/latest?type=latest",
    )
    .unwrap();
    match source {
        UpdateSource::GitCodeLatest {
            api_url,
            owner,
            repo,
        } => {
            assert_eq!(
                api_url.as_str(),
                "https://api.gitcode.com/api/v5/repos/Ascend/msinsight/releases/latest?type=latest"
            );
            assert_eq!(owner, "Ascend");
            assert_eq!(repo, "msinsight");
        }
        _ => panic!("Expected GitCodeLatest"),
    }

    // Also verify gitcode.com domain with /api/v5/repos/ path is normalized to api.gitcode.com
    let normalized = parse_source(
        "https://gitcode.com/api/v5/repos/Ascend/msinsight/releases/latest?type=latest",
    )
    .unwrap();
    match normalized {
        UpdateSource::GitCodeLatest {
            api_url,
            owner,
            repo,
        } => {
            assert_eq!(
                api_url.as_str(),
                "https://api.gitcode.com/api/v5/repos/Ascend/msinsight/releases/latest?type=latest"
            );
            assert_eq!(owner, "Ascend");
            assert_eq!(repo, "msinsight");
        }
        _ => panic!("Expected GitCodeLatest"),
    }
}

#[test]
fn parse_source_rejects_gitcode_without_type_latest() {
    assert_eq!(
        parse_source("https://api.gitcode.com/api/v5/repos/Ascend/msinsight/releases/latest"),
        Err("release_source")
    );
    assert_eq!(
        parse_source("https://gitcode.com/api/v5/repos/Ascend/msinsight/releases/latest"),
        Err("release_source")
    );
    assert_eq!(
        parse_source(
            "https://api.gitcode.com/api/v5/repos/Ascend/msinsight/releases/latest?type=updated"
        ),
        Err("release_source")
    );
}

#[test]
fn parse_source_rejects_gitcode_with_extra_query_or_credentials() {
    assert_eq!(
        parse_source(
            "https://api.gitcode.com/api/v5/repos/Ascend/msinsight/releases/latest?type=latest&access_token=foo"
        ),
        Err("release_source")
    );
    assert_eq!(
        parse_source(
            "https://user:pass@api.gitcode.com/api/v5/repos/Ascend/msinsight/releases/latest?type=latest"
        ),
        Err("source")
    );
}

#[test]
fn parse_source_rejects_gitcode_unsupported_path_or_traversal() {
    assert_eq!(
        parse_source(
            "https://api.gitcode.com/api/v5/repos/Ascend/msinsight/releases/tags/v1.0.0"
        ),
        Err("release_source")
    );
    assert_eq!(
        parse_source(
            "https://api.gitcode.com/api/v5/repos/../msinsight/releases/latest?type=latest"
        ),
        Err("release_source")
    );
    assert_eq!(
        parse_source(
            "https://api.gitcode.com/api/v5/repos/Ascend//releases/latest?type=latest"
        ),
        Err("release_source")
    );
}

#[test]
fn parse_source_recognizes_direct_manifest_url() {
    let source = parse_source("https://updates.example.invalid/release/latest/meta.json").unwrap();
    match source {
        UpdateSource::DirectManifest { url } => {
            assert_eq!(
                url.as_str(),
                "https://updates.example.invalid/release/latest/meta.json"
            );
        }
        _ => panic!("Expected DirectManifest"),
    }
}

#[test]
fn parse_source_rejects_invalid_urls() {
    assert_eq!(parse_source("not a url"), Err("source"));
    assert_eq!(parse_source("ftp://example.invalid/meta.json"), Err("source"));
}

fn assert_selected_asset(names: &[&str], expected: &str) {
    let assets: Vec<_> = names
        .iter()
        .map(|name| {
            json!({
                "name": name, "browser_download_url": format!("https://gitcode.com/download/{name}")
            })
        })
        .collect();
    let payload = json!({"tag_name": "v2.0.0", "release_status": "latest", "prerelease": false, "id": 12345, "assets": assets});
    let (url, identity, count) =
        parse_gitcode_release(&serde_json::to_vec(&payload).unwrap()).unwrap();
    assert_eq!(
        url.as_str(),
        format!("https://gitcode.com/download/{expected}")
    );
    assert_eq!(identity.tag, "v2.0.0");
    assert_eq!(identity.id.as_deref(), Some("12345"));
    assert_eq!(count, names.len());
}

#[test]
fn parse_gitcode_release_selects_update_meta_json() {
    assert_selected_asset(&["other.tar.gz", "update-meta.json"], "update-meta.json");
}

#[test]
fn parse_gitcode_release_supports_legacy_updatemeta_json_fallback() {
    assert_selected_asset(&["other.tar.gz", "updatemeta.json"], "updatemeta.json");
}

#[test]
fn parse_gitcode_release_prefers_canonical_when_both_manifests_present() {
    assert_selected_asset(&["updatemeta.json", "update-meta.json"], "update-meta.json");
}

#[test]
fn parse_gitcode_release_rejects_missing_or_ambiguous_asset() {
    let no_asset = json!({
        "tag_name": "v2.0.0",
        "release_status": "latest",
        "prerelease": false,
        "assets": []
    });
    assert_eq!(
        parse_gitcode_release(&serde_json::to_vec(&no_asset).unwrap()),
        Err("release_asset_missing")
    );

    let dup_canonical = json!({
        "tag_name": "v2.0.0",
        "release_status": "latest",
        "prerelease": false,
        "assets": [
            { "name": "update-meta.json", "browser_download_url": "https://gitcode.com/1/update-meta.json" },
            { "name": "update-meta.json", "browser_download_url": "https://gitcode.com/2/update-meta.json" }
        ]
    });
    assert_eq!(
        parse_gitcode_release(&serde_json::to_vec(&dup_canonical).unwrap()),
        Err("release_asset_ambiguous")
    );

    let dup_legacy = json!({
        "tag_name": "v2.0.0",
        "release_status": "latest",
        "prerelease": false,
        "assets": [
            { "name": "updatemeta.json", "browser_download_url": "https://gitcode.com/1/updatemeta.json" },
            { "name": "updatemeta.json", "browser_download_url": "https://gitcode.com/2/updatemeta.json" }
        ]
    });
    assert_eq!(
        parse_gitcode_release(&serde_json::to_vec(&dup_legacy).unwrap()),
        Err("release_asset_ambiguous")
    );
}

#[test]
fn parse_gitcode_release_rejects_prerelease_and_non_latest_status() {
    let prerelease = json!({
        "tag_name": "v2.0.0",
        "release_status": "latest",
        "prerelease": true,
        "assets": [{ "name": "update-meta.json", "browser_download_url": "https://gitcode.com/update-meta.json" }]
    });
    assert_eq!(
        parse_gitcode_release(&serde_json::to_vec(&prerelease).unwrap()),
        Err("release_state")
    );

    let pre_status = json!({
        "tag_name": "v2.0.0",
        "release_status": "pre",
        "prerelease": false,
        "assets": [{ "name": "update-meta.json", "browser_download_url": "https://gitcode.com/update-meta.json" }]
    });
    assert_eq!(
        parse_gitcode_release(&serde_json::to_vec(&pre_status).unwrap()),
        Err("release_state")
    );
}

#[test]
fn parse_gitcode_release_rejects_malformed_json_or_invalid_asset_url() {
    assert_eq!(parse_gitcode_release(b"not json"), Err("release_api"));

    let bad_url = json!({
        "tag_name": "v2.0.0",
        "release_status": "latest",
        "prerelease": false,
        "assets": [{ "name": "update-meta.json", "browser_download_url": "javascript:alert(1)" }]
    });
    assert_eq!(
        parse_gitcode_release(&serde_json::to_vec(&bad_url).unwrap()),
        Err("release_source")
    );

    let untrusted_host = json!({
        "tag_name": "v2.0.0",
        "release_status": "latest",
        "prerelease": false,
        "assets": [{ "name": "update-meta.json", "browser_download_url": "https://evil.example.com/update-meta.json" }]
    });
    assert_eq!(
        parse_gitcode_release(&serde_json::to_vec(&untrusted_host).unwrap()),
        Err("release_source")
    );
}

#[test]
fn resolve_and_fetch_end_to_end_gitcode_mock() {
    let server = HttpServer::start(2, |index, request, port| {
        if index == 0 {
            assert!(request.starts_with(&format!("GET {LATEST_PATH} ")));
            release_response(port, "2.1.0", "/assets/update-meta.json")
        } else {
            assert!(request.starts_with("GET /assets/update-meta.json "));
            response("200 OK", &[], br#"{"version":"2.1.0"}"#)
        }
    });
    let configured = server.url(LATEST_PATH);
    let resolved = resolve_and_fetch(&configured, &client(), None, "test_req").unwrap();
    assert_eq!(resolved.configured_url.as_str(), &configured);
    assert_eq!(
        resolved.manifest_url.as_str(),
        server.url("/assets/update-meta.json")
    );
    assert_eq!(resolved.bytes, br#"{"version":"2.1.0"}"#);
    assert_eq!(
        resolved.release,
        Some(ReleaseIdentity {
            tag: "v2.1.0".into(),
            id: Some("999".into())
        })
    );
    assert_eq!(server.finish().len(), 2);
}

#[test]
fn resolve_and_fetch_fails_on_auth_or_missing() {
    let server = HttpServer::start(2, |index, request, _| {
        assert!(request.starts_with(&format!("GET {LATEST_PATH} ")));
        response(
            if index == 0 {
                "401 Unauthorized"
            } else {
                "404 Not Found"
            },
            &[],
            b"",
        )
    });
    for expected in ["release_auth", "release_missing"] {
        assert_eq!(
            resolve_and_fetch(&server.url(LATEST_PATH), &client(), None, expected).unwrap_err(),
            expected
        );
    }
    assert_eq!(server.finish().len(), 2);
}

#[test]
fn parse_gitcode_release_rejects_missing_assets_as_release_api() {
    let json = br#"{"tag_name":"v2.1.0","release_status":"latest","prerelease":false}"#;
    let err = parse_gitcode_release(json).unwrap_err();
    assert_eq!(err, "release_api");
}

#[test]
fn resolve_and_fetch_rejects_api_redirect() {
    let server = HttpServer::start(1, |_, _, port| {
        response(
            "302 Found",
            &[(
                "Location",
                format!("http://127.0.0.1:{port}/somewhere_else"),
            )],
            b"",
        )
    });
    let err = resolve_and_fetch(&server.url(LATEST_PATH), &client(), None, "test_redirect");
    assert_eq!(err.unwrap_err(), "release_api");
    assert_eq!(server.finish().len(), 1);
}

fn assert_transient_release_retry(status: &'static str, headers: Vec<(&'static str, String)>) {
    let server = HttpServer::start(3, move |index, request, port| match index {
        0 => response(status, &headers, b""),
        1 => {
            assert!(request.starts_with(&format!("GET {LATEST_PATH} ")));
            release_response(port, "2.1.0", "/meta.json")
        }
        _ => {
            assert!(request.starts_with("GET /meta.json "));
            response("200 OK", &[], br#"{"version":"2.1.0"}"#)
        }
    });
    let resolved = resolve_and_fetch(&server.url(LATEST_PATH), &client(), None, "retry").unwrap();
    assert_eq!(resolved.bytes, br#"{"version":"2.1.0"}"#);
    assert_eq!(server.finish().len(), 3);
}

#[test]
fn resolve_and_fetch_retries_408_and_succeeds() {
    assert_transient_release_retry("408 Request Timeout", vec![]);
}

#[test]
fn resolve_and_fetch_retries_direct_manifest_transient_403() {
    let server = HttpServer::start(3, |index, request, _| {
        assert!(request.starts_with("GET /update-meta.json "));
        if index < 2 {
            response("403 Forbidden", &[], b"preview unsupported")
        } else {
            response("200 OK", &[], br#"{"version":"26.2.4.beta"}"#)
        }
    });
    let resolved =
        resolve_and_fetch(&server.url("/update-meta.json"), &client(), None, "waf_403").unwrap();
    assert_eq!(resolved.bytes, br#"{"version":"26.2.4.beta"}"#);
    assert_eq!(server.finish().len(), 3);
}

#[test]
fn persistent_static_403_does_not_authorize_offline_installation() {
    let server = HttpServer::start(3, |_, _, _| response("403 Forbidden", &[], b"denied"));
    assert_eq!(resolve_and_fetch(&server.url("/meta.json"), &client(), None, "static_denied").unwrap_err(), "release_auth");
    assert_eq!(server.finish().len(), 3);
}

#[test]
fn static_401_is_access_denied_not_an_offline_cache_authorization() {
    let server = HttpServer::start(1, |_, _, _| response("401 Unauthorized", &[], b"denied"));
    assert_eq!(resolve_and_fetch(&server.url("/meta.json"), &client(), None, "static_401").unwrap_err(), "release_auth");
    assert_eq!(server.finish().len(), 1);
}

#[test]
fn resolve_and_fetch_does_not_retry_api_403() {
    let server = HttpServer::start(1, |_, request, _| {
        assert!(request.starts_with(&format!("GET {LATEST_PATH} ")));
        response("403 Forbidden", &[], b"forbidden")
    });
    assert_eq!(
        resolve_and_fetch(&server.url(LATEST_PATH), &client(), None, "api_403").unwrap_err(),
        "release_auth"
    );
    assert_eq!(server.finish().len(), 1);
}

#[test]
fn resolve_and_fetch_fails_manifest_404_immediately_without_retry() {
    let server = HttpServer::start(2, |index, request, port| {
        if index == 0 {
            release_response(port, "2.1.0", "/meta.json")
        } else {
            assert!(request.starts_with("GET /meta.json "));
            response("404 Not Found", &[], b"")
        }
    });
    assert_eq!(
        resolve_and_fetch(
            &server.url(LATEST_PATH),
            &client(),
            None,
            "missing_manifest"
        )
        .unwrap_err(),
        "manifest"
    );
    assert_eq!(server.finish().len(), 2);
}

#[test]
fn resolve_and_fetch_handles_429_retry_after() {
    assert_transient_release_retry("429 Too Many Requests", vec![("Retry-After", "0".into())]);
}

#[test]
fn resolve_and_fetch_handles_huge_retry_after_without_overflow_panic() {
    let server = HttpServer::start(1, |_, _, _| {
        response(
            "429 Too Many Requests",
            &[("Retry-After", u64::MAX.to_string())],
            b"",
        )
    });
    assert_eq!(
        resolve_and_fetch(&server.url(LATEST_PATH), &client(), None, "huge_retry").unwrap_err(),
        "release_rate_limit"
    );
    server.finish();
}

#[test]
fn resolve_and_fetch_consecutive_checks_r1_then_r2() {
    let server = HttpServer::start(4, |index, request, port| {
        let (version, asset) = if index < 2 {
            ("26.1.0", "/r1.json")
        } else {
            ("26.2.0", "/r2.json")
        };
        if index % 2 == 0 {
            release_response(port, version, asset)
        } else {
            assert!(request.starts_with(&format!("GET {asset} ")));
            response(
                "200 OK",
                &[],
                json!({"version": version}).to_string().as_bytes(),
            )
        }
    });
    for version in ["26.1.0", "26.2.0"] {
        let resolved =
            resolve_and_fetch(&server.url(LATEST_PATH), &client(), None, version).unwrap();
        assert_eq!(
            resolved.bytes,
            json!({"version": version}).to_string().as_bytes()
        );
        assert_eq!(resolved.release.unwrap().tag, format!("v{version}"));
    }
    assert_eq!(server.finish().len(), 4);
}

#[test]
fn resolve_and_fetch_preserves_r1_asset_when_latest_switches_midway() {
    let server = HttpServer::start(2, |index, request, port| {
        if index == 0 {
            release_response(port, "26.1.0", "/r1.json")
        } else {
            assert!(
                request.starts_with("GET /r1.json "),
                "The selected release asset must be fetched directly"
            );
            response("200 OK", &[], br#"{"version":"26.1.0"}"#)
        }
    });
    let resolved =
        resolve_and_fetch(&server.url(LATEST_PATH), &client(), None, "snapshot").unwrap();
    assert_eq!(resolved.bytes, br#"{"version":"26.1.0"}"#);
    assert_eq!(resolved.release.unwrap().tag, "v26.1.0");
    server.finish();
}

#[test]
fn history_url_download_endpoint_requires_absolute_url() {
    let download_base = "https://api.gitcode.com/api/v5/repos/Ascend/msinsight/releases/100/attach_files/200/download";

    // Relative reference must be rejected with "source"
    let manifest_relative = json!({
        "schemaVersion": 1,
        "productId": "msinsight",
        "historyUrl": "history.json"
    })
    .to_string();
    let err = crate::updater::release_history::history_url(download_base, manifest_relative.as_bytes());
    assert_eq!(err, Err("source"));

    // Absolute same-origin reference must be accepted
    let manifest_absolute = json!({
        "schemaVersion": 1,
        "productId": "msinsight",
        "historyUrl": "https://api.gitcode.com/api/v5/repos/Ascend/msinsight/releases/100/attach_files/300/download"
    })
    .to_string();
    let ok = crate::updater::release_history::history_url(download_base, manifest_absolute.as_bytes()).unwrap();
    assert_eq!(
        ok.as_deref(),
        Some("https://api.gitcode.com/api/v5/repos/Ascend/msinsight/releases/100/attach_files/300/download")
    );
}

#[test]
fn fetch_document_with_retry_aborts_immediately_on_expired_deadline() {
    let client = ureq::Agent::config_builder().http_status_as_error(false).build().into();
    let expired = std::time::Instant::now() - std::time::Duration::from_millis(10);
    let res = fetch_document_with_retry(
        &client,
        "http://127.0.0.1:9/never_called",
        crate::update_metadata::MANIFEST_LIMIT,
        false,
        None,
        "req_expired",
        expired,
        super::super::HTTPS_REDIRECT_LIMIT,
    );
    assert_eq!(res, Err("network"));
}

#[test]
fn fetch_document_with_retry_aborts_when_retry_delay_exceeds_budget() {
    let server = HttpServer::start(1, |_, _, _| {
        response(
            "429 Too Many Requests",
            &[("Retry-After", "3".into())],
            b"",
        )
    });
    let started = std::time::Instant::now();
    let budget = std::time::Duration::from_secs(2);
    let result = fetch_document_with_retry(
        &client(),
        &server.url("/timeout"),
        crate::update_metadata::MANIFEST_LIMIT,
        false,
        None,
        "retry_budget",
        started + budget,
        0,
    );
    assert_eq!(result, Err("network"));
    assert!(started.elapsed() < budget);
    assert_eq!(server.finish().len(), 1);
}
