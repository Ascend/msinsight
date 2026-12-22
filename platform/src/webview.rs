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

pub(crate) mod cleanup;
mod common;
#[cfg(windows)]
pub mod webview2err;

use crate::resource::resolve_frontend_resource_path;
use crate::frontend_asset::{read_frontend_asset, AssetRequest};
use common::{
    extract_mimetype, frontend_index_url, handle_open_project_msg, handle_open_url_msg,
    open_in_explorer, resource_name_for_log, rust_log_level_from_ipc, MIMETYPE_HTML,
};
use std::{borrow::Cow, path::PathBuf, sync::Arc};
#[cfg(target_os = "macos")]
use muda::{Menu, PredefinedMenuItem, Submenu};
pub use wry::webview_version;
use tao::{
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoop, EventLoopBuilder, EventLoopProxy},
    window::{Window, WindowBuilder},
};
use wry::{
    http::{header::CONTENT_TYPE, Response},
    FileDropEvent, WebView, WebViewBuilder,
};

#[cfg(feature = "desktop-updater")]
pub use crate::updater::AppEvent;
#[cfg(not(feature = "desktop-updater"))]
pub enum AppEvent {
    FileDrop(PathBuf),
    SaveReport(crate::report_save::Request),
    #[cfg(target_os = "macos")]
    OpenCitation(String),
}

