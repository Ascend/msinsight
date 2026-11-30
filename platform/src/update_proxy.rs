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

//! Enterprise proxy resolution and diagnostics.
//! Supports environment proxies (HTTP/HTTPS/SOCKS), Windows system proxy (WinINET),
//! and macOS system proxy (scutil), while ensuring proxy credentials and internal hostnames
//! are redacted in diagnostic logs.

pub fn resolve_proxy() -> Option<ureq::Proxy> {
    if let Some(env_proxy) = ureq::Proxy::try_from_env() {
        return Some(env_proxy);
    }
    #[cfg(windows)]
    if let Some(win_proxy) = read_windows_system_proxy() {
        return Some(win_proxy);
    }
    #[cfg(target_os = "macos")]
    if let Some(mac_proxy) = read_macos_system_proxy() {
        return Some(mac_proxy);
    }
    None
}

pub fn proxy_diagnostics() -> serde_json::Value {
    if let Some(proxy) = resolve_proxy() {
        let scheme = match proxy.protocol() {
            ureq::ProxyProtocol::Http => "http",
            ureq::ProxyProtocol::Https => "https",
            ureq::ProxyProtocol::Socks4 => "socks4",
            ureq::ProxyProtocol::Socks4A => "socks4a",
            ureq::ProxyProtocol::Socks5 => "socks5",
            ureq::ProxyProtocol::Socks5h => "socks5h",
            _ => "unknown",
        };
        let source = if proxy.is_from_env() { "env" } else { "system" };
        serde_json::json!({
            "configured": true,
            "source": source,
            "scheme": scheme,
        })
    } else {
        serde_json::json!({
            "configured": false,
            "source": "none",
        })
    }
}

