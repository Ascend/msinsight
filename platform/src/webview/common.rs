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

use crate::logging::RustLogLevel;
use std::{path::Path, process::Command};

pub(super) const MIMETYPE_HTML: &str = "text/html";

// IPC 文本解析保留在 WebView 业务边界，日志模块只接收受限枚举，不感知原始文本。
// 仅允许两条精确消息以避免扩大控制面；拒绝内容和原始 IPC 输入绝不持久化。
pub(super) fn rust_log_level_from_ipc(front_end_msg: &str) -> Option<RustLogLevel> {
    match front_end_msg {
        "setRustLogLevel|DEBUG" => Some(RustLogLevel::Debug),
        "setRustLogLevel|INFO" => Some(RustLogLevel::Info),
        _ => None,
    }
}

// 仅记录前端静态资源名；目录跳转和异常字符不能进入日志。
pub(super) fn resource_name_for_log(path: &str) -> Option<&str> {
    let relative = path.strip_prefix("/resources/profiler/frontend/")?;
    if !relative
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"/._-".contains(&byte))
        || relative
            .split('/')
            .any(|part| matches!(part, "" | "." | ".."))
    {
        return None;
    }
    relative.rsplit('/').next()
}

pub(super) fn frontend_index_url(
    port: u16,
    acp_port: u16,
    capability_token: &str,
    acp_status: &str,
    acp_node_version: &str,
) -> String {
    let mut url = format!(
        "wry://localhost/resources/profiler/frontend/index.html?port={port}&acpStatus={acp_status}"
    );
    if matches!(acp_status, "ready" | "starting") && acp_port != 0 {
        url.push_str(&format!(
            "&acpPort={acp_port}&acpCapabilityToken={capability_token}"
        ));
    }
    if !acp_node_version.is_empty() {
        url.push_str(&format!("&acpNodeVersion={acp_node_version}"));
    }
    url
}

pub(super) fn handle_open_url_msg(front_end_msg: &str) {
    if let Some(index) = front_end_msg.find('|') {
        if index + 1 >= front_end_msg.len() {
            tracing::warn!(
                target: "msinsight_platform",
                event = "open_external_url_rejected",
                reason = "syntax_error"
            );
            return;
        }
        let url = &front_end_msg[index + 1..];
        open_in_explorer(url);
    }
}

pub(super) fn handle_open_project_msg(front_end_msg: &str) {
    if let Some(path) =
        front_end_msg.strip_prefix("openProjectInExplorer|select|")
    {
        let path = Path::new(path);
        if !path.is_absolute() || path.file_name().is_none() {
            return;
        }
        let path = path.to_owned();
        // Waiting for the file manager must not block the WebView event loop.
        std::thread::spawn(move || {
            reveal_file(&path, select_file, open_in_explorer)
        });
        return;
    }
    if let Some(index) = front_end_msg.find('|') {
        if index + 1 >= front_end_msg.len() {
            tracing::warn!(
                target: "msinsight_platform",
                event = "open_project_directory_rejected",
                reason = "syntax_error"
            );
            return;
        }
        let path = &front_end_msg[index + 1..];
        let mut path = Path::new(path);
        if !path.exists() {
            tracing::warn!(
                target: "msinsight_platform",
                event = "open_project_directory_rejected",
                reason = "path_unavailable"
            );
            return;
        }
        // 如果传入的 path 是一个文件，打开文件所在目录而不是文件
        if path.is_file() {
            path = path.parent().expect("Failed to get parent directory");
        }
        let path = path.to_str().expect("Path is not valid UTF-8");
        open_in_explorer(path);
    }
}

fn reveal_file(
    path: &Path,
    select: impl FnOnce(&Path) -> bool,
    open_folder: impl FnOnce(&str),
) {
    if path.is_file() && select(path) {
        return;
    }
    // Some desktops have no file selection service. The file may also
    // have been moved since the save completed.
    if let Some(parent) =
        path.parent().filter(|p| p.is_dir()).and_then(Path::to_str)
    {
        open_folder(parent);
    }
}

#[cfg(target_os = "windows")]
fn select_file(path: &Path) -> bool {
    Command::new("explorer.exe").arg("/select,").arg(path).spawn().is_ok()
}

#[cfg(target_os = "macos")]
fn select_file(path: &Path) -> bool {
    Command::new("open")
        .arg("-R")
        .arg(path)
        .output()
        .is_ok_and(|out| out.status.success())
}

