/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
use std::{
    io::{self, Write},
    path::{Path, PathBuf},
};

use serde::Deserialize;
use serde_json::json;
#[cfg(not(target_os = "linux"))]
use tao::window::Window;
#[cfg(target_os = "linux")]
use wry024::application::window::Window;

const MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    id: String,
    authorization: String,
    filename: String,
    content: String,
}

impl Request {
    // WebView IPC can also be visible in subframes. The sandboxed report
    // body never receives the viewer's capability or a native file path.
    pub(crate) fn parse(message: &str, token: &str) -> Option<Self> {
        let raw = message.strip_prefix("saveReport|")?;
        if token.is_empty() || raw.len() > MAX_BYTES * 2 {
            return None;
        }
        let mut request: Self = serde_json::from_str(raw).ok()?;
        if request.authorization.strip_prefix("Bearer ") != Some(token)
            || request.id.len() != 32
            || !request.id.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return None;
        }
        request.authorization.clear();
        Some(request)
    }

    fn extension(&self) -> io::Result<&'static str> {
        let name = &self.filename;
        if name.len() <= 240
            && !name.starts_with('.')
            && !name
                .chars()
                .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
            && self.content.len() <= MAX_BYTES
        {
            if name.ends_with(".html")
                && self.content.starts_with("<!doctype html>")
            {
                return Ok("html");
            }
            if name.ends_with(".md") && self.content.starts_with("# ") {
                return Ok("md");
            }
        }
        Err(io::ErrorKind::InvalidInput.into())
    }

    pub(crate) fn run(
        self,
        directory: &mut Option<PathBuf>,
        window: &Window,
    ) -> String {
        let result = self.save(directory, |name, extension, folder| {
            choose_file(window, name, extension, folder.filter(|p| p.is_dir()))
        });
        let (status, path) = match result {
            Ok(Some(path)) => {
                ("saved", Some(path.to_string_lossy().into_owned()))
            }
            Ok(None) => ("cancelled", None),
            Err(_) => ("failed", None),
        };
        let detail = json!({ "id": self.id, "status": status, "path": path });
        format!("window.dispatchEvent(new CustomEvent('msinsight:reportSave',{{detail:{detail}}}));")
    }

    fn save(
        &self,
        directory: &mut Option<PathBuf>,
        mut pick: impl FnMut(
            &str,
            &str,
            Option<&Path>,
        ) -> io::Result<Option<PathBuf>>,
    ) -> io::Result<Option<PathBuf>> {
        let extension = self.extension()?;
        let mut name = self.filename.clone();
        let mut folder =
            directory.clone().filter(|path| path.is_dir()).or_else(downloads);
        while let Some(mut path) = pick(&name, extension, folder.as_deref())? {
            let parent =
                path.parent().ok_or(io::ErrorKind::InvalidInput)?.to_owned();
            let needs_suffix = !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case(extension));
            if needs_suffix {
                path.as_mut_os_string().push(format!(".{extension}"));
                // The system only confirmed the exact name shown in its dialog.
                // Show the completed filename before replacing an existing file.
                if path.try_exists()? {
                    name = path
                        .file_name()
                        .ok_or(io::ErrorKind::InvalidInput)?
                        .to_string_lossy()
                        .into_owned();
                    folder = Some(parent);
                    continue;
                }
            }
            let mut file = tempfile::NamedTempFile::new_in(&parent)?;
            file.write_all(self.content.as_bytes())?;
            file.as_file().sync_all()?;
            if needs_suffix {
                file.persist_noclobber(&path)?;
            } else {
                file.persist(&path)?;
            }
            *directory = Some(parent);
            return Ok(Some(path));
        }
        Ok(None)
    }
}

#[cfg(target_os = "windows")]
fn choose_file(
    window: &Window,
    name: &str,
    ext: &str,
    folder: Option<&Path>,
) -> io::Result<Option<PathBuf>> {
    let label = if ext == "html" { "HTML" } else { "Markdown" };
    let mut dialog = rfd::FileDialog::new()
        .set_parent(window)
        .add_filter(label, &[ext])
        .set_file_name(name);
    if let Some(path) = folder {
        dialog = dialog.set_directory(path);
    }
    Ok(dialog.save_file())
}

#[cfg(target_os = "macos")]
fn choose_file(
    _window: &Window,
    name: &str,
    ext: &str,
    folder: Option<&Path>,
) -> io::Result<Option<PathBuf>> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSModalResponseCancel, NSModalResponseOK, NSSavePanel,
    };
    use objc2_foundation::{NSArray, NSString, NSURL};

    let main = MainThreadMarker::new().ok_or(io::ErrorKind::Other)?;
    let panel = NSSavePanel::savePanel(main);
    if let Some(url) = folder.and_then(NSURL::from_directory_path) {
        panel.setDirectoryURL(Some(&url));
    }
    panel.setNameFieldStringValue(&NSString::from_str(name));
    panel.setCanCreateDirectories(true);
    // Keep support for SDKs predating UniformTypeIdentifiers (macOS 11).
    #[allow(deprecated)]
    panel.setAllowedFileTypes(Some(&NSArray::from_retained_slice(&[
        NSString::from_str(ext),
    ])));
    let response = panel.runModal();
    if response == NSModalResponseCancel {
        return Ok(None);
    }
    if response != NSModalResponseOK {
        return Err(io::ErrorKind::Other.into());
    }
    panel
        .URL()
        .and_then(|url| url.to_file_path())
        .map(Some)
        .ok_or_else(|| io::ErrorKind::InvalidData.into())
}

