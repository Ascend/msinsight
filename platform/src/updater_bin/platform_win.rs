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

use super::{installation_key, is_filesystem_root, normalize_path_key, InstallScope};
use std::ffi::OsStr;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS,
    ERROR_SUCCESS, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SetNamedSecurityInfoW, SDDL_REVISION_1,
    SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::{
    GetSecurityDescriptorDacl, GetSecurityDescriptorOwner, GetTokenInformation, TokenElevation,
    ACL, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION,
    PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, TOKEN_ELEVATION, TOKEN_QUERY,
};
use windows_sys::Win32::Storage::FileSystem::{
    GetDiskFreeSpaceExW, MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_SET_VALUE, KEY_WOW64_32KEY, KEY_WRITE, REG_DWORD,
    REG_EXPAND_SZ, REG_SZ,
};
use windows_sys::Win32::System::Threading::{
    CreateMutexW, GetCurrentProcess, GetExitCodeProcess, OpenProcess, OpenProcessToken,
    QueryFullProcessImageNameW, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SYNCHRONIZE,
};
use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    MessageBoxW, MB_ICONWARNING, MB_OK, SW_SHOWNORMAL,
};

const INSTALL_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Install\\MindStudio Insight";
const UNINSTALL_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\MindStudio Insight";
const VERSION_SUBKEY: &str = "Software\\huawei\\MindStudio Insight";

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(Some(0)).collect()
}

fn read_reg_string(hive: HKEY, subkey: &str, value_name: &str) -> Option<String> {
    let subkey_w = to_wide(subkey);
    let value_w = to_wide(value_name);
    let mut hkey: HKEY = std::ptr::null_mut();
    // Use KEY_WOW64_32KEY to match 32-bit NSIS installer registry view on x64 Windows.
    let status = unsafe {
        RegOpenKeyExW(
            hive,
            subkey_w.as_ptr(),
            0,
            KEY_READ | KEY_WOW64_32KEY,
            &mut hkey,
        )
    };
    if status != 0 || hkey.is_null() {
        return None;
    }
    let mut reg_type: u32 = 0;
    let mut byte_len: u32 = 0;
    let query_len = unsafe {
        RegQueryValueExW(
            hkey,
            value_w.as_ptr(),
            std::ptr::null_mut(),
            &mut reg_type,
            std::ptr::null_mut(),
            &mut byte_len,
        )
    };
    if query_len != 0 || (reg_type != REG_SZ && reg_type != REG_EXPAND_SZ) || byte_len == 0 {
        unsafe { RegCloseKey(hkey) };
        return None;
    }
    let mut buf = vec![0u16; (byte_len as usize + 1) / 2];
    let query_val = unsafe {
        RegQueryValueExW(
            hkey,
            value_w.as_ptr(),
            std::ptr::null_mut(),
            &mut reg_type,
            buf.as_mut_ptr() as *mut u8,
            &mut byte_len,
        )
    };
    unsafe { RegCloseKey(hkey) };
    if query_val != 0 {
        return None;
    }
    while buf.last() == Some(&0) {
        buf.pop();
    }
    Some(String::from_utf16_lossy(&buf))
}

fn write_reg_string(hive: HKEY, subkey: &str, value_name: &str, value: &str) -> bool {
    let subkey_w = to_wide(subkey);
    let value_w = to_wide(value_name);
    let data_w = to_wide(value);
    let mut hkey: HKEY = std::ptr::null_mut();
    let status = unsafe {
        RegCreateKeyExW(
            hive,
            subkey_w.as_ptr(),
            0,
            std::ptr::null_mut(),
            0,
            KEY_WRITE | KEY_WOW64_32KEY,
            std::ptr::null(),
            &mut hkey,
            std::ptr::null_mut(),
        )
    };
    if status != 0 || hkey.is_null() {
        return false;
    }
    let bytes = (data_w.len() * 2) as u32;
    let set_status = unsafe {
        RegSetValueExW(
            hkey,
            value_w.as_ptr(),
            0,
            REG_SZ,
            data_w.as_ptr() as *const u8,
            bytes,
        )
    };
    unsafe { RegCloseKey(hkey) };
    set_status == 0
}