fn create_webview(
    window: &Window,
    cache_path: Arc<PathBuf>,
    resource_path: Arc<PathBuf>,
    port: u16,
    acp_port: u16,
    capability_token: &str,
    acp_status: &str,
    acp_node_version: &str,
    proxy: Arc<EventLoopProxy<AppEvent>>,
    log_level_control: Option<crate::logging::LogLevelControl>,
) -> wry::Result<WebView> {
    // Wry only borrows Window in newer versions; run_event_loop owns it later.
    let ipc_proxy = proxy.clone();
    let save_token = capability_token.to_owned();
    #[cfg(target_os = "macos")]
    let citation_proxy = proxy.clone();
    let builder = WebViewBuilder::new(&window)
        .with_initialization_script("window.msinsightReportSaveSupported = true;")
        .with_initialization_script({
            #[cfg(feature = "desktop-updater")]
            {
                crate::updater::initialization_script()
            }
            #[cfg(not(feature = "desktop-updater"))]
            {
                "window.msinsightUpdaterSupported = false;"
            }
        })
        .with_custom_protocol("wry".into(), move |request| {
            let path = request.uri().path();
            if path == "/acp-startup-status" {
                let status = crate::default::acp_runtime_status();
                let mut response = build_protocol_response(
                    200,
                    "application/json",
                    Cow::Owned(format!("{{\"status\":\"{status}\"}}").into_bytes()),
                );
                response.headers_mut().insert("cache-control", "no-store".parse().unwrap());
                return response;
            }
            let resource_name =
                resource_name_for_log(path).unwrap_or("<redacted>");
            let resource = match resolve_frontend_resource_path(&resource_path, path) {
                Ok(resource) => resource,
                Err(_) => {
                    tracing::warn!(
                        target: "msinsight_platform",
                        event = "resource_read_failed",
                        resource_name,
                        reason = "invalid_path"
                    );
                    return build_protocol_response(404, MIMETYPE_HTML, Cow::Borrowed(b"Not Found".as_slice()));
                }
            };
            // Without validators, an If-Range condition cannot be satisfied.
            let asset_request = match request.method().as_str() {
                "HEAD" => AssetRequest::Head,
                "GET" if !request.headers().contains_key("if-range") => {
                    AssetRequest::Get(request.headers().get("range").and_then(|value| value.to_str().ok()))
                }
                _ => AssetRequest::Get(None),
            };
            let asset = match read_frontend_asset(&resource, asset_request) {
                Ok(asset) => asset,
                Err(_) => {
                    tracing::warn!(
                        target: "msinsight_platform",
                        event = "resource_read_failed",
                        resource_name,
                        reason = "read_failed"
                    );
                    return build_protocol_response(404, MIMETYPE_HTML, Cow::Borrowed(b"Not Found".as_slice()));
                }
            };

            let mimetype = extract_mimetype(path);
            tracing::debug!(
                target: "msinsight_platform",
                event = "resource_read_succeeded",
                resource_name,
                response_mime = mimetype
            );

            let mut response = build_protocol_response(asset.status, mimetype, Cow::Owned(asset.body));
            response.headers_mut().insert("accept-ranges", "bytes".parse().unwrap());
            response.headers_mut().insert("content-length", asset.content_length.to_string().parse().unwrap());
            if let Some(range) = asset.content_range {
                response.headers_mut().insert("content-range", range.parse().unwrap());
            }
            response
        })
        .with_url(frontend_index_url(port, acp_port, capability_token, acp_status, acp_node_version).as_str())
        .with_file_drop_handler(move |ev| {
            match ev {
                FileDropEvent::Dropped { paths, .. } => {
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
        .with_ipc_handler(move |front_end_msg| {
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
            // "showLogInExplorer"表示打开日志路径
            if front_end_msg == "showLogInExplorer" {
                tracing::debug!(
                    target: "msinsight_platform",
                    event = "open_log_directory_requested"
                );
                open_in_explorer(cache_path.as_ref().to_str().expect("Cache path is not valid UTF-8"));
                return;
            }
            // "openProjectInExplorer|***"表示打开文件路径，***是文件的具体路径
            if front_end_msg.starts_with("openProjectInExplorer") {
                tracing::debug!(
                    target: "msinsight_platform",
                    event = "open_project_directory_requested"
                );
                handle_open_project_msg(&front_end_msg);
                return;
            }
            // "openUrl|***"表示打开外部链接，***是具体的链接路径
            if front_end_msg.starts_with("openUrl") {
                tracing::debug!(
                    target: "msinsight_platform",
                    event = "open_external_url_requested"
                );
                handle_open_url_msg(&front_end_msg);
                return;
            }
        });
    #[cfg(target_os = "macos")]
    let builder = builder.with_new_window_req_handler(move |url| {
        if !crate::citation::is_document_url(&url) {
            return true;
        }
        if citation_proxy.send_event(AppEvent::OpenCitation(url)).is_err() {
            tracing::warn!(target: "msinsight_platform", event = "citation_window_request_failed");
        }
        false
    });
    builder.build()
}

fn build_protocol_response(
    status: u16,
    mimetype: &str,
    content: Cow<'static, [u8]>,
) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, mimetype)
        .body(content)
        .unwrap_or_else(|_| Response::new(Cow::Borrowed(b"Internal Server Error".as_slice())))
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

// Keep Window alive because WebView only borrows its native handle.
pub fn run_event_loop(
    event_loop: EventLoop<AppEvent>,
    webview: WebView,
    window: Window,
    _cache_path: PathBuf,
    #[cfg(all(unix, feature = "desktop-updater"))] backend_pid: u32,
) {
    #[cfg(feature = "desktop-updater")]
    let mut updater = crate::updater::Updater::new(_cache_path);
    #[cfg(all(unix, feature = "desktop-updater"))]
    updater.configure_backend(backend_pid);
    #[cfg(feature = "desktop-updater")]
    let sender: crate::updater::Sender = {
        let proxy = event_loop.create_proxy();
        Arc::new(move |event| {
            let _ = proxy.send_event(AppEvent::UpdateWorker(event));
        })
    };
    #[cfg(target_os = "macos")]
    let mut documents = std::collections::HashMap::new();
    let mut report_directory = None;
    event_loop.run(move |event, _target, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            #[cfg(target_os = "macos")]
            Event::UserEvent(AppEvent::OpenCitation(url)) => {
                match create_document_window(_target, url) {
                    Ok((view, document)) => {
                        documents.insert(document.id(), (view, document));
                    }
                    Err(_) => tracing::warn!(target: "msinsight_platform", event = "citation_window_failed"),
                }
            }
            #[cfg(target_os = "macos")]
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested | WindowEvent::Destroyed,
                ..
            } if crate::citation::handle_document_close(&mut documents, window.id(), window_id) => {}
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
                window.set_visible(false);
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
                let result = request.run(&mut report_directory, &window);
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
                    window.set_visible(false);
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

#[cfg(target_os = "macos")]
fn create_document_window(
    target: &tao::event_loop::EventLoopWindowTarget<AppEvent>,
    url: String,
) -> wry::Result<(WebView, Window)> {
    let window = WindowBuilder::new()
        .with_title("MindStudio Insight - Documentation")
        .with_visible(false)
        .build(target)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
    // Remote documents must not inherit the main window's IPC or local resource protocol.
    let view = WebViewBuilder::new(&window)
        .with_url(url)
        .with_navigation_handler(|url| url.starts_with("https://"))
        .build()?;
    window.set_visible(true);
    Ok((view, window))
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

#[cfg(windows)]
fn set_windows_icon(window: &Window, root_path: &PathBuf) {
    use tao::{platform::windows::IconExtWindows, window::Icon};

    window.set_window_icon(
        Icon::from_path(
            root_path
                .to_path_buf()
                .join("resources/images/icons/mindstudio.ico"),
            None,
        )
        .ok(),
    );
}

#[cfg(target_os = "macos")]
fn init_macos_menu() {
    let menu = Menu::new();
    let window_menu = Submenu::with_items(
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(None),
            &PredefinedMenuItem::hide(None),
            &PredefinedMenuItem::hide_others(None),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::services(None),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::close_window(None),
            &PredefinedMenuItem::quit(None),
        ],
    )
    .expect("Error occurred when create window menu");
    window_menu.set_as_windows_menu_for_nsapp();

    let edit_menu = Submenu::with_items(
        "Edit",
        true,
        &[
            &PredefinedMenuItem::cut(None),
            &PredefinedMenuItem::copy(None),
            &PredefinedMenuItem::paste(None),
            &PredefinedMenuItem::select_all(None),
        ],
    )
    .expect("Error occurred when create edit menu");

    menu.append_items(&[&window_menu, &edit_menu])
        .expect("Error occurred when create app menu");
    menu.init_for_nsapp();
}

// run script
pub fn run_script(
    root_path: &PathBuf,
    cache_path: &PathBuf,
    port: u16,
    acp_port: u16,
    capability_token: &str,
    acp_status: &str,
    acp_node_version: &str,
    log_level_control: Option<crate::logging::LogLevelControl>,
) -> wry::Result<(EventLoop<AppEvent>, WebView, Window)> {
    let event_loop = EventLoopBuilder::<AppEvent>::with_user_event().build();

    let proxy = Arc::new(event_loop.create_proxy());

    let window_builder: WindowBuilder = WindowBuilder::new()
        .with_title("MindStudio Insight")
        .with_maximized(true);

    #[cfg(target_os = "macos")]
    init_macos_menu();

    // EventLoop dispatches window events but does not own the Window.
    let window = window_builder.build(&event_loop).map_err(|error| {
        std::io::Error::new(std::io::ErrorKind::Other, error)
    })?;

    let resource_path = Arc::new(root_path.to_path_buf());

    let log_path = Arc::new(cache_path.to_path_buf());

    #[cfg(windows)]
    set_windows_icon(&window, root_path);

    let webview = create_webview(
        &window,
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

    Ok((event_loop, webview, window))
}

#[cfg(test)]
mod tests {
    use super::*;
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