#[cfg(target_os = "linux")]
fn choose_file(
    window: &Window,
    name: &str,
    ext: &str,
    folder: Option<&Path>,
) -> io::Result<Option<PathBuf>> {
    use gtk::{
        prelude::*, FileChooserAction, FileChooserNative, FileFilter,
        ResponseType,
    };
    use wry024::application::platform::unix::WindowExtUnix;

    let dialog = FileChooserNative::new(
        None,
        Some(window.gtk_window()),
        FileChooserAction::Save,
        None,
        None,
    );
    dialog.set_do_overwrite_confirmation(true);
    if let Some(path) = folder {
        dialog.set_current_folder(path);
    }
    dialog.set_current_name(name);
    let filter = FileFilter::new();
    filter.add_pattern(&format!("*.{ext}"));
    dialog.add_filter(&filter);
    if dialog.run() != ResponseType::Accept {
        return Ok(None);
    }
    dialog.filename().map(Some).ok_or_else(|| io::ErrorKind::InvalidData.into())
}

fn downloads() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    if let Some(path) = std::env::var_os("XDG_DOWNLOAD_DIR").map(PathBuf::from)
    {
        if path.is_absolute() {
            return Some(path);
        }
    }
    std::env::home_dir().map(|home| home.join("Downloads"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn message() -> serde_json::Value {
        json!({
            "id": "1234567890abcdef1234567890abcdef",
            "authorization": "Bearer test",
            "filename": "通信分析_V2_20261221.md",
            "content": "# 通信分析\n",
        })
    }

    fn request() -> Request {
        Request::parse(&format!("saveReport|{}", message()), "test").unwrap()
    }

    #[test]
    fn requires_valid_capability_and_request_id_and_rejects_target_paths() {
        let raw = format!("saveReport|{}", message());
        assert!(Request::parse(&raw, "").is_none());
        assert!(Request::parse(&raw, "wrong").is_none());
        assert!(Request::parse("saveReport|{", "test").is_none());
        for (key, value) in [("id", "bad"), ("path", "/tmp/a.md")] {
            let mut data = message();
            data[key] = json!(value);
            assert!(
                Request::parse(&format!("saveReport|{data}"), "test").is_none()
            );
        }
    }

    #[test]
    fn invalid_names_or_content_never_open_the_chooser() {
        for name in [
            "../a.md",
            r"C:\a.md",
            ".hidden.md",
            "a.exe",
            "wrong.html",
            "a\0.md",
        ] {
            let mut item = request();
            item.filename = name.into();
            assert!(item.save(&mut None, |_, _, _| unreachable!()).is_err());
        }
        let mut item = request();
        item.content.push_str(&"x".repeat(MAX_BYTES));
        assert!(item.save(&mut None, |_, _, _| unreachable!()).is_err());
    }

    #[test]
    fn remembers_only_successful_choices_and_completes_extensions() {
        let dir = tempfile::tempdir().unwrap();
        let mut last = None;
        let item = request();
        let saved = item
            .save(&mut last, |name, ext, _| {
                assert_eq!(name, item.filename);
                assert_eq!(ext, "md");
                Ok(Some(dir.path().join("自定义")))
            })
            .unwrap()
            .unwrap();
        assert_eq!(saved, dir.path().join("自定义.md"));
        assert_eq!(fs::read_to_string(&saved).unwrap(), item.content);
        assert_eq!(
            item.save(&mut last, |_, _, folder| {
                assert_eq!(folder, Some(dir.path()));
                Ok(None)
            })
            .unwrap(),
            None
        );
        assert!(item
            .save(&mut last, |_, _, _| Ok(Some(
                dir.path().join("missing/report.md")
            )))
            .is_err());
        assert_eq!(last.as_deref(), Some(dir.path()));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn chooser_failure_is_distinct_from_cancellation() {
        let mut last = None;
        let item = request();
        let result =
            item.save(&mut last, |_, _, _| Err(io::ErrorKind::Other.into()));
        assert!(result.is_err());
        assert_eq!(item.save(&mut last, |_, _, _| Ok(None)).unwrap(), None);
        assert!(last.is_none());
    }

    #[test]
    fn asks_again_before_replacing_a_file_after_adding_the_extension() {
        let dir = tempfile::tempdir().unwrap();
        let existing = dir.path().join("report.html");
        fs::write(&existing, "original").unwrap();
        let mut item = request();
        item.filename = "analysis.html".into();
        item.content = "<!doctype html><title>报告</title>".into();
        let mut last = None;
        let mut calls = 0;
        let result = item
            .save(&mut last, |name, ext, folder| {
                calls += 1;
                assert_eq!(ext, "html");
                if calls == 1 {
                    return Ok(Some(dir.path().join("report")));
                }
                assert_eq!(name, "report.html");
                assert_eq!(folder, Some(dir.path()));
                Ok(None)
            })
            .unwrap();
        assert!(result.is_none() && last.is_none());
        assert_eq!(calls, 2);
        assert_eq!(fs::read_to_string(&existing).unwrap(), "original");
        item.save(&mut last, |_, _, _| Ok(Some(existing.clone()))).unwrap();
        assert_eq!(fs::read_to_string(&existing).unwrap(), item.content);
    }
}
