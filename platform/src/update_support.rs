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

use crate::update_metadata::{current_version, AvailableUpdate, Candidate, Target};
use semver::Version;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{fs, path::Path, process::Command};

#[cfg_attr(not(any(all(not(debug_assertions), feature = "default"), test)), allow(dead_code))]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum UpdateError {
    Version,
    ReleaseWithdrawn,
    PlatformInstallationPending,
    InstallerProtocol,
    Installer,
    Package,
    Handoff,
    Source,
    Cancelled,
    Checksum,
    ChecksumMissing,
    InstallerSignature,
    InstallerLayout,
    InstallerMount,
    Network,
    Manifest,
    Release,
    Write,
    PrepareWrite,
    InstallerSpace,
    Authorization,
    InstallLocation,
    Custom(&'static str),
}

#[cfg_attr(not(any(all(not(debug_assertions), feature = "default"), test)), allow(dead_code))]
impl UpdateError {
    pub(crate) const fn as_code(self) -> &'static str {
        match self {
            Self::Version => "version",
            Self::ReleaseWithdrawn => "release_withdrawn",
            Self::PlatformInstallationPending => "platform_installation_pending",
            Self::InstallerProtocol => "installer_protocol",
            Self::Installer => "installer",
            Self::Package => "package",
            Self::Handoff => "handoff",
            Self::Source => "source",
            Self::Cancelled => "cancelled",
            Self::Checksum => "checksum",
            Self::ChecksumMissing => "checksum_missing",
            Self::InstallerSignature => "installer_signature",
            Self::InstallerLayout => "installer_layout",
            Self::InstallerMount => "installer_mount",
            Self::Network => "network",
            Self::Manifest => "manifest",
            Self::Release => "release",
            Self::Write => "write",
            Self::PrepareWrite => "prepare_write",
            Self::InstallerSpace => "installer_space",
            Self::Authorization => "authorization",
            Self::InstallLocation => "install_location",
            Self::Custom(code) => code,
        }
    }

    pub(crate) fn from_code(code: &'static str) -> Self {
        match code {
            "version" => Self::Version,
            "release_withdrawn" => Self::ReleaseWithdrawn,
            "platform_installation_pending" => Self::PlatformInstallationPending,
            "installer_protocol" => Self::InstallerProtocol,
            "installer" => Self::Installer,
            "package" => Self::Package,
            "handoff" => Self::Handoff,
            "source" => Self::Source,
            "cancelled" => Self::Cancelled,
            "checksum" => Self::Checksum,
            "checksum_missing" => Self::ChecksumMissing,
            "installer_signature" => Self::InstallerSignature,
            "installer_layout" => Self::InstallerLayout,
            "installer_mount" => Self::InstallerMount,
            "network" => Self::Network,
            "manifest" => Self::Manifest,
            "release" => Self::Release,
            "write" => Self::Write,
            "prepare_write" => Self::PrepareWrite,
            "installer_space" => Self::InstallerSpace,
            "authorization" => Self::Authorization,
            "install_location" => Self::InstallLocation,
            other => Self::Custom(other),
        }
    }

    pub(crate) const fn invalidates_cached_package(self) -> bool {
        matches!(
            self,
            Self::Checksum
                | Self::ChecksumMissing
                | Self::Installer
                | Self::InstallerSignature
                | Self::InstallerLayout
                | Self::InstallerMount
        )
    }
}

const VERSION_INFO_JSON: &str = include_str!("../../modules/framework/src/version_info.json");

#[cfg_attr(not(any(all(not(debug_assertions), feature = "default"), test)), allow(dead_code))]
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersistedCheck {
    #[serde(default)]
    pub(crate) source_key: String,
    pub(crate) last_checked_at: u64,
    pub(crate) candidate: Option<Candidate>,
    #[serde(default)]
    pub(crate) update: Option<AvailableUpdate>,
}

pub(crate) fn build_product_version(metadata: &str) -> Result<String, &'static str> {
    #[derive(serde::Deserialize)]
    struct ProductVersion {
        version: String,
    }
    let product: ProductVersion = serde_json::from_str(metadata).map_err(|_| "version")?;
    current_version(&product.version).ok_or("version")?;
    Ok(product.version)
}

