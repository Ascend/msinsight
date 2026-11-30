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

fn manifest() -> serde_json::Value {
    json!({"version":"26.2.0","channel":"stable","packages":{"win":{
        "url":"https://example.invalid/update.exe","sizeBytes":4096,
        "sha256":"0".repeat(64),"installerProtocol":2
    }}})
}

fn five_target_manifest() -> serde_json::Value {
    let mut meta = manifest();
    meta["schemaVersion"] = json!(1);
    meta["productId"] = json!("msinsight");
    let mut packages = serde_json::Map::new();
    for (key, os, arch, format, extension) in [
        ("windows-x64", "windows", "x64", "nsis", "exe"),
        ("linux-x64", "linux", "x64", "zip", "zip"),
        ("linux-arm64", "linux", "arm64", "zip", "zip"),
        ("macos-x64", "macos", "x64", "dmg", "dmg"),
        ("macos-arm64", "macos", "arm64", "dmg", "dmg"),
    ] {
        packages.insert(key.into(), json!({
            "os": os, "arch": arch, "format": format, "type": "full",
            "version": "26.2.0", "installerProtocol": 2,
            "fileName": format!("MindStudio-Insight_26.2.0_{key}.{extension}"),
            "url": format!("https://example.invalid/{key}.{extension}"),
            "sizeBytes": 4096, "sha256": "a".repeat(64),
        }));
    }
    meta["packages"] = packages.into();
    meta
}

#[test]
fn update_requires_safe_protocol_two_on_every_target() {
    for (os, arch, key) in [
        ("windows","x86_64","windows-x64"),("linux","x86_64","linux-x64"),
        ("linux","aarch64","linux-arm64"),("macos","x86_64","macos-x64"),
        ("macos","aarch64","macos-arm64"),
    ] {
        let mut meta=five_target_manifest();
        meta["packages"][key]["installerProtocol"]=json!(1);
        assert!(matches!(resolve_target(&meta,os,arch),Err("installer_protocol")));
    }
}

fn resolve_target(
    meta: &serde_json::Value,
    os: &str,
    arch: &str,
) -> Result<Option<AvailableUpdate>, &'static str> {
    let target =
        crate::update_metadata::Target::new(os, arch).ok_or("package")?;
    crate::update_metadata::parse_manifest_for(
        &serde_json::to_vec(meta).unwrap(),
        &Version::parse("7.0.0").unwrap(),
        target,
    )
}

#[test]
fn all_five_targets_select_only_their_own_full_package_and_cache_format() {
    let meta = five_target_manifest();
    for (os, arch, key, extension) in [
        ("windows", "x86_64", "windows-x64", "exe"),
        ("linux", "x86_64", "linux-x64", "zip"),
        ("linux", "aarch64", "linux-arm64", "zip"),
        ("macos", "x86_64", "macos-x64", "dmg"),
        ("macos", "aarch64", "macos-arm64", "dmg"),
    ] {
        let update = resolve_target(&meta, os, arch).unwrap().unwrap();
        assert_eq!(update.package.url, meta["packages"][key]["url"]);
        assert_eq!(update.package.cache_extension().unwrap(), extension);
    }
}

#[test]
fn runtime_selection_uses_the_running_binary_target() {
    let meta = five_target_manifest();
    let update = parse_manifest(
        &serde_json::to_vec(&meta).unwrap(),
        &Version::parse("7.0.0").unwrap(),
    )
    .unwrap()
    .unwrap();
    assert_eq!(update.package.os.as_deref(), Some(std::env::consts::OS));
    assert_eq!(
        normalized_arch(update.package.arch.as_deref().unwrap()),
        std::env::consts::ARCH,
    );
}

#[test]
fn target_aliases_do_not_add_unsupported_operating_systems_or_architectures() {
    for (os, arch) in [("win", "amd64"), ("darwin", "arm64"), ("linux", "x64")]
    {
        assert!(resolve_target(&five_target_manifest(), os, arch)
            .unwrap()
            .is_some());
    }
    for (os, arch) in [
        ("windows", "arm64"),
        ("windows", "x86"),
        ("linux", "arm"),
        ("linux", "i686"),
        ("macos", "riscv64"),
        ("freebsd", "x64"),
    ] {
        assert!(matches!(
            resolve_target(&five_target_manifest(), os, arch),
            Err("package")
        ));
    }
}

#[test]
fn missing_target_never_falls_back_to_another_os_architecture_or_legacy_win() {
    let mut meta = five_target_manifest();
    meta["packages"].as_object_mut().unwrap().remove("linux-arm64");
    meta["packages"]["win"] = manifest()["packages"]["win"].clone();
    assert!(matches!(resolve_target(&meta, "linux", "arm64"), Err("package")));
    assert!(resolve_target(&meta, "linux", "x64").unwrap().is_some());
}

#[test]
fn unix_packages_require_explicit_schema_identity_and_installation_format() {
    for key in ["linux-x64", "linux-arm64", "macos-x64", "macos-arm64"] {
        let (os, arch) = key.split_once('-').unwrap();
        for field in ["os", "arch", "format", "fileName", "installerProtocol"] {
            let mut meta = five_target_manifest();
            meta["packages"][key].as_object_mut().unwrap().remove(field);
            assert!(resolve_target(&meta, os, arch).is_err(), "{key}/{field}");
        }
        let mut meta = five_target_manifest();
        meta.as_object_mut().unwrap().remove("schemaVersion");
        assert!(resolve_target(&meta, os, arch).is_err());
    }
}

