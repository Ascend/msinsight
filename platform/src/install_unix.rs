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
use std::path::{Path, PathBuf};

fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn installation_root(
    application: &Path,
    platform: &str,
) -> Result<PathBuf, &'static str> {
    if platform == "linux"
        && application
            .file_name()
            .is_some_and(|name| name == "MindStudio-Insight")
    {
        return application
            .parent()
            .map(Path::to_path_buf)
            .ok_or("install_location");
    }
    if platform == "macos"
        && application
            .file_name()
            .is_some_and(|name| name == "MindStudioInsight")
    {
        let macos = application.parent().ok_or("install_location")?;
        let contents = macos.parent().ok_or("install_location")?;
        let bundle = contents.parent().ok_or("install_location")?;
        if macos.file_name().is_some_and(|name| name == "MacOS")
            && contents.file_name().is_some_and(|name| name == "Contents")
            && bundle.extension().is_some_and(|name| name == "app")
        {
            return Ok(bundle.to_path_buf());
        }
    }
    Err("install_location")
}

fn worker_command(args: &[String]) -> String {
    let source = include_str!("installer_unix_worker.sh").replace("\r\n", "\n");
    let control =
        include_str!("installer_unix_control.py").replace("\r\n", "\n");
    let values: Vec<_> = args
        .iter()
        .take(8)
        .cloned()
        .chain([include_str!("installer_prepare.py").replace("\r\n", "\n")])
        .chain(args.iter().skip(8).take(4).cloned())
        .chain([control.clone()])
        .chain(args.iter().skip(12).cloned())
        .collect();
    let inner = std::iter::once("/bin/sh".to_owned())
        .chain(["-c".to_owned(), source.clone(), "msinsight-update".to_owned()])
        .map(|value| quote(&value))
        .collect::<Vec<_>>()
        .join(" ")
        + " \"$@\"";
    let prefix =
        source.split_once("# LOCK_BOUNDARY").expect("Install lock boundary").0;
    let wrapper = format!("saved_path=$PATH\n{prefix}\nif [ \"$platform\" = linux ]; then python=$(PATH=\"$saved_path:/usr/local/bin:/usr/bin:/bin\" command -v python3 2>/dev/null || echo /usr/bin/python3); else python=\"$target/Contents/Resources/python/bin/python3\"; fi\nexec \"$python\" -I -B -c {} --run-worker \"$platform\" \"$target\" \"$state\" \"$task\" -- {inner}",
        quote(&control));
    [
        "/bin/sh".to_owned(),
        "-c".to_owned(),
        wrapper,
        "msinsight-lock".to_owned(),
    ]
    .into_iter()
    .chain(values)
    .map(|value| quote(&value))
    .collect::<Vec<_>>()
    .join(" ")
}

fn relay_script(values: &[(&str, String)]) -> String {
    let source = include_str!("installer_unix_relay.sh").replace("\r\n", "\n");
    let mut output = String::new();
    let mut remaining = source.as_str();
    while let Some(start) = remaining.find("@@") {
        let Some(end) = remaining[start + 2..].find("@@") else {
            break;
        };
        output.push_str(&remaining[..start]);
        let length = start + 2 + end + 2;
        let token = &remaining[start..length];
        if let Some((_, value)) = values.iter().find(|(key, _)| *key == token) {
            output.push_str(&quote(value));
        } else {
            output.push_str(token);
        }
        remaining = &remaining[length..];
    }
    output.push_str(remaining);
    output
}

