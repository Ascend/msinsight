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
//! Integrity helpers for update metadata and packages fetched over HTTPS.
//! Platform adapters perform the installer-specific checks.
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::Read,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

const DOCUMENT_LIMIT: usize = 256 * 1024;

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Package completeness enforced before download and install: a full package
/// with explicit size, os, arch, file name and a supported installer protocol.
pub fn require_complete_package(
    update: &crate::update_metadata::AvailableUpdate,
) -> Result<(), &'static str> {
    if update.package.size_bytes.is_none_or(|size| size == 0)
        || update.package.os.is_none()
        || update.package.arch.is_none()
        || update.package.file_name.is_none()
        || update.package.kind.as_deref() != Some("full")
        || !update.package.installable()
    {
        return Err("manifest");
    }
    Ok(())
}

/// Parse fetched metadata bytes into an available update for `current`.
pub fn resolve(
    bytes: Vec<u8>,
    current: &semver::Version,
) -> Result<Option<crate::update_metadata::AvailableUpdate>, &'static str> {
    let update = crate::update_metadata::parse_manifest(&bytes, current)?;
    if let Some(update) = &update {
        require_complete_package(update)?;
    }
    Ok(update)
}

pub fn verify_hash(
    file: &mut File,
    expected: &str,
    size: u64,
) -> Result<(), &'static str> {
    use std::io::{Seek, SeekFrom};
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("checksum");
    }
    file.seek(SeekFrom::Start(0)).map_err(|_| "installer")?;
    let (length, actual) = file_digest(file, Some(size), None)?;
    if length == 0 || length != size || !actual.eq_ignore_ascii_case(expected) {
        return Err("checksum");
    }
    Ok(())
}

pub(crate) fn file_digest(
    file: &mut File,
    size_limit: Option<u64>,
    cancelled: Option<&AtomicBool>,
) -> Result<(u64, String), &'static str> {
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536];
    let mut length = 0u64;
    loop {
        if cancelled.is_some_and(|flag| flag.load(Ordering::Acquire)) {
            return Err("cancelled");
        }
        let n = file.read(&mut buffer).map_err(|_| "installer")?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        length = length.checked_add(n as u64).ok_or("checksum")?;
        if size_limit.is_some_and(|limit| length > limit) {
            return Err("checksum");
        }
    }
    Ok((length, hex(&hash.finalize())))
}

pub fn verify_local_package(
    metadata: &Path,
    package: &Path,
    version: &str,
) -> Result<(), &'static str> {
    verify_local_package_bound(metadata, package, version, None, None)
}

pub fn verify_local_package_bound(
    metadata: &Path,
    package: &Path,
    version: &str,
    expected_sha256: Option<&str>,
    expected_size: Option<u64>,
) -> Result<(), &'static str> {
    fn bounded(path: &Path, limit: usize) -> Result<Vec<u8>, &'static str> {
        let mut bytes = Vec::new();
        File::open(path)
            .map_err(|_| "manifest")?
            .take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "manifest")?;
        if bytes.len() > limit {
            return Err("manifest");
        }
        Ok(bytes)
    }
    let update = resolve(
        bounded(metadata, DOCUMENT_LIMIT)?,
        &crate::update_support::product_version()?,
    )?
    .ok_or("package")?;
    if crate::update_metadata::current_version(&update.candidate.version)
        != crate::update_metadata::current_version(version)
    {
        return Err("package");
    }
    let meta_sha256 =
        update.package.sha256.as_deref().ok_or("checksum_missing")?;
    let meta_size = update.package.size_bytes.ok_or("manifest")?;
    if let Some(exp_sha256) = expected_sha256 {
        if !exp_sha256.is_empty() && !meta_sha256.eq_ignore_ascii_case(exp_sha256)
        {
            return Err("checksum");
        }
    }
    if let Some(exp_size) = expected_size {
        if exp_size > 0 && meta_size != exp_size {
            return Err("checksum");
        }
    }
    verify_hash(
        &mut File::open(package).map_err(|_| "installer")?,
        meta_sha256,
        meta_size,
    )
}

// Verification-only entry runs before GUI, services, user profiles and root
// admission. It cannot install anything or accept trust anchors from
// command-line arguments.
pub fn verification_entry() -> Option<i32> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let mode = args.first()?.to_str()?;
    if mode == "--msinsight-installation-key" {
        if args.len() != 1 {
            return Some(1);
        }
        let result = (|| {
            let executable = std::env::current_exe().ok()?;
            let directory = executable.parent()?;
            let root = if cfg!(target_os = "macos") {
                directory.parent()?.parent()?
            } else {
                directory
            };
            crate::installation_gate::installation_key(root).ok()
        })();
        if let Some(key) = result {
            println!("{key}");
            return Some(0);
        }
        return Some(1);
    }
    #[cfg(unix)]
    if mode == "--msinsight-verify-repair" {
        // Interrupted-install repair gating was removed by decision.
        return Some(1);
    }
    if mode == "--msinsight-product-info" {
        if args.len() != 1 {
            return Some(1);
        }
        let version = match crate::update_support::product_version_string() {
            Ok(version) => version,
            Err(_) => return Some(1),
        };
        println!(
            "{}",
            serde_json::json!({"productId":"msinsight", "version":version,
            "os":std::env::consts::OS, "arch":std::env::consts::ARCH})
        );
        return Some(0);
    }
    if mode == "--msinsight-verify-update" {
        // metadata package version [expected_sha256 expected_size]
        let result = if args.len() == 4 {
            args[3].to_str().ok_or("package").and_then(|version| {
                verify_local_package(
                    Path::new(&args[1]),
                    Path::new(&args[2]),
                    version,
                )
            })
        } else if args.len() >= 6 {
            args[3].to_str().ok_or("package").and_then(|version| {
                let exp_sha256 = args[4].to_str().filter(|s| !s.is_empty());
                let exp_size =
                    args[5].to_str().and_then(|s| s.parse::<u64>().ok());
                verify_local_package_bound(
                    Path::new(&args[1]),
                    Path::new(&args[2]),
                    version,
                    exp_sha256,
                    exp_size,
                )
            })
        } else {
            Err("package")
        };
        return Some(if result.is_ok() { 0 } else { 1 });
    }
    #[cfg(windows)]
    if mode == "--msinsight-verify-installer" {
        use std::io::Write;
        let result = if args.len() == 4 {
            args[2]
                .to_str()
                .zip(args[3].to_str())
                .and_then(|(hash, size)| {
                    size.parse().ok().map(|size| (hash, size))
                })
                .ok_or("checksum")
                .and_then(|(hash, size)| {
                    crate::update_windows_trust::guard(
                        Path::new(&args[1]),
                        hash,
                        size,
                    )
                })
        } else {
            Err("installer_signature")
        };
        match result {
            Ok(()) => {
                println!("TRUSTED");
                let _ = std::io::stdout().flush();
                return Some(0);
            }
            Err(code) => {
                println!("TRUST:{code}");
                let _ = std::io::stdout().flush();
                return Some(1);
            }
        }
    }
    if mode.starts_with("--msinsight-") {
        return Some(1);
    }
    None
}

#[cfg(test)]
#[path = "update_trust_tests.rs"]
mod tests;
