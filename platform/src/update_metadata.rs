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
use semver::Version;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use url::Url;

pub(crate) const MANIFEST_LIMIT: u64 = 256 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub(crate) version: String,
    pub(crate) published_at: Option<String>,
    pub(crate) notes: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) notes_en: Option<String>,
    pub(crate) size_bytes: Option<u64>,
    pub(crate) release_url: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Package {
    pub(crate) url: String,
    pub(crate) size_bytes: Option<u64>,
    pub(crate) sha256: Option<String>,
    pub(crate) installer_protocol: Option<u32>,
    #[serde(alias = "filename")]
    pub(crate) file_name: Option<String>,
    pub(crate) version: Option<String>,
    pub(crate) os: Option<String>,
    pub(crate) arch: Option<String>,
    #[serde(rename = "type", alias = "kind")]
    pub(crate) kind: Option<String>,
    pub(crate) format: Option<String>,
}

impl Package {
    pub(crate) fn cache_file_name(&self) -> Option<String> {
        let sha = self.sha256.as_deref()?;
        if sha.len() != 64 || !sha.bytes().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        Some(format!("package-{}.{}", sha[..32].to_ascii_lowercase(), self.cache_extension().ok()?))
    }

    pub(crate) fn installable(&self) -> bool {
        self.installer_protocol == Some(2)
    }
    pub(crate) fn cache_extension(&self) -> Result<&'static str, &'static str> {
        match self.format.as_deref().unwrap_or("nsis") {
            "nsis" => Ok("exe"),
            "zip" => Ok("zip"),
            "dmg" => Ok("dmg"),
            _ => Err("installer_protocol"),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    schema_version: Option<u32>,
    product_id: Option<String>,
    display_version: Option<String>,
    components: Option<serde_json::Value>,
    draft: Option<bool>,
    prerelease: Option<bool>,
    version: String,
    channel: Option<String>,
    #[serde(default, alias = "releaseNotes")]
    notes: String,
    #[serde(default, alias = "releaseNotesEn")]
    notes_en: Option<String>,
    #[serde(alias = "releaseDate")]
    published_at: Option<String>,
    release_url: Option<String>,
    packages: BTreeMap<String, Package>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReleaseIdentity {
    pub tag: String,
    pub id: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct AvailableUpdate {
    pub(crate) candidate: Candidate,
    pub(crate) package: Package,
    pub(crate) ignored_components: usize,
    /// Original metadata bytes, kept for installer-side identity verification.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(crate) metadata: Vec<u8>,
}

#[derive(Clone, Copy)]
pub(crate) struct Target {
    os: &'static str,
    arch: &'static str,
}

impl Target {
    pub(crate) fn new(os: &str, arch: &str) -> Option<Self> {
        let os = match os {
            "windows" | "win" => "windows",
            "linux" => "linux",
            "macos" | "darwin" => "macos",
            _ => return None,
        };
        let arch = match normalized_arch(arch) {
            "x86_64" => "x86_64",
            "aarch64" if os != "windows" => "aarch64",
            _ => return None,
        };
        Some(Self { os, arch })
    }

    fn keys(self) -> &'static [&'static str] {
        match (self.os, self.arch) {
            ("windows", "x86_64") => {
                &["windows-x64", "windows-x86_64", "win-x64", "win"]
            }
            ("linux", "x86_64") => &["linux-x64", "linux-x86_64"],
            ("linux", "aarch64") => &["linux-arm64", "linux-aarch64"],
            ("macos", "x86_64") => &["macos-x64", "macos-x86_64"],
            ("macos", "aarch64") => &["macos-arm64", "macos-aarch64"],
            _ => &[],
        }
    }

    fn format(self) -> &'static str {
        match self.os {
            "windows" => "nsis",
            "linux" => "zip",
            _ => "dmg",
        }
    }
}

fn normalized_arch(value: &str) -> &str {
    match value {
        "x64" | "amd64" | "x86_64" => "x86_64",
        "arm64" | "aarch64" => "aarch64",
        other => other,
    }
}

pub(crate) fn allowed_url(value: &str) -> bool {
    Url::parse(value).is_ok_and(|url| {
        let scheme_ok = if cfg!(test) {
            url.scheme() == "https" || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1"))
        } else {
            url.scheme() == "https"
        };
        scheme_ok
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
    })
}

pub(crate) fn parse_manifest(
    bytes: &[u8],
    current: &Version,
) -> Result<Option<AvailableUpdate>, &'static str> {
    let target = Target::new(std::env::consts::OS, std::env::consts::ARCH)
        .ok_or("package")?;
    parse_manifest_for(bytes, current, target)
}

pub(crate) fn parse_manifest_for(
    bytes: &[u8],
    current: &Version,
    target: Target,
) -> Result<Option<AvailableUpdate>, &'static str> {
    if bytes.len() as u64 > MANIFEST_LIMIT {
        return Err("manifest");
    }
    let manifest: Manifest =
        serde_json::from_slice(bytes).map_err(|_| "manifest")?;
    if manifest.schema_version.is_some_and(|v| v != 1)
        || (manifest.schema_version.is_some() && manifest.product_id.is_none())
        || manifest.product_id.as_deref().is_some_and(|id| id != "msinsight")
    {
        return Err("manifest");
    }
    let latest = parse_manifest_version(&manifest.version).ok_or("manifest")?;
    if manifest.channel.as_deref().is_some_and(|channel| channel != "stable")
        || manifest.draft == Some(true)
        || manifest.prerelease == Some(true)
    {
        return Err("release");
    }
    if !latest.cmp_precedence(current).is_gt() {
        return Ok(None);
    }
    let mut package = target
        .keys()
        .iter()
        .find_map(|key| manifest.packages.get(*key))
        .cloned()
        .ok_or("package")?;
    let protocol = 2;
    if package.installer_protocol.is_some_and(|version| version != protocol)
        || (manifest.schema_version.is_some()
            && package.installer_protocol.is_none())
    {
        return Err("installer_protocol");
    }
    // Unix has no legacy installer contract: require an explicit full-package identity.
    if target.os != "windows"
        && (manifest.schema_version != Some(1)
            || package.os.is_none()
            || package.arch.is_none()
            || package.file_name.is_none()
            || package.format.is_none())
    {
        return Err("installer_protocol");
    }
    if package.os.as_deref().is_some_and(|os| {
        Target::new(os, target.arch).is_none_or(|other| other.os != target.os)
    }) || package
        .arch
        .as_deref()
        .is_some_and(|arch| normalized_arch(arch) != target.arch)
        || package.kind.as_deref().is_some_and(|kind| kind != "full")
        || package
            .format
            .as_deref()
            .is_some_and(|format| format != target.format())
    {
        return Err("package");
    }
    package.format = Some(target.format().into());
    if package.version.as_deref().is_some_and(|version| {
        parse_manifest_version(version).as_ref() != Some(&latest)
    }) {
        return Err("package");
    }
    let extension = package.cache_extension()?;
    if package.file_name.as_deref().is_some_and(|name| {
        name.len() > 200
            || !name.to_ascii_lowercase().ends_with(&format!(".{extension}"))
            || name.chars().any(|c| {
                c.is_control() || matches!(c, '/' | '\\' | ':' | '?' | '*')
            })
    }) {
        return Err("package");
    }
    package.size_bytes = package.size_bytes.filter(|size| *size > 0);
    if !allowed_url(&package.url) {
        return Err("source");
    }
    let hash = package.sha256.as_deref().ok_or("checksum_missing")?;
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("checksum");
    }
    package.sha256 = Some(hash.to_ascii_lowercase());
    let display =
        manifest.display_version.unwrap_or_else(|| manifest.version.clone());
    if current_version(&display).as_ref() != Some(&latest) {
        return Err("manifest");
    }
    let ignored_components = manifest.components.as_ref().map_or(0, |value| {
        value
            .as_array()
            .map(Vec::len)
            .or_else(|| value.as_object().map(|map| map.len()))
            .unwrap_or(1)
    });
    Ok(Some(AvailableUpdate {
        metadata: bytes.to_vec(),
        candidate: Candidate {
            version: display,
            published_at: manifest.published_at,
            notes: manifest.notes,
            notes_en: manifest.notes_en.filter(|v| !v.trim().is_empty()),
            size_bytes: package.size_bytes,
            release_url: manifest.release_url.filter(|url| allowed_url(url)),
        },
        package,
        ignored_components,
    }))
}