fn percent_decode(input: &str) -> String {
    let mut bytes = Vec::with_capacity(input.len());
    let mut iter = input.bytes();
    while let Some(b) = iter.next() {
        if b == b'%' {
            let h1 = iter.next();
            let h2 = iter.next();
            if let (Some(h1), Some(h2)) = (h1, h2) {
                let v1 = match h1 {
                    b'0'..=b'9' => Some(h1 - b'0'),
                    b'a'..=b'f' => Some(h1 - b'a' + 10),
                    b'A'..=b'F' => Some(h1 - b'A' + 10),
                    _ => None,
                };
                let v2 = match h2 {
                    b'0'..=b'9' => Some(h2 - b'0'),
                    b'a'..=b'f' => Some(h2 - b'a' + 10),
                    b'A'..=b'F' => Some(h2 - b'A' + 10),
                    _ => None,
                };
                if let (Some(v1), Some(v2)) = (v1, v2) {
                    bytes.push((v1 << 4) | v2);
                    continue;
                }
                bytes.push(b'%');
                bytes.push(h1);
                bytes.push(h2);
                continue;
            } else {
                bytes.push(b'%');
                if let Some(h1) = h1 {
                    bytes.push(h1);
                }
                break;
            }
        }
        bytes.push(b);
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

pub fn parse_proxy_spec(
    spec: &str,
    default_proto: Option<ureq::ProxyProtocol>,
    no_proxy_patterns: &[&str],
) -> Option<ureq::Proxy> {
    let spec = spec.trim();
    if spec.is_empty() {
        return None;
    }
    let lower = spec.to_ascii_lowercase();
    let (proto, rest) = if lower.starts_with("socks5://") {
        (ureq::ProxyProtocol::Socks5, &spec["socks5://".len()..])
    } else if lower.starts_with("socks://") {
        (ureq::ProxyProtocol::Socks5, &spec["socks://".len()..])
    } else if lower.starts_with("socks5h://") {
        (ureq::ProxyProtocol::Socks5h, &spec["socks5h://".len()..])
    } else if lower.starts_with("socks4://") {
        (ureq::ProxyProtocol::Socks4, &spec["socks4://".len()..])
    } else if lower.starts_with("socks4a://") {
        (ureq::ProxyProtocol::Socks4A, &spec["socks4a://".len()..])
    } else if lower.starts_with("https://") {
        (ureq::ProxyProtocol::Https, &spec["https://".len()..])
    } else if lower.starts_with("http://") {
        (ureq::ProxyProtocol::Http, &spec["http://".len()..])
    } else {
        (default_proto.unwrap_or(ureq::ProxyProtocol::Http), spec)
    };

    let rest = rest.trim();
    let rest_lower = rest.to_ascii_lowercase();
    let dummy_url = if rest_lower.starts_with("http://") || rest_lower.starts_with("https://") {
        rest.to_string()
    } else {
        let (user_part, host_part) = match rest.rsplit_once('@') {
            Some((u, h)) => (Some(u), h),
            None => (None, rest),
        };
        let bracketed_host = if let Ok(ip6) = host_part.parse::<std::net::Ipv6Addr>() {
            format!("[{ip6}]")
        } else {
            host_part.to_string()
        };
        match user_part {
            Some(u) => format!("http://{u}@{bracketed_host}"),
            None => format!("http://{bracketed_host}"),
        }
    };

    let parsed = url::Url::parse(&dummy_url).ok()?;
    let host_enum = parsed.host()?;
    let host_str = match host_enum {
        url::Host::Domain(d) => d.to_string(),
        url::Host::Ipv4(ip) => ip.to_string(),
        url::Host::Ipv6(ip) => format!("[{ip}]"),
    };

    let mut builder = ureq::Proxy::builder(proto).host(&host_str);
    if let Some(port) = parsed.port() {
        builder = builder.port(port);
    }
    let username = parsed.username();
    if !username.is_empty() {
        let decoded_user = percent_decode(username);
        builder = builder.username(&decoded_user);
    }
    if let Some(password) = parsed.password() {
        let decoded_pass = percent_decode(password);
        builder = builder.password(&decoded_pass);
    }
    for pat in no_proxy_patterns {
        builder = builder.no_proxy(pat);
    }
    builder.build().ok()
}

pub fn parse_windows_proxy(
    proxy_server: &str,
    proxy_override: Option<&str>,
) -> Option<ureq::Proxy> {
    let mut no_proxy_patterns = Vec::new();
    if let Some(overrides) = proxy_override {
        for item in overrides.split(&[';', ' '][..]) {
            let trimmed = item.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed.eq_ignore_ascii_case("<local>") {
                no_proxy_patterns.push("localhost");
                no_proxy_patterns.push("127.0.0.1");
                no_proxy_patterns.push("::1");
            } else {
                no_proxy_patterns.push(trimmed);
            }
        }
    }

    if proxy_server.contains('=') {
        let mut https_spec = None;
        let mut http_spec = None;
        let mut socks_spec = None;
        for entry in proxy_server.split(&[';', ' '][..]) {
            let entry = entry.trim();
            let entry_lower = entry.to_ascii_lowercase();
            if entry_lower.starts_with("https=") {
                https_spec = Some(&entry["https=".len()..]);
            } else if entry_lower.starts_with("http=") {
                http_spec = Some(&entry["http=".len()..]);
            } else if entry_lower.starts_with("socks=") {
                socks_spec = Some(&entry["socks=".len()..]);
            }
        }
        if let Some(spec) = https_spec {
            parse_proxy_spec(spec, Some(ureq::ProxyProtocol::Http), &no_proxy_patterns)
        } else if let Some(spec) = http_spec {
            parse_proxy_spec(spec, Some(ureq::ProxyProtocol::Http), &no_proxy_patterns)
        } else if let Some(spec) = socks_spec {
            parse_proxy_spec(spec, Some(ureq::ProxyProtocol::Socks5), &no_proxy_patterns)
        } else {
            None
        }
    } else {
        parse_proxy_spec(
            proxy_server.trim(),
            Some(ureq::ProxyProtocol::Http),
            &no_proxy_patterns,
        )
    }
}

#[cfg(any(target_os = "macos", test))]
pub fn parse_macos_scutil_proxy(output: &str) -> Option<ureq::Proxy> {
    let mut https_enabled = false;
    let mut https_proxy = None;
    let mut https_port = None;

    let mut socks_enabled = false;
    let mut socks_proxy = None;
    let mut socks_port = None;

    let mut http_enabled = false;
    let mut http_proxy = None;
    let mut http_port = None;

    let mut in_exceptions = false;
    let mut exceptions = Vec::new();

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("ExceptionsList : <array>") {
            in_exceptions = true;
            continue;
        }
        if in_exceptions {
            if trimmed == "}" {
                in_exceptions = false;
                continue;
            }
            if let Some((_idx, pat)) = trimmed.split_once(':') {
                let pat = pat.trim();
                if !pat.is_empty() {
                    exceptions.push(pat.to_string());
                }
            }
            continue;
        }

        if let Some((k, v)) = trimmed.split_once(':') {
            let key = k.trim();
            let val = v.trim();
            match key {
                "HTTPSEnable" => https_enabled = val == "1",
                "HTTPSProxy" => https_proxy = Some(val.to_string()),
                "HTTPSPort" => https_port = val.parse::<u16>().ok(),
                "SOCKSEnable" => socks_enabled = val == "1",
                "SOCKSProxy" => socks_proxy = Some(val.to_string()),
                "SOCKSPort" => socks_port = val.parse::<u16>().ok(),
                "HTTPEnable" => http_enabled = val == "1",
                "HTTPProxy" => http_proxy = Some(val.to_string()),
                "HTTPPort" => http_port = val.parse::<u16>().ok(),
                _ => {}
            }
        }
    }

    let exceptions_ref: Vec<&str> = exceptions.iter().map(|s| s.as_str()).collect();

    let format_host_port = |scheme: &str, host: &str, port: u16| -> String {
        if host.contains(':') && !host.starts_with('[') {
            format!("{scheme}://[{host}]:{port}")
        } else {
            format!("{scheme}://{host}:{port}")
        }
    };

    if https_enabled {
        if let (Some(host), port) = (https_proxy, https_port) {
            let p = port.unwrap_or(80);
            return parse_proxy_spec(
                &format_host_port("http", &host, p),
                Some(ureq::ProxyProtocol::Http),
                &exceptions_ref,
            );
        }
    }
    if socks_enabled {
        if let (Some(host), port) = (socks_proxy, socks_port) {
            let p = port.unwrap_or(1080);
            return parse_proxy_spec(
                &format_host_port("socks5", &host, p),
                Some(ureq::ProxyProtocol::Socks5),
                &exceptions_ref,
            );
        }
    }
    if http_enabled {
        if let (Some(host), port) = (http_proxy, http_port) {
            let p = port.unwrap_or(80);
            return parse_proxy_spec(
                &format_host_port("http", &host, p),
                Some(ureq::ProxyProtocol::Http),
                &exceptions_ref,
            );
        }
    }
    None
}

#[cfg(windows)]
fn read_windows_system_proxy() -> Option<ureq::Proxy> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_READ, RegCloseKey, RegOpenKeyExW, RegQueryValueExW, REG_DWORD, REG_SZ,
    };

    let subkey: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\0"
        .encode_utf16()
        .collect();
    let mut hkey: HKEY = std::ptr::null_mut();
    unsafe {
        if RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut hkey) != 0 {
            return None;
        }
    }

    struct KeyGuard(HKEY);
    impl Drop for KeyGuard {
        fn drop(&mut self) {
            unsafe {
                RegCloseKey(self.0);
            }
        }
    }
    let _guard = KeyGuard(hkey);

    let enable_name: Vec<u16> = "ProxyEnable\0".encode_utf16().collect();
    let mut val_type: u32 = 0;
    let mut enable_val: u32 = 0;
    let mut val_size: u32 = std::mem::size_of::<u32>() as u32;
    unsafe {
        let status = RegQueryValueExW(
            hkey,
            enable_name.as_ptr(),
            std::ptr::null_mut(),
            &mut val_type,
            &mut enable_val as *mut u32 as *mut u8,
            &mut val_size,
        );
        if status != 0 || val_type != REG_DWORD || enable_val != 1 {
            return None;
        }
    }

    let server_name: Vec<u16> = "ProxyServer\0".encode_utf16().collect();
    let mut server_size: u32 = 0;
    unsafe {
        let status = RegQueryValueExW(
            hkey,
            server_name.as_ptr(),
            std::ptr::null_mut(),
            &mut val_type,
            std::ptr::null_mut(),
            &mut server_size,
        );
        if status != 0 || val_type != REG_SZ || server_size == 0 {
            return None;
        }
    }
    let mut server_buf: Vec<u16> = vec![0u16; (server_size as usize + 1) / 2];
    unsafe {
        let status = RegQueryValueExW(
            hkey,
            server_name.as_ptr(),
            std::ptr::null_mut(),
            &mut val_type,
            server_buf.as_mut_ptr() as *mut u8,
            &mut server_size,
        );
        if status != 0 || val_type != REG_SZ {
            return None;
        }
    }
    while let Some(&0) = server_buf.last() {
        server_buf.pop();
    }
    let proxy_server = OsString::from_wide(&server_buf)
        .to_string_lossy()
        .trim()
        .to_string();
    if proxy_server.is_empty() {
        return None;
    }

    let override_name: Vec<u16> = "ProxyOverride\0".encode_utf16().collect();
    let mut override_size: u32 = 0;
    let proxy_override = unsafe {
        let status = RegQueryValueExW(
            hkey,
            override_name.as_ptr(),
            std::ptr::null_mut(),
            &mut val_type,
            std::ptr::null_mut(),
            &mut override_size,
        );
        if status == 0 && val_type == REG_SZ && override_size > 0 {
            let mut override_buf: Vec<u16> = vec![0u16; (override_size as usize + 1) / 2];
            let status2 = RegQueryValueExW(
                hkey,
                override_name.as_ptr(),
                std::ptr::null_mut(),
                &mut val_type,
                override_buf.as_mut_ptr() as *mut u8,
                &mut override_size,
            );
            if status2 == 0 && val_type == REG_SZ {
                while let Some(&0) = override_buf.last() {
                    override_buf.pop();
                }
                let s = OsString::from_wide(&override_buf)
                    .to_string_lossy()
                    .trim()
                    .to_string();
                if s.is_empty() {
                    None
                } else {
                    Some(s)
                }
            } else {
                None
            }
        } else {
            None
        }
    };

    parse_windows_proxy(&proxy_server, proxy_override.as_deref())
}

#[cfg(target_os = "macos")]
fn read_macos_system_proxy() -> Option<ureq::Proxy> {
    let output = std::process::Command::new("scutil")
        .arg("--proxy")
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    parse_macos_scutil_proxy(&text)
}