/// Detects installation scope by checking HKCU first (per-user enterprise zero-UAC)
/// and falling back to HKLM (machine-wide legacy/admin install).
pub fn detect_install_scope(exe_dir: &Path) -> Option<InstallScope> {
    if is_filesystem_root(exe_dir) {
        return None;
    }
    let expected = normalize_path_key(exe_dir);
    if let Some(hkcu_path) = read_reg_string(HKEY_CURRENT_USER, INSTALL_SUBKEY, "InstallPath") {
        if normalize_path_key(Path::new(&hkcu_path)) == expected {
            return Some(InstallScope::User);
        }
    }
    if let Some(hklm_path) = read_reg_string(HKEY_LOCAL_MACHINE, INSTALL_SUBKEY, "InstallPath") {
        if normalize_path_key(Path::new(&hklm_path)) == expected {
            return Some(InstallScope::Machine);
        }
    }
    None
}

/// Validates that `exe_dir` matches the registered `InstallPath` for the exact requested
/// scope (`HKCU` for `User`, `HKLM` for `Machine`) so an unprivileged `HKCU` entry can never
/// downgrade a `Machine` worker into `User` mode.
pub fn is_registered_install_location(exe_dir: &Path, scope: InstallScope) -> bool {
    if is_filesystem_root(exe_dir) {
        return false;
    }
    let hive = match scope {
        InstallScope::User => HKEY_CURRENT_USER,
        InstallScope::Machine => HKEY_LOCAL_MACHINE,
    };
    let expected = normalize_path_key(exe_dir);
    read_reg_string(hive, INSTALL_SUBKEY, "InstallPath")
        .is_some_and(|registered| normalize_path_key(Path::new(&registered)) == expected)
}

#[allow(dead_code)]
pub fn read_installed_version(scope: InstallScope) -> Option<String> {
    let hive = match scope {
        InstallScope::User => HKEY_CURRENT_USER,
        InstallScope::Machine => HKEY_LOCAL_MACHINE,
    };
    read_reg_string(hive, VERSION_SUBKEY, "Version")
}

fn write_reg_dword(hive: HKEY, subkey: &str, value_name: &str, value: u32) -> bool {
    let subkey_w = to_wide(subkey);
    let value_w = to_wide(value_name);
    let mut hkey: HKEY = std::ptr::null_mut();
    let status = unsafe {
        RegCreateKeyExW(
            hive,
            subkey_w.as_ptr(),
            0,
            std::ptr::null_mut(),
            0,
            KEY_WRITE | KEY_WOW64_32KEY,
            std::ptr::null(),
            &mut hkey,
            std::ptr::null_mut(),
        )
    };
    if status != 0 || hkey.is_null() {
        return false;
    }
    let bytes = value.to_le_bytes();
    let set_status = unsafe {
        RegSetValueExW(
            hkey,
            value_w.as_ptr(),
            0,
            REG_DWORD,
            bytes.as_ptr(),
            bytes.len() as u32,
        )
    };
    unsafe { RegCloseKey(hkey) };
    set_status == 0
}

fn install_hive(scope: InstallScope) -> HKEY {
    match scope { InstallScope::User => HKEY_CURRENT_USER, InstallScope::Machine => HKEY_LOCAL_MACHINE }
}

pub fn registered_uninstaller_matches(scope: InstallScope, target: &Path) -> bool {
    read_reg_string(install_hive(scope), UNINSTALL_SUBKEY, "UninstallString").is_some_and(|registered| {
        normalize_path_key(Path::new(registered.trim_matches('"'))) == normalize_path_key(&target.join("Uninstall.exe"))
    })
}

pub fn can_update_version(scope: InstallScope) -> bool {
    let mut key = std::ptr::null_mut();
    let code = unsafe { RegOpenKeyExW(install_hive(scope), to_wide(VERSION_SUBKEY).as_ptr(), 0,
        KEY_SET_VALUE | KEY_WOW64_32KEY, &mut key) };
    if code != ERROR_SUCCESS { return false; }
    unsafe { RegCloseKey(key) };
    true
}

