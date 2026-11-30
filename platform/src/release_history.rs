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
use crate::update_metadata::{allowed_url, current_version, MANIFEST_LIMIT};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use url::Url;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub version: String,
    pub published_at: Option<String>,
    pub notes: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes_en: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_url: Option<String>,
}

#[derive(Clone, Default, Serialize)]
pub struct HistorySnapshot {
    pub stage: &'static str,
    pub releases: Vec<Release>,
    pub message: Option<&'static str>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    schema_version: u32,
    product_id: String,
    releases: Vec<Entry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    version: String,
    published_at: Option<String>,
    #[serde(default, alias = "releaseNotes")]
    notes: String,
    #[serde(default, alias = "releaseNotesEn")]
    notes_en: Option<String>,
    #[serde(default)]
    release_url: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    channel: Option<String>,
}

pub fn history_url(
    source: &str,
    bytes: &[u8],
) -> Result<Option<String>, &'static str> {
    if !allowed_url(source) {
        return Err("source");
    }
    if bytes.len() as u64 > MANIFEST_LIMIT {
        return Err("manifest");
    }
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| "manifest")?;
    if !value.is_object()
        || value.get("schemaVersion").is_some_and(|v| v != 1)
        || value.get("productId").is_some_and(|v| v != "msinsight")
    {
        return Err("manifest");
    }
    let Some(reference) = value.get("historyUrl").filter(|v| !v.is_null())
    else {
        return Ok(None);
    };
    let reference = reference
        .as_str()
        .filter(|v| !v.is_empty() && v.len() <= 4096)
        .ok_or("manifest")?;
    let base = Url::parse(source).map_err(|_| "source")?;
    let path = base.path();
    let is_download_endpoint = path.ends_with("/download") || path == "/download";
    let is_absolute = reference.starts_with("https://") || reference.starts_with("http://");
    if is_download_endpoint && !is_absolute {
        return Err("source");
    }
    let url = base.join(reference).map_err(|_| "source")?;
    if !allowed_url(url.as_str()) || url.origin() != base.origin() {
        return Err("source");
    }
    Ok(Some(url.into()))
}

fn release_date(value: &str) -> Option<String> {
    let trimmed = value.trim();
    let date_part = if trimmed.len() == 10 {
        trimmed
    } else if trimmed.len() > 10 && matches!(trimmed.as_bytes()[10], b'T' | b' ') {
        &trimmed[..10]
    } else {
        return None;
    };
    let bytes = date_part.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes
            .iter()
            .enumerate()
            .any(|(i, b)| i != 4 && i != 7 && !b.is_ascii_digit())
    {
        return None;
    }
    let year: u32 = date_part[..4].parse().ok()?;
    let month: usize = date_part[5..7].parse().ok()?;
    let day: u32 = date_part[8..].parse().ok()?;
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if year == 0
        || !(1..=12).contains(&month)
        || day == 0
        || day > days[month - 1]
    {
        return None;
    }
    Some(date_part.to_owned())
}

pub fn parse_history(bytes: &[u8]) -> Result<Vec<Release>, &'static str> {
    if bytes.len() as u64 > MANIFEST_LIMIT {
        return Err("manifest");
    }
    let document: Document =
        serde_json::from_slice(bytes).map_err(|_| "manifest")?;
    if document.schema_version != 1 || document.product_id != "msinsight" {
        return Err("manifest");
    }
    let mut releases = BTreeMap::new();
    for entry in document.releases {
        if entry.draft
            || entry.prerelease
            || entry.channel.as_deref().is_some_and(|c| c != "stable")
        {
            continue;
        }
        let Some(version) = current_version(&entry.version) else {
            continue;
        };
        let display_version = entry.version.trim().trim_start_matches(['v', 'V']).to_owned();
        let release = Release {
            version: display_version,
            published_at: entry.published_at.as_deref().and_then(release_date),
            notes: entry.notes,
            notes_en: entry.notes_en.filter(|v| !v.trim().is_empty()),
            release_url: entry.release_url.filter(|url| allowed_url(url)),
        };
        releases.entry(version).or_insert(release);
    }
    Ok(releases.into_values().rev().collect())
}

fn releases_base_from_manifest(manifest_bytes: &[u8]) -> Option<String> {
    let value: serde_json::Value = serde_json::from_slice(manifest_bytes).ok()?;
    let release_url = value
        .get("releaseUrl")
        .and_then(|v| v.as_str())
        .filter(|url| allowed_url(url))?;
    let mut parsed = Url::parse(release_url).ok()?;
    let path = parsed.path();
    let lower = path.to_ascii_lowercase();
    let idx = lower.find("/releases")?;
    let after = idx + "/releases".len();
    if after < path.len() && path.as_bytes()[after] != b'/' {
        return None;
    }
    let releases_path = path[..after].to_owned();
    parsed.set_query(None);
    parsed.set_fragment(None);
    parsed.set_path(&releases_path);
    Some(parsed.into())
}

pub fn load_history_with_resolved(
    manifest_url: &str,
    manifest_bytes: &[u8],
    fetch: &mut impl FnMut(&str) -> Result<Vec<u8>, &'static str>,
) -> Result<Option<Vec<Release>>, &'static str> {
    if !allowed_url(manifest_url) {
        return Err("source");
    }
    let Some(url) = history_url(manifest_url, manifest_bytes)? else {
        return Ok(None);
    };
    let mut releases = parse_history(&fetch(&url)?)?;
    if let Some(base) = releases_base_from_manifest(manifest_bytes) {
        for release in &mut releases {
            if release.release_url.is_none() {
                release.release_url = Some(format!("{base}/{}", release.version));
            }
        }
    }
    Ok(Some(releases))
}

#[cfg(test)]
pub fn load_history(
    source: &str,
    fetch: &mut impl FnMut(&str) -> Result<Vec<u8>, &'static str>,
) -> Result<Option<Vec<Release>>, &'static str> {
    if !allowed_url(source) {
        return Err("source");
    }
    let bytes = fetch(source)?;
    load_history_with_resolved(source, &bytes, fetch)
}

#[cfg(test)]
#[path = "release_history_tests.rs"]
mod tests;
