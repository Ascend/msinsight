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
#[cfg(windows)]
use std::os::windows::fs::OpenOptionsExt;
use std::{
    fs::{self, File, OpenOptions, TryLockError},
    io,
    ops::Deref,
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Clone)]
pub struct CachedPackage {
    pub path: PathBuf,
    // Keep the file in use across download, event delivery and installation preparation.
    _reader: Arc<File>,
}

impl CachedPackage {
    pub fn open(path: PathBuf) -> std::io::Result<Self> {
        let reader = File::open(&path)?;
        #[cfg(unix)]
        reader.try_lock_shared().map_err(|_| {
            std::io::Error::other("Package is unavailable or already in use")
        })?;
        Ok(Self { _reader: Arc::new(reader), path })
    }
}

impl Deref for CachedPackage {
    type Target = PathBuf;
    fn deref(&self) -> &Self::Target {
        &self.path
    }
}

impl AsRef<Path> for CachedPackage {
    fn as_ref(&self) -> &Path {
        &self.path
    }
}

fn managed_name(path: &Path) -> Option<&str> {
    let name = path.file_name()?.to_str()?;
    let name = name.strip_suffix(".part").unwrap_or(name);
    let id = name.strip_prefix("package-").and_then(|name| {
        ["exe", "zip", "dmg"]
            .iter()
            .find_map(|extension| name.strip_suffix(&format!(".{extension}")))
    })?;
    if id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Some(name);
    }
    // Preserve compatibility with the process/time fallback identifier.
    id.split_once('-').is_some_and(|(pid, time)| {
        !pid.is_empty()
            && !time.is_empty()
            && pid.bytes().all(|b| b.is_ascii_digit())
            && time.bytes().all(|b| b.is_ascii_digit())
    }).then_some(name)
}

pub(super) struct PackageCacheLock {
    _file: File,
}

impl PackageCacheLock {
    pub(super) fn try_acquire(path: &Path) -> io::Result<Option<Self>> {
        let name = managed_name(path).ok_or(io::ErrorKind::InvalidInput)?;
        if !path.parent().is_some_and(safe_directory) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let lock_path = path.with_file_name(format!("{name}.lock"));
        // The lock cannot live on the package inode: publication renames it and retry may delete it.
        // Leave the empty sidecar in place so waiters always lock the same file.
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW);
        }
        #[cfg(windows)]
        {
            use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};
            options.share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
        }
        let file = options.open(lock_path)?;
        match file.try_lock() {
            Ok(()) => Ok(Some(Self { _file: file })),
            Err(TryLockError::WouldBlock) => Ok(None),
            Err(TryLockError::Error(error)) => Err(error),
        }
    }

    pub(super) fn remove_unused(&self, path: &Path) -> bool {
        if !fs::symlink_metadata(path)
            .is_ok_and(|info| info.is_file() && !info.file_type().is_symlink())
        {
            return false;
        }
        // CachedPackage readers can outlive the download lock.
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        options.share_mode(0x00000004);
        let Ok(_probe) = options.open(path) else {
            return false;
        };
        #[cfg(unix)]
        if _probe.try_lock().is_err() {
            return false;
        }
        fs::remove_file(path).is_ok()
    }
}

pub fn remove_unused(path: &Path) -> bool {
    PackageCacheLock::try_acquire(path)
        .ok()
        .flatten()
        .is_some_and(|lock| lock.remove_unused(path))
}

pub fn cleanup(directory: &Path) -> usize {
    cleanup_directory(directory, None, true)
}

pub fn prune_after_check(directory: &Path, retain: Option<&Path>) -> usize {
    cleanup_directory(directory, retain, false)
}

fn cleanup_directory(directory: &Path, retain: Option<&Path>, _legacy_startup: bool) -> usize {
    if !safe_directory(directory) {
        return 0;
    }
    let Ok(entries) = fs::read_dir(directory) else {
        return 0;
    };
    let keep_name = retain.and_then(managed_name);
    entries
        .flatten()
        .filter(|entry| {
            // Both the complete file and its resumable sibling belong to this candidate.
            if keep_name.is_some() && managed_name(&entry.path()) == keep_name {
                return false;
            }
            // Retain recent Unix partials for resume; the package lock protects active downloads.
            #[cfg(unix)]
            if _legacy_startup && entry.file_name().to_string_lossy().ends_with(".part") {
                if let Ok(meta) = entry.metadata() {
                    if let Ok(modified) = meta.modified() {
                        if let Ok(elapsed) = modified.elapsed() {
                            if elapsed < std::time::Duration::from_secs(60) {
                                return false;
                            }
                        }
                    }
                }
            }
            remove_unused(&entry.path())
        })
        .count()
}

fn safe_directory(directory: &Path) -> bool {
    fs::symlink_metadata(directory)
        .is_ok_and(|info| info.is_dir() && !info.file_type().is_symlink())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "msinsight-cache-test-{}-{now}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed),
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn package(&self, extension: &str) -> PathBuf {
            let path =
                self.0.join(format!("package-{}.{extension}", "a".repeat(32)));
            fs::write(&path, b"synthetic package").unwrap();
            path
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn readers_and_clones_protect_each_supported_container() {
        for extension in ["exe", "zip", "dmg"] {
            let directory = TestDirectory::new();
            let path = directory.package(extension);
            let reader = CachedPackage::open(path.clone()).unwrap();
            let clone = reader.clone();
            assert_eq!(cleanup(&directory.0), 0);
            drop(reader);
            assert!(!remove_unused(&path));
            drop(clone);
            assert_eq!(cleanup(&directory.0), 1);
            assert!(!path.exists());
        }
    }

    #[test]
    fn a_download_reader_stays_protected_after_rename() {
        let directory = TestDirectory::new();
        let partial = directory.package("zip.part");
        let ready = partial.with_extension("");
        let mut reader = CachedPackage::open(partial.clone()).unwrap();
        fs::rename(&partial, &ready).unwrap();
        reader.path = ready.clone();
        assert_eq!(cleanup(&directory.0), 0);
        drop(reader);
        assert!(remove_unused(&ready));
    }

    #[test]
    fn startup_does_not_race_an_unlocked_new_partial_file() {
        let directory = TestDirectory::new();
        let partial = directory.package("dmg.part");
        assert_eq!(cleanup(&directory.0), 0);
        assert!(partial.exists());
        // Cancellation knows its own partial path and may explicitly reclaim it.
        assert!(remove_unused(&partial));
    }

    #[test]
    fn exclusive_use_prevents_a_new_download_reader() {
        let directory = TestDirectory::new();
        let path = directory.package("zip");
        let exclusive = File::open(&path).unwrap();
        exclusive.try_lock().unwrap();
        assert!(CachedPackage::open(path.clone()).is_err());
        drop(exclusive);
        assert!(CachedPackage::open(path).is_ok());
    }

    #[test]
    fn symlinked_directories_and_unrelated_files_are_never_cleaned() {
        let directory = TestDirectory::new();
        let external = directory.0.join("external");
        fs::create_dir(&external).unwrap();
        let user = external.join(format!("package-{}.dmg", "b".repeat(32)));
        fs::write(&user, b"user").unwrap();
        let link = directory.0.join("cache");
        std::os::unix::fs::symlink(&external, &link).unwrap();
        assert_eq!(cleanup(&link), 0);
        assert!(!remove_unused(&link.join(user.file_name().unwrap())));
        assert_eq!(fs::read(user).unwrap(), b"user");
        let unrelated = directory.0.join("user.zip");
        fs::write(&unrelated, b"user").unwrap();
        assert!(!remove_unused(&unrelated));
    }
}