pub fn set_version_checked(scope: InstallScope, version: &str) -> bool {
    let hive = install_hive(scope);
    let mut key = std::ptr::null_mut();
    let name = to_wide("Version");
    let data = to_wide(version);
    if unsafe { RegOpenKeyExW(hive, to_wide(VERSION_SUBKEY).as_ptr(), 0, KEY_SET_VALUE | KEY_WOW64_32KEY, &mut key) } != ERROR_SUCCESS {
        return false;
    }
    let code = unsafe { RegSetValueExW(key, name.as_ptr(), 0, REG_SZ, data.as_ptr().cast(), (data.len() * 2) as u32) };
    unsafe { RegCloseKey(key) };
    code == ERROR_SUCCESS && read_installed_version(scope).as_deref() == Some(version)
}

pub fn refresh_display_fields(scope: InstallScope, target_dir: &Path, version: &str) -> bool {
    let hive = install_hive(scope);
    let display_icon = target_dir
        .join("MindStudio-Insight.exe")
        .to_string_lossy()
        .into_owned();
    let v2 = write_reg_string(hive, UNINSTALL_SUBKEY, "DisplayName", "MindStudio Insight");
    let v4 = write_reg_string(hive, UNINSTALL_SUBKEY, "DisplayVersion", version);
    let v5 = write_reg_string(hive, UNINSTALL_SUBKEY, "DisplayIcon", &display_icon);
    let v6 = write_reg_string(hive, UNINSTALL_SUBKEY, "Publisher", "Huawei Technologies CO.,Ltd.");
    let v7 = write_reg_dword(hive, UNINSTALL_SUBKEY, "NoModify", 1);
    let v8 = write_reg_dword(hive, UNINSTALL_SUBKEY, "NoRepair", 1);
    v2 && v4 && v5 && v6 && v7 && v8
}

/// Probes whether the current user can create/delete a temporary file inside `dir`.
pub fn is_dir_writable(dir: &Path) -> bool {
    use std::io::ErrorKind;
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_DELETE_ON_CLOSE;

    let name = format!(".msinsight-write-probe-{}", std::process::id());
    for attempt in 0..8 {
        let probe = if attempt == 0 { dir.join(&name) } else { dir.join(format!("{name}-{attempt}")) };
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
            .open(&probe)
        {
            Ok(mut file) => return file.write_all(b"ok").is_ok(),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            // Windows can report access denied instead of already exists for a directory collision.
            Err(error) if error.kind() == ErrorKind::PermissionDenied && fs::symlink_metadata(&probe).is_ok() => continue,
            Err(_) => return false,
        }
    }
    false
}

pub struct InstallMutex {
    handle: HANDLE,
}

impl Drop for InstallMutex {
    fn drop(&mut self) {
        if !self.handle.is_null() && self.handle != INVALID_HANDLE_VALUE {
            unsafe { CloseHandle(self.handle) };
        }
    }
}

pub fn acquire_install_mutex(target_dir: &Path, scope: InstallScope) -> Result<InstallMutex, &'static str> {
    let key = installation_key(target_dir);
    let prefix = match scope {
        InstallScope::User => "Local",
        InstallScope::Machine => "Global",
    };
    let name = to_wide(&format!("{prefix}\\msinsight-install-{key}"));
    let handle = unsafe { CreateMutexW(std::ptr::null(), 1, name.as_ptr()) };
    if handle.is_null() {
        return Err("installation_busy");
    }
    let last_err = unsafe { GetLastError() };
    if last_err == ERROR_ALREADY_EXISTS {
        unsafe { CloseHandle(handle) };
        return Err("installation_busy");
    }
    Ok(InstallMutex { handle })
}

pub fn available_disk_bytes(path: &Path) -> Option<u64> {
    let wide = to_wide(&path.to_string_lossy());
    let mut free_available: u64 = 0;
    let mut total_bytes: u64 = 0;
    let mut total_free: u64 = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_available,
            &mut total_bytes,
            &mut total_free,
        )
    };
    if ok != 0 {
        Some(free_available)
    } else {
        None
    }
}