#[cfg(target_os = "linux")]
fn select_file(path: &Path) -> bool {
    use gtk::{
        gio::{self, prelude::FileExt},
        glib::ToVariant,
    };

    let Ok(bus) =
        gio::bus_get_sync(gio::BusType::Session, None::<&gio::Cancellable>)
    else {
        return false;
    };
    let uri = gio::File::for_path(path).uri().to_string();
    bus.call_sync(
        Some("org.freedesktop.FileManager1"),
        "/org/freedesktop/FileManager1",
        "org.freedesktop.FileManager1",
        "ShowItems",
        Some(&(vec![uri], "").to_variant()),
        None,
        gio::DBusCallFlags::NONE,
        3000,
        None::<&gio::Cancellable>,
    )
    .is_ok()
}

pub(super) fn open_in_explorer(path: &str) {
    #[cfg(target_os = "windows")]
    let mut command = Command::new("explorer");
    #[cfg(target_os = "linux")]
    let mut command = Command::new("xdg-open");
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");

    match command.arg(path).spawn() {
        Ok(_) => tracing::debug!(
            target: "msinsight_platform",
            event = "external_opener_spawned",
            operation = "open"
        ),
        Err(_) => tracing::warn!(
            target: "msinsight_platform",
            event = "external_opener_spawn_failed",
            operation = "open",
            reason = "spawn_failed"
        ),
    }
}

pub(super) fn extract_mimetype(path: &str) -> &str {
    let mut mimetype = MIMETYPE_HTML;
    if let Some((_, ext)) = path.rsplit_once('.') {
        mimetype = match ext.to_ascii_lowercase().as_str() {
            "html" => "text/html",
            "js" => "text/javascript",
            "css" => "text/css",
            "svg" => "image/svg+xml",
            "png" => "image/png",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "jpg" | "jpeg" => "image/jpeg",
            "mp4" => "video/mp4",
            "webm" => "video/webm",
            "wasm" => "application/wasm",
            _ => MIMETYPE_HTML,
        }
    }

    mimetype
}

#[cfg(test)]
mod tests {
    use super::{extract_mimetype, reveal_file};

    #[test]
    fn reveal_selects_the_saved_file_or_opens_its_folder_once() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("改名后的报告 2.md");
        std::fs::write(&file, "report").unwrap();
        for supported in [true, false] {
            let mut selected = false;
            let mut opened = None;
            reveal_file(
                &file,
                |target| {
                    assert_eq!(target, file);
                    selected = true;
                    supported
                },
                |path| opened = Some(path.to_owned()),
            );
            assert!(selected);
            assert_eq!(
                opened.as_deref(),
                if supported { None } else { dir.path().to_str() }
            );
        }
        std::fs::remove_file(&file).unwrap();
        let mut opened = None;
        reveal_file(
            &file,
            |_| unreachable!(),
            |path| opened = Some(path.to_owned()),
        );
        assert_eq!(opened.as_deref(), dir.path().to_str());
    }

    #[test]
    fn extract_mimetype_recognizes_frontend_asset_types() {
        for (path, expected) in [
            ("/resources/profiler/frontend/index.html", "text/html"),
            (
                "/resources/profiler/frontend/static/js/main.js",
                "text/javascript",
            ),
            ("/resources/profiler/frontend/static/css/main.css", "text/css"),
            (
                "/resources/profiler/frontend/static/media/timeline.svg",
                "image/svg+xml",
            ),
            ("/resources/profiler/frontend/static/media/shot.png", "image/png"),
            (
                "/resources/profiler/frontend/static/media/reset-timeline.gif",
                "image/gif",
            ),
            (
                "/resources/profiler/frontend/static/media/demo.webp",
                "image/webp",
            ),
            (
                "/resources/profiler/frontend/static/media/photo.jpg",
                "image/jpeg",
            ),
            (
                "/resources/profiler/frontend/static/media/photo.jpeg",
                "image/jpeg",
            ),
            ("/resources/profiler/frontend/static/media/demo.mp4", "video/mp4"),
            ("/resources/profiler/frontend/static/media/demo.HASH.MP4", "video/mp4"),
            ("/resources/profiler/frontend/static/media/poster.HASH.JPG", "image/jpeg"),
            (
                "/resources/profiler/frontend/static/media/demo.webm",
                "video/webm",
            ),
            (
                "/resources/profiler/frontend/static/wasm/module.wasm",
                "application/wasm",
            ),
            ("/resources/profiler/frontend/unknown", "text/html"),
        ] {
            assert_eq!(extract_mimetype(path), expected, "{path:?}");
        }
    }
}