pub(crate) fn parse_manifest_version(value: &str) -> Option<Version> {
    let value = value.trim().trim_start_matches(['v', 'V']);
    if let Ok(version) = Version::parse(value) {
        return Some(version);
    }
    let parts: Vec<_> = value.split('.').collect();
    match parts.as_slice() {
        [major, minor, label] => {
            let rc = label
                .strip_prefix("RC")
                .or_else(|| label.strip_prefix("rc"))?
                .parse::<u64>()
                .ok()?;
            Version::parse(&format!("{major}.{minor}.0-rc.{rc}")).ok()
        }
        [major, minor, patch, "0"]
            if major.parse::<u64>().is_ok()
                && minor.parse::<u64>().is_ok()
                && patch.parse::<u64>().is_ok() =>
        {
            Version::parse(&format!("{major}.{minor}.{patch}")).ok()
        }
        [major, minor, patch, rest @ ..]
            if !rest.is_empty()
                && rest[0].bytes().next().is_some_and(|b| b.is_ascii_alphabetic()) =>
        {
            let pre = rest.join(".").to_ascii_lowercase();
            Version::parse(&format!("{major}.{minor}.{patch}-{pre}")).ok()
        }
        _ => None,
    }
}

pub(crate) fn current_version(value: &str) -> Option<Version> {
    parse_manifest_version(value)
}

#[cfg(test)]
#[path = "update_metadata_tests.rs"]
mod tests;