pub enum LaunchedInstaller {
    Direct(Child),
    Elevated(HANDLE),
}

impl LaunchedInstaller {
    pub fn try_exit_code(&mut self) -> Option<i32> {
        match self {
            Self::Direct(child) => child
                .try_wait()
                .ok()
                .flatten()
                .map(|s| s.code().unwrap_or(1)),
            Self::Elevated(handle) => {
                let wait = unsafe { WaitForSingleObject(*handle, 0) };
                if wait == WAIT_OBJECT_0 {
                    let mut code: u32 = 1;
                    unsafe { GetExitCodeProcess(*handle, &mut code) };
                    Some(code as i32)
                } else {
                    None
                }
            }
        }
    }

    pub fn wait_exit_code(&mut self) -> i32 {
        match self {
            Self::Direct(child) => child
                .wait()
                .ok()
                .and_then(|s| s.code())
                .unwrap_or(1),
            Self::Elevated(handle) => {
                unsafe { WaitForSingleObject(*handle, 0xFFFF_FFFF) };
                let mut code: u32 = 1;
                unsafe { GetExitCodeProcess(*handle, &mut code) };
                code as i32
            }
        }
    }

    pub fn wait_timeout(&mut self, timeout: Duration) -> Option<i32> {
        let start = Instant::now();
        loop {
            if let Some(code) = self.try_exit_code() {
                return Some(code);
            }
            if start.elapsed() >= timeout {
                return None;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
}

impl Drop for LaunchedInstaller {
    fn drop(&mut self) {
        if let Self::Elevated(handle) = self {
            if !handle.is_null() && *handle != INVALID_HANDLE_VALUE {
                unsafe { CloseHandle(*handle) };
            }
        }
    }
}

pub fn atomic_replace_file(src: &Path, dst: &Path) -> std::io::Result<()> {
    let src_w = to_wide(&src.to_string_lossy());
    let dst_w = to_wide(&dst.to_string_lossy());
    let delays_ms = [25u64, 50, 100, 200, 400];
    for (idx, delay) in delays_ms.iter().enumerate() {
        let ok = unsafe {
            MoveFileExW(
                src_w.as_ptr(),
                dst_w.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok != 0 {
            return Ok(());
        }
        if idx + 1 < delays_ms.len() {
            thread::sleep(Duration::from_millis(*delay));
        }
    }
    Err(std::io::Error::last_os_error())
}

pub fn launch_installer(
    installer: &Path,
    args: &[String],
    elevate: bool,
) -> Result<LaunchedInstaller, &'static str> {
    if !elevate {
        // Use raw_arg so NSIS /KEY="value with spaces" options are never escaped as \" by CRT quoting.
        // Do not pass CREATE_NO_WINDOW so the native NSIS MUI_PAGE_INSTFILES progress window is visible.
        let mut cmd = Command::new(installer);
        for arg in args {
            cmd.raw_arg(arg);
        }
        let child = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "installer")?;
        return Ok(LaunchedInstaller::Direct(child));
    }

    let verb = to_wide("runas");
    let file = to_wide(&installer.to_string_lossy());
    let params = to_wide(&args.join(" "));
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.lpParameters = params.as_ptr();
    info.nShow = SW_SHOWNORMAL;

    let ok = unsafe { ShellExecuteExW(&mut info) };
    if ok == 0 || info.hProcess.is_null() {
        return Err("authorization");
    }
    Ok(LaunchedInstaller::Elevated(info.hProcess))
}

pub fn wait_pid_exit(pid: u32, timeout: Duration) -> bool {
    if pid == 0 {
        return true;
    }
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    if handle.is_null() {
        let err = unsafe { GetLastError() };
        // ERROR_ACCESS_DENIED means the process is still alive (possibly higher integrity); do not treat as exited.
        return err != ERROR_ACCESS_DENIED;
    }
    let res = unsafe { WaitForSingleObject(handle, timeout.as_millis() as u32) };
    unsafe { CloseHandle(handle) };
    res == WAIT_OBJECT_0
}

pub fn wait_no_process_in_target(target_dir: &Path, timeout: Duration) -> bool {
    let prefix = format!("{}\\", normalize_path_key(target_dir));
    // Relay binaries staged by older builds under <target_dir>\.mindstudio_insight\update\
    // never touch managed install files and must not cause self-deadlock (EXIT_BUSY).
    let update_cache_prefix = format!("{prefix}.mindstudio_insight\\update\\");
    let self_pid = std::process::id();
    let deadline = Instant::now() + timeout;
    loop {
        let mut busy = false;
        let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snap != INVALID_HANDLE_VALUE && !snap.is_null() {
            let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut ok = unsafe { Process32FirstW(snap, &mut entry) };
            while ok != 0 {
                let pid = entry.th32ProcessID;
                if pid != 0 && pid != self_pid {
                    let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
                    if !h.is_null() {
                        let mut buf = [0u16; 1024];
                        let mut len = buf.len() as u32;
                        if unsafe { QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut len) } != 0 {
                            let img = String::from_utf16_lossy(&buf[..len as usize]);
                            let norm = normalize_path_key(Path::new(&img));
                            if norm.starts_with(&prefix) && !norm.starts_with(&update_cache_prefix) {
                                busy = true;
                            }
                        }
                        unsafe { CloseHandle(h) };
                    }
                }
                if busy {
                    break;
                }
                ok = unsafe { Process32NextW(snap, &mut entry) };
            }
            unsafe { CloseHandle(snap) };
        }
        if !busy {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(150));
    }
}

pub fn relaunch_application(application: &Path) -> Result<Child, String> {
    let parent = application.parent().unwrap_or_else(|| Path::new("."));
    Command::new(application)
        .current_dir(parent)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())
}

/// Protected Owner + DACL for machine-scope update control/backup directory:
/// - Sets Owner to Built-in Administrators (`O:S-1-5-32-544`) so a non-admin user who
///   pre-created `.msinsight-update\` on an `Authenticated Users:Modify` volume cannot
///   reclaim write access via implicit `WRITE_DAC`.
/// - Disables inheritance (`D:P`) so non-system volumes (e.g. `D:\`) cannot leak write
///   permissions into `.msinsight-update\`.
/// - Grants Full Control (`FA`) to Local System (`SY`) and Built-in Administrators (`S-1-5-32-544`).
/// - Grants Read & Execute (`FRFX`) to Authenticated Users (`AU`) so non-elevated `relay`
///   can still poll `state.json` without any write/delete capability.
const MACHINE_CONTROL_DIR_SDDL: &str =
    "O:S-1-5-32-544D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;S-1-5-32-544)(A;OICI;FRFX;;;AU)";

/// Returns `true` when the current process holds an elevated administrator token.
pub fn is_process_elevated() -> bool {
    let mut token: HANDLE = std::ptr::null_mut();
    let ok = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
    if ok == 0 || token.is_null() {
        return false;
    }
    let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
    let mut ret_len: u32 = 0;
    let queried = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            (&mut elevation as *mut TOKEN_ELEVATION).cast(),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        )
    };
    unsafe { CloseHandle(token) };
    queried != 0 && elevation.TokenIsElevated != 0
}

