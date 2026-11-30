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

fn document(releases: serde_json::Value) -> Vec<u8> {
    serde_json::to_vec(
        &json!({"schemaVersion":1,"productId":"msinsight","releases":releases}),
    )
    .unwrap()
}

#[test]
fn history_resolves_only_optional_same_origin_https_references() {
    let source = "https://example.invalid/release/latest/meta.json";
    assert_eq!(history_url(source, br#"{}"#), Ok(None));
    assert_eq!(
        history_url(source, br#"{"historyUrl":"../history.json"}"#).unwrap(),
        Some("https://example.invalid/release/history.json".into())
    );
    for value in [
        json!(12),
        json!("http://example.invalid/history.json"),
        json!("https://other.invalid/history.json"),
        json!("https://name@example.invalid/history.json"),
        json!("history.json#fragment"),
        json!(""),
    ] {
        assert!(history_url(
            source,
            &serde_json::to_vec(&json!({"historyUrl":value})).unwrap()
        )
        .is_err());
    }
    assert!(history_url(
        source,
        br#"{"productId":"other","historyUrl":"history.json"}"#
    )
    .is_err());
}

#[test]
fn history_sorts_numeric_versions_and_omits_preview_and_draft_releases() {
    let bytes = document(json!([
        {"version":"1.9.0","publishedAt":"2026-02-30","releaseNotes":"older"},
        {"version":"1.10.0","publishedAt":"2024-02-29","releaseNotes":"<script>not executed</script>"},
        {"version":"2.0.0-beta.1","prerelease":true}, {"version":"2.0.0","draft":true},
        {"version":"3.0.0","channel":"preview"},
        {"version":"26.2.1.beta","publishedAt":"2026-11-22T08:30:00Z","releaseNotes":"beta 1"},
        {"version":"26.2.2.beta","publishedAt":"2026-11-23","releaseNotes":"beta 2"}
    ]));
    let releases = parse_history(&bytes).unwrap();
    assert_eq!(releases.len(), 4);
    assert_eq!(releases[0].version, "26.2.2.beta");
    assert_eq!(releases[1].version, "26.2.1.beta");
    assert_eq!(releases[1].published_at.as_deref(), Some("2026-11-22"));
    assert_eq!(releases[2].version, "1.10.0");
    assert_eq!(releases[2].published_at.as_deref(), Some("2024-02-29"));
    assert_eq!(releases[2].notes, "<script>not executed</script>");
    assert!(releases[3].published_at.is_none());
}

#[test]
fn history_preserves_allowed_release_urls_and_derives_from_manifest_when_missing() {
    let bytes = document(json!([
        {"version":"26.2.1","releaseUrl":"https://gitcode.com/CustomOrg/msinsight/releases/tag/26.2.1"},
        {"version":"26.2.0","releaseUrl":"javascript:alert(1)"},
        {"version":"26.1.0"}
    ]));
    let parsed = parse_history(&bytes).unwrap();
    assert_eq!(
        parsed[0].release_url.as_deref(),
        Some("https://gitcode.com/CustomOrg/msinsight/releases/tag/26.2.1")
    );
    assert_eq!(parsed[1].release_url, None);
    assert_eq!(parsed[2].release_url, None);

    let manifest = serde_json::to_vec(&json!({
        "schemaVersion": 1,
        "productId": "msinsight",
        "historyUrl": "history.json",
        "releaseUrl": "https://gitcode.com/CustomOrg/msinsight/releases/tag/26.2.1"
    }))
    .unwrap();
    let loaded = load_history_with_resolved(
        "https://example.invalid/meta.json",
        &manifest,
        &mut |_| Ok(bytes.clone()),
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        loaded[0].release_url.as_deref(),
        Some("https://gitcode.com/CustomOrg/msinsight/releases/tag/26.2.1")
    );
    assert_eq!(
        loaded[1].release_url.as_deref(),
        Some("https://gitcode.com/CustomOrg/msinsight/releases/26.2.0")
    );
    assert_eq!(
        loaded[2].release_url.as_deref(),
        Some("https://gitcode.com/CustomOrg/msinsight/releases/26.1.0")
    );
}

#[test]
fn history_distinguishes_empty_missing_invalid_and_oversized_data() {
    assert!(parse_history(&document(json!([]))).unwrap().is_empty());
    for bytes in [
        br#"{}"#.to_vec(),
        br#"{"schemaVersion":2,"productId":"msinsight","releases":[]}"#
            .to_vec(),
        vec![b' '; MANIFEST_LIMIT as usize + 1],
    ] {
        assert!(parse_history(&bytes).is_err());
    }
}

#[test]
fn history_skips_unparseable_rows_and_deduplicates_normalized_versions() {
    let bytes = document(json!([
        {"version":"26.2.0","releaseNotes":"first"},
        {"version":"v26.2.0","releaseNotes":"duplicate"},
        {"version":"not-a-version","releaseNotes":"bad"},
        {"version":"26.1.0","releaseNotes":"older"}
    ]));
    let releases = parse_history(&bytes).unwrap();
    assert_eq!(releases.len(), 2);
    assert_eq!(releases[0].version, "26.2.0");
    assert_eq!(releases[0].notes, "first");
    assert_eq!(releases[1].version, "26.1.0");
}

#[test]
fn history_loading_only_fetches_the_manifest_and_history_not_packages() {
    let mut calls = Vec::new();
    let result = load_history("https://example.invalid/meta.json", &mut |url| {
        calls.push(url.to_owned());
        Ok(if calls.len() == 1 { br#"{"historyUrl":"history.json","packages":{"url":"do-not-fetch"}}"#.to_vec() }
        else { document(json!([{"version":"1.0.0"}])) })
    }).unwrap().unwrap();
    assert_eq!(result.len(), 1);
    assert_eq!(
        calls,
        [
            "https://example.invalid/meta.json",
            "https://example.invalid/history.json"
        ]
    );
    let mut calls = 0;
    assert!(load_history("https://example.invalid/meta.json", &mut |_| {
        calls += 1;
        Ok(b"{}".to_vec())
    })
    .unwrap()
    .is_none());
    assert_eq!(calls, 1);
}

#[test]
fn broken_history_references_do_not_change_latest_package_selection() {
    let mut metadata: serde_json::Value = serde_json::from_slice(
        include_bytes!("../bundle/update-meta.multiplatform.example.json"),
    )
    .unwrap();
    for value in [json!(123), json!("https://other.invalid/history.json")] {
        metadata["historyUrl"] = value;
        let bytes = serde_json::to_vec(&metadata).unwrap();
        assert!(crate::update_metadata::parse_manifest_for(
            &bytes,
            &current_version("7.0.0").unwrap(),
            crate::update_metadata::Target::new("windows", "x86_64").unwrap(),
        )
        .unwrap()
        .is_some());
        assert!(
            history_url("https://example.invalid/meta.json", &bytes).is_err()
        );
    }
}

#[test]
fn history_fetch_failures_are_not_reported_as_an_empty_history() {
    assert!(matches!(
        load_history("https://example.invalid/meta.json", &mut |_| Err(
            "network"
        )),
        Err("network")
    ));
    let mut calls = 0;
    assert!(matches!(
        load_history("https://example.invalid/meta.json", &mut |_| {
            calls += 1;
            if calls == 1 {
                Ok(br#"{"historyUrl":"history.json"}"#.to_vec())
            } else {
                Err("network")
            }
        }),
        Err("network")
    ));
    assert_eq!(calls, 2);
}
