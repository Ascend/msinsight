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
use crate::update_metadata::allowed_url;
use super::update_log::UpdateLog;
use std::{
    io::Read,
    time::{Duration, SystemTime},
};
use url::Url;

pub const GITCODE_API_HOST: &str = "api.gitcode.com";
pub const GITCODE_MANIFEST_ASSET_NAME: &str = "update-meta.json";
pub const GITCODE_MANIFEST_LEGACY_ASSET_NAME: &str = "updatemeta.json";
pub const API_DOC_LIMIT: u64 = 1024 * 1024; // 1 MiB (Design 搂9 line 257)
pub const TOTAL_CHECK_BUDGET: Duration = Duration::from_secs(30);
pub const MAX_SINGLE_REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateSource {
    DirectManifest { url: Url },
    GitCodeLatest {
        api_url: Url,
        owner: String,
        repo: String,
    },
}

pub use crate::update_metadata::ReleaseIdentity;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedManifest {
    pub configured_url: Url,
    pub manifest_url: Url,
    pub bytes: Vec<u8>,
    pub release: Option<ReleaseIdentity>,
    pub checked_at: SystemTime,
}

pub fn is_gitcode_host(url: &Url) -> bool {
    if url.host_str() == Some(GITCODE_API_HOST) {
        return true;
    }
    if url.host_str() == Some("gitcode.com") && url.path().starts_with("/api/v5/repos/") {
        return true;
    }
    if cfg!(test) {
        if url.host_str() == Some("127.0.0.1") && url.path().starts_with("/api/v5/repos/") {
            return true;
        }
    }
    false
}

fn valid_path_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && !segment.contains('\\')
        && !segment.contains('/')
        && !segment.contains('%')
}

pub fn parse_source(raw: &str) -> Result<UpdateSource, &'static str> {
    if !allowed_url(raw) {
        return Err("source");
    }
    let url = Url::parse(raw).map_err(|_| "source")?;
    if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return Err("source");
    }

    if is_gitcode_host(&url) {
        let mut url = url;
        if url.host_str() == Some("gitcode.com") {
            let _ = url.set_host(Some(GITCODE_API_HOST));
        }

        let segments: Vec<&str> = url
            .path_segments()
            .map(|s| s.collect())
            .unwrap_or_default();

        if segments.len() != 7
            || segments[0] != "api"
            || segments[1] != "v5"
            || segments[2] != "repos"
            || segments[5] != "releases"
            || segments[6] != "latest"
        {
            return Err("release_source");
        }

        let owner = segments[3].to_owned();
        let repo = segments[4].to_owned();
        if !valid_path_segment(&owner) || !valid_path_segment(&repo) {
            return Err("release_source");
        }

        if url.query() != Some("type=latest") {
            return Err("release_source");
        }

        return Ok(UpdateSource::GitCodeLatest {
            api_url: url,
            owner,
            repo,
        });
    }

    Ok(UpdateSource::DirectManifest { url })
}

#[derive(serde::Deserialize, Debug)]
struct GitCodeRelease {
    tag_name: String,
    release_status: String,
    prerelease: bool,
    #[serde(default)]
    id: Option<serde_json::Value>,
    assets: Vec<GitCodeAsset>,
}

#[derive(serde::Deserialize, Debug)]
struct GitCodeAsset {
    name: String,
    browser_download_url: String,
}

fn is_allowed_gitcode_asset_host(url: &Url) -> bool {
    if matches!(
        url.host_str(),
        Some("gitcode.com" | "api.gitcode.com" | "raw.gitcode.com")
    ) {
        return true;
    }
    if cfg!(test) && url.host_str() == Some("127.0.0.1") {
        return true;
    }
    false
}

