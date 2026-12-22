/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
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

#[path = "webview/cleanup.rs"]
pub(crate) mod cleanup;
#[path = "webview/common.rs"]
mod common;

#[cfg(feature = "desktop-updater")]
pub use crate::updater::AppEvent;
#[cfg(not(feature = "desktop-updater"))]
pub enum AppEvent {
    FileDrop(PathBuf),
    SaveReport(crate::report_save::Request),
}
use crate::resource::resolve_frontend_resource_path;
use crate::frontend_asset::{read_frontend_asset, AssetRequest};
use common::{
    extract_mimetype, frontend_index_url, handle_open_project_msg, handle_open_url_msg,
    open_in_explorer, resource_name_for_log, rust_log_level_from_ipc, MIMETYPE_HTML,
};
use std::{path::PathBuf, sync::Arc};

pub use wry024::webview::webview_version;
use wry024::{
    application::{
        event::{Event, WindowEvent},
        event_loop::{ControlFlow, EventLoop, EventLoopProxy},
        window::{Window, WindowBuilder},
    },
    http::{header::CONTENT_TYPE, Response},
    webview::{FileDropEvent, WebView, WebViewBuilder},
};

fn create_webview(
    window: Window,
    cache_path: Arc<PathBuf>,
    resource_path: Arc<PathBuf>,
    port: u16,
    acp_port: u16,
    capability_token: &str,
    acp_status: &str,
    acp_node_version: &str,
    proxy: Arc<EventLoopProxy<AppEvent>>,
    log_level_control: Option<crate::logging::LogLevelControl>,
) -> wry024::Result<WebView> {
    let ipc_proxy = proxy.clone();
    let save_token = capability_token.to_owned();
    WebViewBuilder::new(window)?
        .with_initialization_script("window.msinsightReportSaveSupported = true;")
        .with_initialization_script({
            #[cfg(feature = "desktop-updater")]
            { crate::updater::initialization_script() }
            #[cfg(not(feature = "desktop-updater"))]
            { "window.msinsightUpdaterSupported = false;" }
        })
        .with_custom_protocol("wry".into(), move |request| {
            let path = request.uri().path();
            if path == "/acp-startup-status" {
                let status = crate::default::acp_runtime_status();
                return Response::builder()
                    .header(CONTENT_TYPE, "application/json")
                    .header("cache-control", "no-store")
                    .body(format!("{{\"status\":\"{status}\"}}").into_bytes().into())
                    .map_err(Into::into);
            }
            let resource_name =
                resource_name_for_log(path).unwrap_or("<redacted>");
            let resource = match resolve_frontend_resource_path(&resource_path, path) {
                Ok(resource) => resource,
                Err(e) => {
                    tracing::warn!(
                        target: "msinsight_platform",
                        event = "resource_read_failed",
                        resource_name,
                        reason = "invalid_path"
                    );
                    return Err(wry024::Error::Io(e));
                }
            };
            let asset_request = match request.method().as_str() {
                "HEAD" => AssetRequest::Head,
                "GET" if !request.headers().contains_key("if-range") => {
                    AssetRequest::Get(request.headers().get("range").and_then(|value| value.to_str().ok()))
                }
                _ => AssetRequest::Get(None),
            };
            let asset = match read_frontend_asset(&resource, asset_request) {
                Ok(asset) => asset,
                Err(e) => {
                    tracing::warn!(
                        target: "msinsight_platform",
                        event = "resource_read_failed",
                        resource_name,
                        reason = "read_failed"
                    );
                    return Err(wry024::Error::Io(e));
                }
            };

            let mimetype = extract_mimetype(path);
            tracing::debug!(
                target: "msinsight_platform",
                event = "resource_read_succeeded",
                resource_name,
                response_mime = mimetype
            );

            let mut response = Response::builder()
                .status(asset.status)
                .header(CONTENT_TYPE, mimetype)
                .header("accept-ranges", "bytes")
                .header("content-length", asset.content_length);
            if let Some(range) = asset.content_range {
                response = response.header("content-range", range);
            }
            response.body(asset.body.into()).map_err(Into::into)
        })
        .with_url(
            frontend_index_url(port, acp_port, capability_token, acp_status, acp_node_version)
                .as_str(),
        )?
        .with_file_drop_handler(move |_, ev| {
            match ev {
                FileDropEvent::Dropped(paths) => {
                    tracing::debug!(
                        target: "msinsight_platform",
                        event = "file_drop_received",
                        file_count = paths.len()
                    );
                    if let Some(path) = paths.first() {
                        match proxy.send_event(AppEvent::FileDrop(path.to_owned())) {
                            Ok(()) => tracing::debug!(
                                target: "msinsight_platform",
                                event = "file_drop_event_sent"
                            ),
                            Err(_) => tracing::warn!(
                                target: "msinsight_platform",
                                event = "file_drop_event_send_failed",
                                reason = "send_failed"
                            ),
                        }
                    }
                }
                _ => {}
            }

            true
        })
        .with_ipc_handler(move |_, front_end_msg| {
            if let Some(request) = crate::report_save::Request::parse(&front_end_msg, &save_token) {
                if ipc_proxy.send_event(AppEvent::SaveReport(request)).is_err() {
                    tracing::warn!(target: "msinsight_platform", event = "report_save_request_failed");
                }
                return;
            }
            #[cfg(feature = "desktop-updater")]
            if let Some(request) = crate::updater::Request::parse(&front_end_msg) {
                if ipc_proxy.send_event(AppEvent::UpdateRequest(request)).is_err() {
                    tracing::warn!(
                        target: "msinsight_platform",
                        event = "update_request_send_failed"
                    );
                }
                return;
            }
            if let Some(level) = rust_log_level_from_ipc(&front_end_msg) {
                if let Some(control) = log_level_control.as_ref() {
                    control.set_level(level);
                }
                return;
            }
            if front_end_msg == "showLogInExplorer" {
                tracing::debug!(
                    target: "msinsight_platform",
                    event = "open_log_directory_requested"
                );
                open_in_explorer(
                    cache_path
                        .as_ref()
                        .to_str()
                        .expect("Cache path is not valid UTF-8"),
                );
                return;
            }
            if front_end_msg.starts_with("openProjectInExplorer") {
                tracing::debug!(
                    target: "msinsight_platform",
                    event = "open_project_directory_requested"
                );
                handle_open_project_msg(&front_end_msg);
                return;
            }
            if front_end_msg.starts_with("openUrl") {
                tracing::debug!(
                    target: "msinsight_platform",
                    event = "open_external_url_requested"
                );
                handle_open_url_msg(&front_end_msg);
            }
        })
        .build()
}