#[cfg(unix)]
fn find_linux_python() -> Option<PathBuf> {
    for candidate in ["/usr/bin/python3", "/usr/local/bin/python3", "/bin/python3"] {
        let p = Path::new(candidate);
        if p.is_file() {
            return Some(p.to_path_buf());
        }
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let p = dir.join("python3");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

#[cfg(unix)]
fn find_unix_nohup() -> Option<PathBuf> {
    for candidate in ["/usr/bin/nohup", "/bin/nohup"] {
        let p = Path::new(candidate);
        if p.is_file() {
            return Some(p.to_path_buf());
        }
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let p = dir.join("nohup");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

#[cfg(unix)]
fn wait_for_preparation(
    preparation: &mut std::process::Child,
    ticket: &super::InstallTicket,
    cancelled: &std::sync::atomic::AtomicBool,
) -> Result<std::process::ExitStatus, &'static str> {
    use std::{sync::atomic::Ordering, thread, time::Duration};

    let mut abort_requested = false;
    loop {
        if !abort_requested && cancelled.load(Ordering::Acquire) {
            // Python owns the mount and must finish detaching it before we remove the job.
            ticket.abort();
            abort_requested = true;
        }
        if let Some(status) = preparation.try_wait().map_err(|_| "installer")? {
            return Ok(status);
        }
        thread::sleep(Duration::from_millis(100));
    }
}

#[cfg(unix)]
pub fn authorize_installer(
    installer: &Path,
    directory: &Path,
    logs: &Path,
    version: &str,
    task: &str,
    cancelled: &std::sync::atomic::AtomicBool,
    backend_pid: u32,
    metadata: &[u8],
    package: &crate::update_metadata::Package,
) -> Result<super::InstallTicket, &'static str> {
    use super::InstallTicket;
    use std::{
        fs::{self, DirBuilder, OpenOptions},
        io::{BufRead, BufReader, Read},
        os::unix::fs::{DirBuilderExt, OpenOptionsExt},
        process::{Command, Stdio},
        sync::{atomic::Ordering, mpsc},
        thread,
        time::{Duration, Instant},
    };

    if task.is_empty()
        || task.len() > 100
        || !task.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("installer");
    }
    let application = std::env::current_exe()
        .and_then(fs::canonicalize)
        .map_err(|_| "install_location")?;
    let platform = std::env::consts::OS;
    let target = installation_root(&application, platform)?;
    let python = if platform == "linux" {
        find_linux_python().ok_or("installer_tools")?
    } else {
        let macos_python = target.join("Contents/Resources/python/bin/python3");
        if !macos_python.is_file() {
            return Err("installer_tools");
        }
        macos_python
    };
    let nohup = find_unix_nohup().ok_or("installer_tools")?;
    fs::create_dir_all(directory).map_err(|_| "prepare_write")?;
    let job = directory.join(format!("{task}.work"));
    if job.exists() {
        let _ = fs::remove_dir_all(&job);
    }
    DirBuilder::new().mode(0o700).create(&job).map_err(|_| "prepare_write")?;
    fs::write(job.join("meta.json"), metadata)
        .map_err(|_| "prepare_write")?;
    let marker = directory.join(format!("{task}.commit"));
    let ready = directory.join(format!("{task}.commit.ready"));
    let abort = directory.join(format!("{task}.commit.abort"));
    let _ = fs::remove_file(&marker);
    let _ = fs::remove_file(&ready);
    let _ = fs::remove_file(&abort);
    let mut ticket = InstallTicket::reserve(marker.clone())?;
    let result = job.join("result");
    for (path, value) in
        [(&ready, b"".as_slice()), (&result, b"pending".as_slice())]
    {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true).mode(0o600);
        use std::io::Write;
        options
            .open(path)
            .and_then(|mut file| file.write_all(value))
            .map_err(|_| "prepare_write")?;
    }
    let prepare = job.join("prepare.py");
    fs::write(&prepare, include_str!("installer_prepare.py"))
        .map_err(|_| "prepare_write")?;
    let plan_path = job.join("plan.json");
    let plan = serde_json::json!({
        "platform": platform, "arch": std::env::consts::ARCH, "version": version,
        "installer": installer, "application": application, "target": target,
        "job": job, "commit": marker,
    });
    fs::write(
        &plan_path,
        serde_json::to_vec(&plan).map_err(|_| "installer_layout")?,
    )
    .map_err(|_| "prepare_write")?;
    let mut preparation = Command::new(&python)
        .args(["-I", "-B"])
        .arg(&prepare)
        .arg(&plan_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "installer_tools")?;
    let status = wait_for_preparation(&mut preparation, &ticket, cancelled)?;
    let mut output = String::new();
    if let Some(stdout) = preparation.stdout.take() {
        stdout
            .take(8192)
            .read_to_string(&mut output)
            .map_err(|_| "installer")?;
    }
    if !status.success() && output.trim() == "installer_mount" {
        // A failed detach may leave a mount inside the job. Do not recurse into it.
        let _ = fs::remove_file(&ready);
        return Err("installer_mount");
    }
    if !status.success() || cancelled.load(Ordering::Acquire) {
        let _ = fs::remove_dir_all(&job);
        let _ = fs::remove_file(&ready);
        if cancelled.load(Ordering::Acquire) {
            return Err("cancelled");
        }
        return Err(match output.trim() {
            "cancelled" => "cancelled",
            "authorization" => "authorization",
            "install_location" => "install_location",
            "mac_disk_image" => "mac_disk_image",
            "mac_move_to_applications" => "mac_move_to_applications",
            "installer_tools" => "installer_tools",
            "installer_space" => "installer_space",
            "installer_signature" => "installer_signature",
            "install_data_location" => "install_data_location",
            _ => "installer_layout",
        });
    }
    let prepared: serde_json::Value =
        serde_json::from_str(&output).map_err(|_| "installer_layout")?;
    let privileged =
        prepared["needsAuthorization"].as_bool().ok_or("installer_layout")?;
    if privileged
        && platform == "linux"
        && (!Path::new("/usr/bin/pkexec").is_file()
            || (std::env::var_os("DISPLAY").is_none()
                && std::env::var_os("WAYLAND_DISPLAY").is_none()))
    {
        let _ = fs::remove_dir_all(&job);
        let _ = fs::remove_file(&ready);
        return Err("installer_tools");
    }
    if cancelled.load(Ordering::Acquire) {
        let _ = fs::remove_dir_all(&job);
        let _ = fs::remove_file(&ready);
        return Err("cancelled");
    }
    // Elevated writers must never open status/log files in the user's cache.
    let state = if privileged {
        let temporary =
            fs::canonicalize("/var/tmp").map_err(|_| "install_location")?;
        temporary.join(format!("msinsight-state-{task}"))
    } else {
        job.join("state")
    };
    if state.symlink_metadata().is_ok() {
        return Err("installer_layout");
    }
    let log = logs.join("upgrade.log");
    let _ = fs::create_dir_all(logs);
    let _ = OpenOptions::new().create(true).append(true).open(&log);
    let args: Vec<String> = [
        platform.to_owned(),
        target.to_string_lossy().into_owned(),
        job.join("payload").to_string_lossy().into_owned(),
        marker.to_string_lossy().into_owned(),
        std::process::id().to_string(),
        state.to_string_lossy().into_owned(),
        task.to_owned(),
        backend_pid.to_string(),
        installer.to_string_lossy().into_owned(),
        job.join("meta.json").to_string_lossy().into_owned(),
        version.to_owned(),
        std::env::consts::ARCH.to_owned(),
        package.sha256.clone().unwrap_or_default(),
        package.size_bytes.map(|s| s.to_string()).unwrap_or_default(),
    ]
    .into();
    let script = relay_script(&[
        ("@@PLATFORM@@", platform.to_owned()),
        ("@@APPLICATION@@", application.to_string_lossy().into_owned()),
        ("@@APP_PATH@@", std::env::var("PATH").unwrap_or_default()),
        ("@@COMMIT@@", marker.to_string_lossy().into_owned()),
        ("@@RESULT@@", result.to_string_lossy().into_owned()),
        ("@@STATE@@", state.to_string_lossy().into_owned()),
        ("@@LOG@@", log.to_string_lossy().into_owned()),
        ("@@TASK@@", task.to_owned()),
        ("@@PRIVILEGED@@", if privileged { "yes" } else { "no" }.to_owned()),
        ("@@WORKER@@", worker_command(&args)),
        ("@@JOB@@", job.to_string_lossy().into_owned()),
    ]);
    let mut child = Command::new(&nohup)
        .args(["/bin/sh", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "installer")?;
    let stdout = child.stdout.take().ok_or("installer")?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ =
            tx.send(BufReader::new(stdout).lines().next().and_then(Result::ok));
        let _ = child.wait();
    });
    let cleanup_failure = || {
        let _ = fs::remove_dir_all(&job);
        let _ = fs::remove_file(&ready);
    };
    let started = Instant::now();
    loop {
        if cancelled.load(Ordering::Acquire) {
            cleanup_failure();
            return Err("cancelled");
        }
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(Some(line)) if line == "READY" => {
                ticket.require_ready()?;
                return Ok(ticket);
            }
            Ok(Some(line)) if line == "DENIED" => {
                cleanup_failure();
                return Err("authorization");
            }
            Ok(Some(line)) if line == "BUSY" => {
                cleanup_failure();
                return Err("installation_busy");
            }
            Ok(Some(line)) if line == "MAC_INSTANCE_BUSY" => {
                cleanup_failure();
                return Err("mac_instance_busy");
            }
            Ok(Some(line)) if line == "REPAIR" => {
                cleanup_failure();
                return Err("installation_repair");
            }
            Ok(Some(line)) if line == "CANCELLED" => {
                cleanup_failure();
                return Err("cancelled");
            }
            Ok(Some(line)) if line == "READY_TIMEOUT" => {
                cleanup_failure();
                return Err("installer_ready_timeout");
            }
            Ok(_) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                cleanup_failure();
                return Err("installer_not_ready");
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if started.elapsed() > Duration::from_secs(900) {
            cleanup_failure();
            return Err("authorization_timeout");
        }
    }
}