pub fn parse_gitcode_release(
    bytes: &[u8],
) -> Result<(Url, ReleaseIdentity, usize), &'static str> {
    let release: GitCodeRelease = serde_json::from_slice(bytes).map_err(|_| "release_api")?;
    let tag = release.tag_name.trim();
    if tag.is_empty() {
        return Err("release_api");
    }
    if release.release_status != "latest" || release.prerelease {
        return Err("release_state");
    }
    let asset_count = release.assets.len();
    let matching: Vec<_> = release
        .assets
        .into_iter()
        .filter(|a| a.name == GITCODE_MANIFEST_ASSET_NAME || a.name == GITCODE_MANIFEST_LEGACY_ASSET_NAME)
        .collect();

    let asset = match matching.len() {
        0 => return Err("release_asset_missing"),
        1 => matching.into_iter().next().unwrap(),
        _ => {
            let canonical: Vec<_> = matching
                .into_iter()
                .filter(|a| a.name == GITCODE_MANIFEST_ASSET_NAME)
                .collect();
            if canonical.len() == 1 {
                canonical.into_iter().next().unwrap()
            } else {
                return Err("release_asset_ambiguous");
            }
        }
    };

    if !allowed_url(&asset.browser_download_url) {
        return Err("release_source");
    }
    let download_url = Url::parse(&asset.browser_download_url).map_err(|_| "release_source")?;
    if !is_allowed_gitcode_asset_host(&download_url) {
        return Err("release_source");
    }

    let release_id = release.id.and_then(|v| match v {
        serde_json::Value::String(s) => Some(s),
        serde_json::Value::Number(n) => Some(n.to_string()),
        _ => None,
    });

    let identity = ReleaseIdentity {
        tag: tag.to_owned(),
        id: release_id,
    };

    Ok((download_url, identity, asset_count))
}

#[derive(Debug, PartialEq, Eq)]
pub enum FetchResult {
    Success(Vec<u8>),
    Retryable(&'static str, Option<Duration>),
    Fatal(&'static str),
}

pub fn fetch_document_single(
    client: &ureq::Agent,
    url: &str,
    limit: u64,
    is_api: bool,
    log: Option<&UpdateLog>,
    request: &str,
    timeout: Duration,
    redirects: u32,
) -> FetchResult {
    if !allowed_url(url) {
        return FetchResult::Fatal(if is_api { "release_source" } else { "source" });
    }
    let mut request_builder = client
        .get(url)
        .config()
        .max_redirects(redirects)
        .max_redirects_will_error(false)
        .timeout_global(Some(timeout))
        .build()
        .header("Cache-Control", "no-cache")
        .header("Pragma", "no-cache");
    if is_api {
        request_builder = request_builder.header("Accept", "application/json");
    }
    let response = match request_builder.call() {
        Ok(res) => res,
        Err(_) => return FetchResult::Retryable("network", None),
    };
    let status = response.status().as_u16();
    if let Some(log) = log {
        log.record(
            "metadata_response",
            serde_json::json!({
                "requestId": request,
                "phase": if is_api { "source_resolution" } else { "metadata" },
                "httpStatus": status,
            }),
        );
    }
    match status {
        200..=299 => {
            let mut bytes = Vec::new();
            if response
                .into_body()
                .into_reader()
                .take(limit + 1)
                .read_to_end(&mut bytes)
                .is_err()
            {
                return FetchResult::Retryable("network", None);
            }
            if bytes.len() as u64 > limit {
                return FetchResult::Fatal(if is_api { "release_api" } else { "manifest" });
            }
            FetchResult::Success(bytes)
        }
        300..=399 => {
            // API redirects are strictly forbidden by design 搂7.2
            // For manifest, reaching here means redirect hops were exhausted
            FetchResult::Fatal(if is_api { "release_api" } else { "manifest" })
        }
        401 => FetchResult::Fatal("release_auth"),
        403 => {
            let is_rate_limit = response
                .headers()
                .get("x-ratelimit-remaining")
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.trim() == "0");
            if is_api {
                if is_rate_limit {
                    FetchResult::Fatal("release_rate_limit")
                } else {
                    FetchResult::Fatal("release_auth")
                }
            } else if is_rate_limit {
                FetchResult::Fatal("network")
            } else {
                // Non-API static metadata hosts (e.g. raw.gitcode.com behind WAF/ELB)
                // can transiently return HTTP 403; preserve the denial if retries are exhausted.
                FetchResult::Retryable("release_auth", None)
            }
        }
        404 => {
            // 404 is not retryable
            FetchResult::Fatal(if is_api { "release_missing" } else { "manifest" })
        }
        408 => {
            // Request Timeout - retryable
            FetchResult::Retryable("network", None)
        }
        429 => {
            let retry_after = response
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.trim().parse::<u64>().ok())
                .map(Duration::from_secs);
            FetchResult::Retryable(
                if is_api { "release_rate_limit" } else { "network" },
                retry_after,
            )
        }
        500 | 502 | 503 | 504 => {
            // Transient 5xx - retryable
            FetchResult::Retryable("network", None)
        }
        400..=499 => {
            FetchResult::Fatal(if is_api { "release_api" } else { "manifest" })
        }
        _ => FetchResult::Fatal("network"),
    }
}