/// Creates (if missing) and applies an isolated Owner + protected DACL to a machine-scope
/// update control/staging directory (`<target>\.msinsight-update`).
/// Only modifies ACL/Owner when running elevated so an unprivileged caller never locks itself
/// out of writing `state.json`. Never call for `InstallScope::User`.
pub fn protect_machine_control_dir(dir: &Path) -> Result<(), &'static str> {
    if dir.exists() {
        super::assert_no_symlink_or_reparse(dir)?;
        if !dir.is_dir() {
            return Err("installer_layout");
        }
    } else {
        fs::create_dir_all(dir).map_err(|_| "write")?;
        super::assert_no_symlink_or_reparse(dir)?;
    }
    if !is_process_elevated() {
        return Ok(());
    }
    apply_protected_owner_and_dacl(dir, MACHINE_CONTROL_DIR_SDDL)
}

/// Create a fresh NSIS staging root; never adopt a previously populated directory.
pub(super) fn create_installer_stage(scope: InstallScope, payload: &Path) -> Result<(), &'static str> {
    let executable = std::env::current_exe().map_err(|_| "install_location")?;
    let parent = executable.parent().ok_or("install_location")?;
    let stage = parent.join("online-stage");
    if payload != stage.join("payload") || super::assert_protected_tree(parent, &stage).is_err() {
        return Err("install_location");
    }
    if scope == InstallScope::User {
        return fs::create_dir(&stage).map_err(|_| "install_location");
    }
    if !is_process_elevated() { return Err("authorization"); }
    // Supply the descriptor at creation, before NSIS extracts any payload or uninstaller bytes.
    let sddl = to_wide("O:S-1-5-32-544D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;S-1-5-32-544)");
    let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    unsafe {
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, std::ptr::null_mut()) == 0 {
            return Err("install_location");
        }
        let attrs = windows_sys::Win32::Security::SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<windows_sys::Win32::Security::SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd, bInheritHandle: 0,
        };
        let ok = windows_sys::Win32::Storage::FileSystem::CreateDirectoryW(to_wide(&stage.to_string_lossy()).as_ptr(), &attrs);
        LocalFree(sd.cast());
        if ok == 0 { return Err("install_location"); }
    }
    Ok(())
}