fn handle_user_event(webview: &WebView, path: PathBuf) {
    match webview.evaluate_script(&format!("window.handleDrop({:#?})", path)) {
        Ok(()) => tracing::debug!(
            target: "msinsight_platform",
            event = "file_drop_script_submitted"
        ),
        Err(_) => tracing::warn!(
            target: "msinsight_platform",
            event = "file_drop_script_submission_failed",
            reason = "submission_failed"
        ),
    }
}

pub fn run_event_loop(
    event_loop: EventLoop<AppEvent>,
    webview: WebView,
    _cache_path: PathBuf,
    #[cfg(feature = "desktop-updater")]
    backend_pid: u32,
) {
    #[cfg(feature = "desktop-updater")]
    let mut updater = crate::updater::Updater::new(_cache_path);
    #[cfg(feature = "desktop-updater")]
    updater.configure_backend(backend_pid);
    #[cfg(feature = "desktop-updater")]
    let sender: crate::updater::Sender = {
        let proxy = event_loop.create_proxy();
        Arc::new(move |event| {
            let _ = proxy.send_event(AppEvent::UpdateWorker(event));
        })
    };
    let mut report_directory = None;
    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                #[cfg(feature = "desktop-updater")]
                if updater.installation_pending() {
                    updater.request(crate::updater::Request::Cancel, sender.clone());
                    send_update_state(&webview, &updater);
                    return;
                }
                cleanup::handle_close_requested();
                *control_flow = ControlFlow::Exit;
            }
            Event::WindowEvent {
                event: WindowEvent::Destroyed,
                ..
            } => {
                cleanup::handle_close_requested();
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(AppEvent::FileDrop(path)) => handle_user_event(&webview, path),
            Event::UserEvent(AppEvent::SaveReport(request)) => {
                let result = request.run(&mut report_directory, webview.window());
                if webview.evaluate_script(&result).is_err() {
                    tracing::warn!(target: "msinsight_platform", event = "report_save_reply_failed");
                }
            }
            #[cfg(feature = "desktop-updater")]
            Event::UserEvent(AppEvent::UpdateRequest(request)) => {
                updater.request(request, sender.clone());
                send_update_state(&webview, &updater);
            }
            #[cfg(feature = "desktop-updater")]
            Event::UserEvent(AppEvent::UpdateWorker(event)) => {
                if updater.worker_event(event, sender.clone()) {
                    cleanup::handle_close_requested();
                    *control_flow = ControlFlow::Exit;
                } else {
                    send_update_state(&webview, &updater);
                }
            }
            _ => (),
        }
    });
}

#[cfg(feature = "desktop-updater")]
fn send_update_state(webview: &WebView, updater: &crate::updater::Updater) {
    if webview.evaluate_script(&updater.state_script()).is_err() {
        tracing::warn!(
            target: "msinsight_platform",
            event = "update_state_script_failed"
        );
    }
}