pub fn fetch_document_with_retry(
    client: &ureq::Agent,
    url: &str,
    limit: u64,
    is_api: bool,
    log: Option<&UpdateLog>,
    request: &str,
    deadline: std::time::Instant,
    redirects: u32,
) -> Result<(Vec<u8>, u32), &'static str> {
    let mut attempt = 1u32;
    let max_attempts = 3u32;
    let result = loop {
        let now = std::time::Instant::now();
        if now >= deadline {
            break Err("network");
        }
        let remaining = deadline - now;
        let per_request = remaining.min(MAX_SINGLE_REQUEST_TIMEOUT);

        match fetch_document_single(client, url, limit, is_api, log, request, per_request, redirects) {
            FetchResult::Success(bytes) => break Ok(bytes),
            FetchResult::Retryable(err, retry_after) => {
                if attempt >= max_attempts {
                    break Err(err);
                }
                let delay = if let Some(ra) = retry_after {
                    ra
                } else if cfg!(test) {
                    Duration::from_millis(10)
                } else if attempt == 1 {
                    Duration::from_millis(1000)
                } else {
                    Duration::from_millis(2000)
                };

                let now_after = std::time::Instant::now();
                let remaining = deadline.saturating_duration_since(now_after);
                if remaining.is_zero() || delay >= remaining {
                    break Err(err);
                }

                if let Some(log) = log {
                    log.record(
                        "metadata_retry_scheduled",
                        serde_json::json!({
                            "requestId": request,
                            "phase": if is_api { "source_resolution" } else { "metadata" },
                            "attempt": attempt,
                            "delayMs": delay.as_millis() as u64,
                        }),
                    );
                }
                std::thread::sleep(delay);
                attempt += 1;
            }
            FetchResult::Fatal(err) => break Err(err),
        }
    };
    if let Some(log) = log {
        log.record(
            "metadata_fetch_finished",
            serde_json::json!({
                "requestId": request,
                "phase": if is_api { "source_resolution" } else { "metadata" },
                "outcome": if result.is_ok() { "completed" } else { "failed" },
                "reason": result.as_ref().err().copied(),
                "attempts": attempt,
            }),
        );
    }
    result.map(|bytes| (bytes, attempt))
}

pub fn resolve_and_fetch(
    configured_url: &str,
    client: &ureq::Agent,
    log: Option<&UpdateLog>,
    request: &str,
) -> Result<ResolvedManifest, &'static str> {
    let total_deadline = std::time::Instant::now() + TOTAL_CHECK_BUDGET;
    let started = std::time::Instant::now();
    let source = parse_source(configured_url)?;
    match source {
        UpdateSource::DirectManifest { url } => {
            let (bytes, attempts) = fetch_document_with_retry(
                client,
                url.as_str(),
                crate::update_metadata::MANIFEST_LIMIT,
                false,
                log,
                request,
                total_deadline,
                super::HTTPS_REDIRECT_LIMIT,
            )?;
            if let Some(log) = log {
                log.record(
                    "source_resolution",
                    serde_json::json!({
                        "requestId": request,
                        "phase": "source_resolution",
                        "sourceKind": "direct",
                        "attempts": attempts,
                        "elapsedMs": started.elapsed().as_millis() as u64,
                    }),
                );
            }
            Ok(ResolvedManifest {
                configured_url: url.clone(),
                manifest_url: url,
                bytes,
                release: None,
                checked_at: SystemTime::now(),
            })
        }
        UpdateSource::GitCodeLatest { api_url, .. } => {
            let (api_bytes, api_attempts) = fetch_document_with_retry(
                client,
                api_url.as_str(),
                API_DOC_LIMIT,
                true,
                log,
                request,
                total_deadline,
                0,
            )?;
            let (manifest_url, release, asset_count) = parse_gitcode_release(&api_bytes)?;
            if let Some(log) = log {
                log.record(
                    "source_resolution",
                    serde_json::json!({
                        "requestId": request,
                        "phase": "source_resolution",
                        "sourceKind": "gitcode_latest",
                        "assetCount": asset_count,
                        "matchedAssets": 1,
                        "attempts": api_attempts,
                        "elapsedMs": started.elapsed().as_millis() as u64,
                    }),
                );
            }
            let (manifest_bytes, _manifest_attempts) = fetch_document_with_retry(
                client,
                manifest_url.as_str(),
                crate::update_metadata::MANIFEST_LIMIT,
                false,
                log,
                request,
                total_deadline,
                super::HTTPS_REDIRECT_LIMIT,
            )?;
            Ok(ResolvedManifest {
                configured_url: api_url,
                manifest_url,
                bytes: manifest_bytes,
                release: Some(release),
                checked_at: SystemTime::now(),
            })
        }
    }
}

#[cfg(test)]
#[path = "update_source_tests.rs"]
mod tests;