fn apply_protected_owner_and_dacl(path: &Path, sddl: &str) -> Result<(), &'static str> {
    let sddl_w = to_wide(sddl);
    let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    let converted = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl_w.as_ptr(),
            SDDL_REVISION_1,
            &mut sd,
            std::ptr::null_mut(),
        )
    };
    if converted == 0 || sd.is_null() {
        return Err("write");
    }

    let mut owner_sid: PSID = std::ptr::null_mut();
    let mut owner_defaulted: i32 = 0;
    let got_owner = unsafe { GetSecurityDescriptorOwner(sd, &mut owner_sid, &mut owner_defaulted) };

    let mut dacl_present: i32 = 0;
    let mut dacl: *mut ACL = std::ptr::null_mut();
    let mut dacl_defaulted: i32 = 0;
    let got_dacl = unsafe {
        GetSecurityDescriptorDacl(sd, &mut dacl_present, &mut dacl, &mut dacl_defaulted)
    };
    if got_owner == 0 || owner_sid.is_null() || got_dacl == 0 || dacl_present == 0 || dacl.is_null() {
        unsafe { LocalFree(sd) };
        return Err("write");
    }

    let mut path_w = to_wide(&path.to_string_lossy());
    let status = unsafe {
        SetNamedSecurityInfoW(
            path_w.as_mut_ptr(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            owner_sid,
            std::ptr::null_mut(),
            dacl,
            std::ptr::null_mut(),
        )
    };
    unsafe { LocalFree(sd) };
    if status != ERROR_SUCCESS {
        return Err("write");
    }
    Ok(())
}