#[test]
fn package_format_identity_and_file_name_must_agree_with_the_selected_target() {
    for (key, os, arch, wrong_format, wrong_name) in [
        ("windows-x64", "windows", "x64", "zip", "payload.zip"),
        ("linux-x64", "linux", "x64", "nsis", "payload.exe"),
        ("macos-arm64", "macos", "arm64", "zip", "payload.zip"),
    ] {
        for (field, value) in [
            ("format", wrong_format),
            ("fileName", wrong_name),
            ("fileName", "../payload.dmg"),
            ("os", "freebsd"),
            ("arch", "i686"),
            ("version", "26.3.0"),
            ("type", "component"),
        ] {
            let mut meta = five_target_manifest();
            meta["packages"][key][field] = json!(value);
            assert!(resolve_target(&meta, os, arch).is_err(), "{key}/{field}");
        }
    }
}

#[test]
fn windows_metadata_without_a_format_keeps_legacy_nsis_compatibility() {
    let legacy =
        resolve_target(&manifest(), "windows", "x64").unwrap().unwrap();
    assert_eq!(legacy.package.cache_extension().unwrap(), "exe");
    let mut meta = five_target_manifest();
    meta["packages"]["windows-x64"].as_object_mut().unwrap().remove("format");
    assert_eq!(
        resolve_target(&meta, "windows", "x64")
            .unwrap()
            .unwrap()
            .package
            .cache_extension()
            .unwrap(),
        "exe"
    );
}

#[test]
fn shipped_multiplatform_example_has_five_matching_full_packages() {
    let meta: serde_json::Value = serde_json::from_str(include_str!(
        "../bundle/update-meta.multiplatform.example.json"
    ))
    .unwrap();
    assert_eq!(meta["packages"].as_object().unwrap().len(), 5);
    for (os, arch) in [
        ("windows", "x64"),
        ("linux", "x64"),
        ("linux", "arm64"),
        ("macos", "x64"),
        ("macos", "arm64"),
    ] {
        assert!(resolve_target(&meta, os, arch).unwrap().is_some());
    }
}

#[test]
fn prerelease_versions_follow_semver_precedence_and_upgrade_to_official() {
    let mut meta = five_target_manifest();
    for package in meta["packages"].as_object_mut().unwrap().values_mut() {
        package.as_object_mut().unwrap().remove("version");
    }
    meta["version"] = json!("26.0.0-beta.1");
    // 1. 26.0.0-beta.1 is an upgrade from 25.9.0
    let res1 = parse_manifest(
        &serde_json::to_vec(&meta).unwrap(),
        &Version::parse("25.9.0").unwrap(),
    )
    .unwrap();
    assert!(res1.is_some());
    assert_eq!(res1.unwrap().candidate.version, "26.0.0-beta.1");

    // 2. 26.0.0-beta.2 is an upgrade from 26.0.0-beta.1
    meta["version"] = json!("26.0.0-beta.2");
    let res2 = parse_manifest(
        &serde_json::to_vec(&meta).unwrap(),
        &Version::parse("26.0.0-beta.1").unwrap(),
    )
    .unwrap();
    assert!(res2.is_some());
    assert_eq!(res2.unwrap().candidate.version, "26.0.0-beta.2");

    // 3. 26.0.0 official is an upgrade from 26.0.0-beta.2
    meta["version"] = json!("26.0.0");
    let res3 = parse_manifest(
        &serde_json::to_vec(&meta).unwrap(),
        &Version::parse("26.0.0-beta.2").unwrap(),
    )
    .unwrap();
    assert!(res3.is_some());
    assert_eq!(res3.unwrap().candidate.version, "26.0.0");

    // 4. 26.0.0-beta.1 is NOT an upgrade from 26.0.0 official (no downgrade)
    meta["version"] = json!("26.0.0-beta.1");
    let res4 = parse_manifest(
        &serde_json::to_vec(&meta).unwrap(),
        &Version::parse("26.0.0").unwrap(),
    )
    .unwrap();
    assert!(res4.is_none());
}

#[test]
fn shared_frontend_version_cases_match_native_normalization_and_ordering() {
    #[derive(serde::Deserialize)]
    struct NormalizationCase {
        input: String,
        expected: String,
    }
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct VersionCases {
        normalization: Vec<NormalizationCase>,
        newest_first: Vec<String>,
    }
    let cases: VersionCases = serde_json::from_str(include_str!(
        "../../modules/framework/src/update/testing/versionCases.json"
    )).unwrap();
    for case in cases.normalization {
        assert_eq!(current_version(&case.input).unwrap().to_string(), case.expected);
    }
    let mut versions: Vec<_> = cases.newest_first.iter()
        .map(|value| current_version(value).unwrap()).collect();
    let expected = versions.clone();
    versions.reverse();
    versions.sort_by(|a, b| b.cmp_precedence(a));
    assert_eq!(versions, expected);
}
