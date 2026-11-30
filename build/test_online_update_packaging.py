# -------------------------------------------------------------------------
# This file is part of the MindStudio project.
# Copyright (c) 2026 Huawei Technologies Co.,Ltd.
#
# MindStudio is licensed under Mulan PSL v2.
# You can use this software according to the terms and conditions of the Mulan PSL v2.
# You may obtain a copy of Mulan PSL v2 at:
#
#          http://license.coscl.org.cn/MulanPSL2
#
# THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
# EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
# MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
# See the Mulan PSL v2 for more details.
# -------------------------------------------------------------------------
"""Desktop updater release-build integration; no real package is produced."""
# pylint: disable=redefined-outer-name

import importlib.util
import io
import json
import shutil
import sys
from pathlib import Path

import pytest


BUILD_DIR = Path(__file__).parent
REPOSITORY = BUILD_DIR.parent


def load_build_module():
    if str(BUILD_DIR) not in sys.path:
        sys.path.insert(0, str(BUILD_DIR))
    spec = importlib.util.spec_from_file_location("online_update_build_test", BUILD_DIR / "build.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def build_module():
    return load_build_module()


def test_package_pool_keeps_default_processes(build_module, monkeypatch):
    build = build_module
    calls = []

    class Result:
        def get(self):
            return 0

    class Pool:
        def __init__(self, *, processes):
            assert processes > 0

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def apply_async(self, function, args):
            calls.append((function.__name__, args))
            return Result()

        def close(self):
            pass

        def join(self):
            pass

    monkeypatch.setattr(build.multiprocessing, "Pool", Pool)
    assert build.build_product_parallel("26.0.7", "0.0.0", "win") == 0
    assert [name for name, _ in calls] == ["build_package", "build_jupyterlab"]


def test_desktop_builds_do_not_add_removed_validation_feature(monkeypatch, tmp_path):
    build = load_build_module()
    platform_dir = tmp_path / "platform"
    (platform_dir / "resources").mkdir(parents=True)
    monkeypatch.setattr(build.Const, "PLATFORM_DIR", str(platform_dir))
    monkeypatch.setattr(build.Const, "PLATFORM_PREVIEW_DIR", str(tmp_path / "preview"))
    monkeypatch.setattr(build.Const, "PLATFORM_TARGET_DIR", str(tmp_path / "target"))
    monkeypatch.setattr(build.platform, "system", lambda: "Linux")
    monkeypatch.setattr(build, "assemble_profiler_runtime", lambda _: None)
    monkeypatch.setattr(build, "seed_default_workspace_skills", lambda _: 0)
    monkeypatch.setattr(build, "set_mac_app_signature_certificate_id", lambda: None)
    monkeypatch.setattr(build, "zip_package", lambda *_: 0)
    commands = []
    monkeypatch.setattr(build, "exec_command", lambda args, *_: commands.append(args) or 0)
    assert build.build_package("26.0.2", "linux_x86_64") == 0
    assert "unsigned-update-validation" not in commands[0]
    identity = json.loads(
        (Path(build.Const.PLATFORM_PREVIEW_DIR) / "resources/update-package.json").read_text(encoding="utf-8")
    )
    assert "validationOnly" not in identity


@pytest.mark.parametrize(
    ("system", "target"),
    [
        ("Windows", "win"),
        ("Linux", "linux_x86_64"),
        ("Linux", "linux_aarch64"),
        ("Darwin", "macos_x86_64"),
        ("Darwin", "macos_aarch64"),
    ],
)
@pytest.mark.parametrize("offline", [False, True])
@pytest.mark.parametrize("bep", [False, True])
def test_each_desktop_release_build_includes_the_updater(monkeypatch, tmp_path, system, target, offline, bep):
    build = load_build_module()
    if bep:
        monkeypatch.setenv("BEPHOME", "existing-build-instrumentation")
    else:
        monkeypatch.delenv("BEPHOME", raising=False)
    inherited = {
        name: "existing-" + name.lower()
        for name in (
            "OPENSSL_DIR",
            "OPENSSL_INCLUDE_DIR",
            "OPENSSL_LIB_DIR",
            "OPENSSL_STATIC",
            "PKG_CONFIG_PATH",
            "LD_LIBRARY_PATH",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
        )
    }
    for name, value in inherited.items():
        monkeypatch.setenv(name, value)
    platform_dir = tmp_path / "platform"
    (platform_dir / "resources").mkdir(parents=True)
    monkeypatch.setattr(build.Const, "PLATFORM_DIR", str(platform_dir))
    monkeypatch.setattr(build.Const, "PLATFORM_PREVIEW_DIR", str(tmp_path / "preview"))
    monkeypatch.setattr(build.Const, "PLATFORM_TARGET_DIR", str(tmp_path / "target"))
    monkeypatch.setattr(build.platform, "system", lambda: system)
    process_environment_changes = []
    monkeypatch.setattr(build.os, "putenv", lambda *args: process_environment_changes.append(args))
    monkeypatch.setattr(build, "assemble_profiler_runtime", lambda _: None)
    monkeypatch.setattr(build, "seed_default_workspace_skills", lambda _: 0)
    monkeypatch.setattr(build, "set_mac_app_signature_certificate_id", lambda: None)
    monkeypatch.setattr(build, "zip_package", lambda *_: 0)
    commands = []
    monkeypatch.setattr(build, "exec_command", lambda args, *_: commands.append(args) or 0)

    assert build.build_package("26.0.2", target, offline=offline) == 0
    assert len(commands) == 1
    command = commands[0]
    assert "--release" in command
    assert ("--offline" in command) == offline
    # These settings predate the updater; do not add TLS or machine-wide changes.
    expected = [("CARGO_REGISTRY", "https://mirrors.tuna.tsinghua.edu.cn/git/crates.io-index")]
    if bep:
        expected.append(("LD_PRELOAD", ""))
    expected.append(("CARGO_TARGET_DIR", str(tmp_path / "target")))
    assert process_environment_changes == expected
    assert {name: build.os.environ[name] for name in inherited} == inherited
    if system == "Linux":
        assert command[command.index("--features") + 1] == "desktop-updater"
        assert command[command.index("--manifest-path") + 1] == str(platform_dir / "linux" / "Cargo.toml")
    else:
        assert "--features" not in command
        manifest = (REPOSITORY / "platform" / "Cargo.toml").read_text(encoding="utf-8")
        assert 'default = ["wry", "tao", "muda", "desktop-updater"]' in manifest

    if system != "Windows":
        identity = json.loads((tmp_path / "preview" / "resources" / "update-package.json").read_text())
        assert identity["version"] == "26.0.2"
        assert identity["os"] == ("linux" if system == "Linux" else "macos")
        assert identity["arch"] == ("aarch64" if target.endswith("aarch64") else "x86_64")


def test_linux_development_defaults_are_not_expanded():
    manifest = (REPOSITORY / "platform" / "linux" / "Cargo.toml").read_text(encoding="utf-8")
    assert 'default = ["wry024"]' in manifest
    assert 'desktop-updater = [' in manifest


def test_updater_tls_avoids_openssl_so_coupling_and_vendored_builds():
    win_mac_manifest = (REPOSITORY / "platform" / "Cargo.toml").read_text(encoding="utf-8")
    assert '"native-tls"' in win_mac_manifest
    assert '"socks-proxy"' in win_mac_manifest
    assert "vendored" not in win_mac_manifest
    assert "openssl-src" not in win_mac_manifest
    assert not any(line.startswith(("openssl =", "openssl-sys =")) for line in win_mac_manifest.splitlines())

    linux_manifest = (REPOSITORY / "platform" / "linux" / "Cargo.toml").read_text(encoding="utf-8")
    assert '"rustls"' in linux_manifest
    assert '"platform-verifier"' in linux_manifest
    assert '"socks-proxy"' in linux_manifest
    assert '"native-tls"' not in linux_manifest
    assert "vendored" not in linux_manifest
    assert "openssl-src" not in linux_manifest
    assert not any(line.startswith(("openssl =", "openssl-sys =")) for line in linux_manifest.splitlines())


@pytest.mark.parametrize("version", ["26.0.1", "26.0.2"])
def test_dual_version_inputs_reach_all_existing_version_owners(monkeypatch, tmp_path, version):
    build = load_build_module()
    files = [
        "modules/framework/src/version_info.json",
        "platform/bundle/main.rc",
        "platform/bundle/installer.nsi",
        "platform/Cargo.toml",
        "platform/linux/Cargo.toml",
    ]
    for relative in files:
        target = tmp_path / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(REPOSITORY / relative, target)
    monkeypatch.setattr(build, "PROJECT_PATH", str(tmp_path))
    monkeypatch.setattr(build.Const, "PLATFORM_DIR", str(tmp_path / "platform"))

    build.init_version_info(version)

    frontend = tmp_path / files[0]
    assert json.loads(frontend.read_text(encoding="utf-8"))["version"] == version
    installer = (tmp_path / "platform/bundle/installer.nsi").read_text(encoding="utf-8")
    assert f'!define CURRENT_VERSION "{version}"' in installer
    assert f'!define PE_NUMERIC_VERSION "{version}.0"' in installer
    for relative in ("platform/Cargo.toml", "platform/linux/Cargo.toml"):
        assert f'version = "{version}"' in (tmp_path / relative).read_text(encoding="utf-8")
    resource = (tmp_path / "platform/bundle/main.rc").read_text(encoding="utf-8")
    assert f'VALUE "FileVersion", "{version}.0"' in resource
    assert f'VALUE "ProductVersion", "{version}"' in resource


def test_packaging_keeps_existing_update_source_environment(monkeypatch, tmp_path):
    build = load_build_module()
    monkeypatch.setenv("MSINSIGHT_UPDATE_MANIFEST_URL", "https://updates.example.invalid/release/latest/meta.json")
    calls = []

    class Process:
        returncode = 0

        def __init__(self):
            self.stdout = io.BytesIO()

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def communicate(self, **_):
            return b"", b""

    def capture(*args, **kwargs):
        calls.append((args, kwargs))
        return Process()

    monkeypatch.setattr(build.subprocess, "Popen", capture)
    assert build.exec_command(["cargo", "build", "--release"], str(tmp_path), "bin_package") == 0
    assert len(calls) == 1
    assert calls[0][1]["env"] is None  # Cargo inherits the caller's existing build environment.
    assert build.os.environ["MSINSIGHT_UPDATE_MANIFEST_URL"].endswith("/release/latest/meta.json")