#[cfg(test)]
mod update_tests {
    use super::*;

    #[test]
    fn recognizes_only_existing_desktop_executable_layouts() {
        assert_eq!(
            installation_root(
                Path::new("/opt/insight/MindStudio-Insight"),
                "linux"
            )
            .unwrap(),
            Path::new("/opt/insight")
        );
        assert_eq!(installation_root(Path::new("/Applications/Insight.app/Contents/MacOS/MindStudioInsight"), "macos").unwrap(), Path::new("/Applications/Insight.app"));
        assert!(installation_root(
            Path::new("/tmp/Insight.app/Contents/Other/MindStudioInsight"),
            "macos"
        )
        .is_err());
        assert!(
            installation_root(Path::new("/tmp/arbitrary"), "linux").is_err()
        );
    }

    #[test]
    fn shell_arguments_and_worker_body_remain_single_quoted_values() {
        assert_eq!(quote("/home/user's app"), "'/home/user'\\''s app'");
        let command =
            worker_command(&["/tmp/space $() ; user's path".to_owned()]);
        assert!(command.contains("'/tmp/space $() ; user'\\''s path'"));
        assert!(command.starts_with("'/bin/sh' '-c' '"));
        assert!(!command.contains("@@"));
    }

    #[test]
    fn template_values_are_not_expanded_a_second_time() {
        let script = relay_script(&[
            ("@@APPLICATION@@", "/tmp/@@TASK@@/app".into()),
            ("@@TASK@@", "update-fixture".into()),
        ]);
        assert!(script.contains("application='/tmp/@@TASK@@/app'"));
        assert!(script.contains("task='update-fixture'"));
    }