pub fn run_script(
    root_path: &PathBuf,
    cache_path: &PathBuf,
    port: u16,
    acp_port: u16,
    capability_token: &str,
    acp_status: &str,
    acp_node_version: &str,
    log_level_control: Option<crate::logging::LogLevelControl>,
) -> wry024::Result<(EventLoop<AppEvent>, WebView)> {
    let event_loop = EventLoop::with_user_event();

    let proxy = Arc::new(event_loop.create_proxy());

    let window = WindowBuilder::new()
        .with_title("MindStudio Insight")
        .with_maximized(true)
        .build(&event_loop)
        .map_err(|error| {
            std::io::Error::new(std::io::ErrorKind::Other, error)
        })?;

    let resource_path = Arc::new(root_path.to_path_buf());
    let log_path = Arc::new(cache_path.to_path_buf());
    let webview = create_webview(
        window,
        log_path,
        resource_path,
        port,
        acp_port,
        capability_token,
        acp_status,
        acp_node_version,
        proxy,
        log_level_control,
    )?;

    Ok((event_loop, webview))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "desktop-updater")]
    pub use crate::updater::AppEvent;
    use crate::logging::RustLogLevel;

    #[test]
    fn frontend_url_forwards_ready_connection_and_optional_version() {
        assert_eq!(
            frontend_index_url(9000, 9090, "test-token", "starting", ""),
            "wry://localhost/resources/profiler/frontend/index.html?port=9000&acpStatus=starting&acpPort=9090&acpCapabilityToken=test-token"
        );
        assert_eq!(
            frontend_index_url(9000, 9090, "test-token", "ready", "22.14.0"),
            "wry://localhost/resources/profiler/frontend/index.html?port=9000&acpStatus=ready&acpPort=9090&acpCapabilityToken=test-token&acpNodeVersion=22.14.0"
        );
        assert_eq!(
            frontend_index_url(9000, 9090, "test-token", "ready", ""),
            "wry://localhost/resources/profiler/frontend/index.html?port=9000&acpStatus=ready&acpPort=9090&acpCapabilityToken=test-token"
        );
    }

    #[test]
    fn frontend_url_omits_connection_without_ready_nonzero_port() {
        for (status, port) in [
            ("ready", 0),
            ("missing-node", 9090),
            ("unsupported-node", 9090),
            ("start-failed", 9090),
            ("starting", 0),
            ("Ready", 9090),
            ("", 9090),
        ] {
            for version in ["", "18.20.0"] {
                let mut expected = format!(
                    "wry://localhost/resources/profiler/frontend/index.html?port=9000&acpStatus={status}"
                );
                if !version.is_empty() {
                    expected.push_str(&format!("&acpNodeVersion={version}"));
                }
                assert_eq!(
                    frontend_index_url(9000, port, "test-token", status, version),
                    expected
                );
            }
        }
    }

    #[test]
    fn resource_log_name_identifies_frontend_assets() {
        for (path, expected) in [
            ("/resources/profiler/frontend/index.html", "index.html"),
            (
                "/resources/profiler/frontend/static/js/main.7d331fa9.js",
                "main.7d331fa9.js",
            ),
            (
                "/resources/profiler/frontend/static/icons/gpu.svg",
                "gpu.svg",
            ),
        ] {
            assert_eq!(resource_name_for_log(path), Some(expected));
        }
    }

    #[test]
    fn resource_log_name_rejects_unrelated_or_malformed_paths() {
        for path in [
            "/Users/private/profile.json",
            "/resources/profiler/frontend-private/profile.json",
            "/resources/profiler/frontend/",
            "/resources/profiler/frontend/../private.json",
            "/resources/profiler/frontend/./private.json",
            "/resources/profiler/frontend/static\\private.json",
            "/resources/profiler/frontend/%2e%2e/private.json",
            "/resources/profiler/frontend/index.html?token=private",
            "/resources/profiler/frontend/private\n.js",
            "/resources/profiler/frontend/用户.json",
        ] {
            assert_eq!(resource_name_for_log(path), None, "{path:?}");
        }
    }

    #[test]
    fn rust_log_level_ipc_accepts_only_two_exact_messages() {
        assert_eq!(
            rust_log_level_from_ipc("setRustLogLevel|DEBUG"),
            Some(RustLogLevel::Debug)
        );
        assert_eq!(
            rust_log_level_from_ipc("setRustLogLevel|INFO"),
            Some(RustLogLevel::Info)
        );

        for message in [
            "setRustLogLevel|debug",
            "setRustLogLevel|WARN",
            "setRustLogLevel|ERROR",
            "setRustLogLevel|TRACE",
            "setRustLogLevel|OFF",
            "setRustLogLevel|",
            "setRustLogLevel|DEBUG|extra",
            " setRustLogLevel|DEBUG",
            "setRustLogLevel|INFO ",
            "PRIVATE_RAW_IPC_SENTINEL",
        ] {
            assert_eq!(rust_log_level_from_ipc(message), None, "{message:?}");
        }
    }
}