pub fn show_warning_dialog(message: &str) {
    let title = to_wide("MindStudio Insight update");
    let body = to_wide(message);
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            body.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONWARNING,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn detect_install_scope_rejects_filesystem_root() {
        assert!(detect_install_scope(Path::new("C:\\")).is_none());
        assert!(detect_install_scope(Path::new("D:\\")).is_none());
    }

    #[test]
    fn user_scope_local_mutex_serializes_without_admin_privileges() {
        let mut nonce = [0u8; 8];
        getrandom::fill(&mut nonce).unwrap();
        let suffix: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
        let fake_dir = PathBuf::from(format!("C:\\Users\\test\\AppData\\Local\\Programs\\MindStudio-{suffix}"));
        let guard = acquire_install_mutex(&fake_dir, InstallScope::User).unwrap();
        assert!(matches!(
            acquire_install_mutex(&fake_dir, InstallScope::User),
            Err("installation_busy")
        ));
        drop(guard);
        assert!(acquire_install_mutex(&fake_dir, InstallScope::User).is_ok());
    }

    #[test]
    fn is_dir_writable_succeeds_in_temp_dir() {
        let dir = std::env::temp_dir();
        assert!(is_dir_writable(&dir));
    }

    #[test]
    fn write_probe_preserves_colliding_files_and_directories() {
        let mut nonce = [0; 8];
        getrandom::fill(&mut nonce).unwrap();
        let dir = std::env::temp_dir().join(format!("msinsight-probe-test-{:x}", u64::from_ne_bytes(nonce)));
        fs::create_dir(&dir).unwrap();
        let existing = dir.join(format!(".msinsight-write-probe-{}", std::process::id()));
        fs::write(&existing, b"existing contents").unwrap();
        let existing_dir = existing.with_file_name(format!(".msinsight-write-probe-{}-1", std::process::id()));
        fs::create_dir(&existing_dir).unwrap();
        let sentinel = existing_dir.join("sentinel");
        fs::write(&sentinel, b"keep").unwrap();

        let writable = is_dir_writable(&dir);
        assert_eq!(fs::read(&existing).unwrap(), b"existing contents");
        assert_eq!(fs::read(&sentinel).unwrap(), b"keep");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        fs::remove_file(sentinel).unwrap();
        fs::remove_dir(existing_dir).unwrap();
        fs::remove_file(existing).unwrap();
        fs::remove_dir(dir).unwrap();
        assert!(writable);
    }

    #[test]
    fn machine_control_dir_sddl_parses_with_valid_owner_and_dacl() {
        let sddl_w = to_wide(MACHINE_CONTROL_DIR_SDDL);
        let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl_w.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                std::ptr::null_mut(),
            )
        };
        assert_ne!(ok, 0, "SDDL must parse cleanly");
        assert!(!sd.is_null());

        let mut owner_sid: PSID = std::ptr::null_mut();
        let mut owner_defaulted: i32 = 0;
        let got_owner = unsafe { GetSecurityDescriptorOwner(sd, &mut owner_sid, &mut owner_defaulted) };

        let mut dacl_present: i32 = 0;
        let mut dacl: *mut ACL = std::ptr::null_mut();
        let mut dacl_defaulted: i32 = 0;
        let got_dacl = unsafe {
            GetSecurityDescriptorDacl(sd, &mut dacl_present, &mut dacl, &mut dacl_defaulted)
        };
        unsafe { LocalFree(sd) };
        assert_ne!(got_owner, 0);
        assert!(!owner_sid.is_null());
        assert_ne!(got_dacl, 0);
        assert_ne!(dacl_present, 0);
        assert!(!dacl.is_null());
    }

    #[test]
    fn protect_machine_control_dir_does_not_lock_out_unprivileged_caller() {
        let mut nonce = [0u8; 8];
        getrandom::fill(&mut nonce).unwrap();
        let suffix: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
        let dir = std::env::temp_dir().join(format!("msinsight-dacl-dir-{suffix}"));
        assert_eq!(protect_machine_control_dir(&dir), Ok(()));
        let probe = dir.join("state.json");
        assert!(fs::write(&probe, b"{}").is_ok(), "caller must remain able to write state.json");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn is_registered_install_location_rejects_filesystem_root() {
        assert!(!is_registered_install_location(Path::new("C:\\"), InstallScope::User));
        assert!(!is_registered_install_location(Path::new("C:\\"), InstallScope::Machine));
    }

    #[test]
    fn protect_machine_control_dir_rejects_regular_file_path() {
        let mut nonce = [0u8; 8];
        getrandom::fill(&mut nonce).unwrap();
        let suffix: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
        let file = std::env::temp_dir().join(format!("msinsight-dacl-file-{suffix}.tmp"));
        fs::write(&file, b"not-a-dir").unwrap();
        let res = protect_machine_control_dir(&file);
        let _ = fs::remove_file(&file);
        assert_eq!(res, Err("installer_layout"));
    }
}