    #[cfg(unix)]
    #[test]
    fn cancellation_waits_for_preparation_cleanup_before_returning() {
        use std::sync::atomic::AtomicBool;
        let dir = std::env::temp_dir().join(format!("msinsight-cancel-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let ticket = super::super::InstallTicket::reserve(dir.join("ticket")).unwrap();
        let mut child = std::process::Command::new("/bin/sh")
            .current_dir(&dir)
            .args(["-c", "i=0; while [ ! -f ticket.abort ] && [ $i -lt 100 ]; do sleep 0.05; i=$((i+1)); done; [ -f ticket.abort ] && printf detached > cleanup"])
            .spawn().unwrap();
        assert!(wait_for_preparation(&mut child, &ticket, &AtomicBool::new(true)).unwrap().success());
        assert_eq!(std::fs::read(dir.join("cleanup")).unwrap(), b"detached");
        drop(ticket);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn rendered_worker_and_relay_parse_as_posix_shell_without_executing() {
        let worker = worker_command(&[
            "linux".into(),
            "/tmp/user's application".into(),
            "/tmp/stage".into(),
            "/tmp/task.commit".into(),
            "123".into(),
            "/tmp/state".into(),
            "update-fixture".into(),
            "0".into(),
        ]);
        let script = relay_script(&[
            ("@@PLATFORM@@", "linux".into()),
            (
                "@@APPLICATION@@",
                "/tmp/user's application/MindStudio-Insight".into(),
            ),
            ("@@APP_PATH@@", "/home/user's node/bin:/usr/bin:/bin".into()),
            ("@@COMMIT@@", "/tmp/task.commit".into()),
            ("@@RESULT@@", "/tmp/result".into()),
            ("@@STATE@@", "/tmp/state".into()),
            ("@@LOG@@", "/tmp/log".into()),
            ("@@TASK@@", "update-fixture".into()),
            ("@@PRIVILEGED@@", "no".into()),
            ("@@WORKER@@", worker.clone()),
            ("@@JOB@@", "/tmp/update-fixture.work".into()),
        ]);
        assert!(!script.contains("@@"));
        for source in [worker, script] {
            assert!(std::process::Command::new("/bin/sh")
                .args(["-n", "-c", &source])
                .status()
                .unwrap()
                .success());
        }
    }
}