pub(crate) fn product_version_string() -> Result<String, &'static str> {
    build_product_version(VERSION_INFO_JSON)
}

pub(crate) fn product_version() -> Result<Version, &'static str> {
    let raw = product_version_string()?;
    current_version(&raw).ok_or("version")
}

#[cfg_attr(not(any(all(not(debug_assertions), feature = "default"), test)), allow(dead_code))]
pub(crate) fn load_persisted_check(update_dir: &Path) -> Option<PersistedCheck> {
    let bytes = fs::read(update_dir.join("last_check.json")).ok()?;
    serde_json::from_slice::<PersistedCheck>(&bytes).ok()
}

/// Remove the old restart authorization *before* asking the source. If the new
/// result cannot be persisted (or the process exits), absence fails closed.
pub(crate) fn begin_persisted_check(dir: &Path) -> std::io::Result<(fs::File, Option<PersistedCheck>)> {
    fs::create_dir_all(dir)?;
    let lock = fs::OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .open(dir.join("last_check.lock"))?;
    lock.try_lock().map_err(std::io::Error::from)?;
    let previous = load_persisted_check(dir);
    match fs::remove_file(dir.join("last_check.json")) {
        Ok(()) => {},
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
        Err(e) => return Err(e),
    }
    Ok((lock, previous))
}

#[cfg_attr(not(any(all(not(debug_assertions), feature = "default"), test)), allow(dead_code))]
pub(crate) fn save_persisted_check(
    update_dir: &Path,
    source_key: String,
    last_checked_at: u64,
    candidate: Option<Candidate>,
    update: Option<AvailableUpdate>,
) -> std::io::Result<()> {
    use std::io::Write;
    let persisted = PersistedCheck { source_key, last_checked_at, candidate, update };
    fs::create_dir_all(update_dir)?;
    let check_file = update_dir.join("last_check.json");
    let temp_file = update_dir.join(format!("last_check.json.tmp.{}", std::process::id()));
    let mut f = fs::File::create(&temp_file)?;
    f.write_all(&serde_json::to_vec(&persisted)?)?;
    f.sync_all()?;
    drop(f);
    fs::rename(temp_file, check_file)
}

#[cfg_attr(not(any(all(not(debug_assertions), feature = "default"), test)), allow(dead_code))]
pub fn bridge_supported() -> bool {
    Target::new(std::env::consts::OS, std::env::consts::ARCH).is_some()
}

#[cfg_attr(not(any(all(not(debug_assertions), feature = "default"), test)), allow(dead_code))]
pub fn initialization_script() -> &'static str {
    if bridge_supported() {
        "(function(){ if (window.self === window.top) { window.msinsightUpdaterSupported = true; } else { try { delete window.msinsightUpdaterSupported; window.msinsightUpdaterSupported = false; Object.defineProperty(window, 'msinsightUpdaterSupported', { value: false, writable: false, configurable: false }); } catch(e){} try { if (window.ipc) { window.ipc.postMessage = function(){}; Object.defineProperty(window.ipc, 'postMessage', { value: function(){}, writable: false, configurable: false }); } } catch(e){} try { Object.defineProperty(window, 'ipc', { value: Object.freeze({ postMessage: function(){} }), writable: false, configurable: false }); } catch(e){} try { if (window.chrome && window.chrome.webview) { window.chrome.webview.postMessage = function(){}; Object.defineProperty(window.chrome.webview, 'postMessage', { value: function(){}, writable: false, configurable: false }); } } catch(e){} try { if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ipc) { window.webkit.messageHandlers.ipc.postMessage = function(){}; Object.defineProperty(window.webkit.messageHandlers.ipc, 'postMessage', { value: function(){}, writable: false, configurable: false }); } } catch(e){} try { window.addEventListener('msinsight:update', function(e){ e.stopImmediatePropagation(); }, true); } catch(e){} } })();"
    } else {
        "window.msinsightUpdaterSupported = false;"
    }
}

#[cfg_attr(not(any(all(not(debug_assertions), feature = "default"), test)), allow(dead_code))]
pub(crate) fn log_directory_command(directory: &Path) -> Command {
    #[cfg(windows)]
    let mut command = Command::new("explorer.exe");
    #[cfg(target_os = "linux")]
    let mut command = Command::new("xdg-open");
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    command.arg(directory);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
}
