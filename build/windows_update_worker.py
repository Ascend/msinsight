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
"""Build Windows online-update package identity and render NSIS metadata."""

import hashlib
import json
from pathlib import Path
import struct


def pe_architecture(path):
    with path.open("rb") as stream:
        header = stream.read(64)
        if len(header) != 64 or header[:2] != b"MZ":
            raise ValueError("Invalid payload architecture")
        offset = struct.unpack_from("<I", header, 60)[0]
        if offset > path.stat().st_size - 6:
            raise ValueError("Invalid payload architecture")
        stream.seek(offset)
        signature = stream.read(6)
    if signature[:4] != b"PE\0\0" or struct.unpack_from("<H", signature, 4)[0] != 0x8664:
        raise ValueError("Unsupported payload architecture")


def product_version(path):
    import ctypes
    from ctypes import wintypes

    library = ctypes.WinDLL("version", use_last_error=True)
    library.GetFileVersionInfoSizeW.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(wintypes.DWORD)]
    library.GetFileVersionInfoSizeW.restype = wintypes.DWORD
    library.GetFileVersionInfoW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p]
    library.VerQueryValueW.argtypes = [
        ctypes.c_void_p,
        wintypes.LPCWSTR,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(wintypes.UINT),
    ]
    size = library.GetFileVersionInfoSizeW(str(path), None)
    if not 0 < size <= 1024 * 1024:
        raise ValueError("Missing product version")
    data = ctypes.create_string_buffer(size)
    if not library.GetFileVersionInfoW(str(path), 0, size, data):
        raise ValueError("Missing product version")
    pointer, length = ctypes.c_void_p(), wintypes.UINT()
    if not library.VerQueryValueW(data, r"\VarFileInfo\Translation", ctypes.byref(pointer), ctypes.byref(length)):
        raise ValueError("Missing product version")
    language, page = struct.unpack("<HH", ctypes.string_at(pointer, 4))
    if not library.VerQueryValueW(
        data, f"\\StringFileInfo\\{language:04x}{page:04x}\\ProductVersion", ctypes.byref(pointer), ctypes.byref(length)
    ):
        raise ValueError("Missing product version")
    return ctypes.wstring_at(pointer, length.value).rstrip("\0")


def generate_worker(root: Path, version: str):
    application = root / "MindStudio-Insight.exe"
    if not application.is_file() or application.is_symlink() or not (root / "resources").is_dir():
        raise ValueError("Missing Windows payload")
    pe_architecture(application)
    server = root / "resources/profiler/server/profiler_server.exe"
    if not server.is_file() or server.is_symlink():
        raise ValueError("Missing Windows server payload")
    pe_architecture(server)
    identity = {
        "schemaVersion": 1,
        "productId": "msinsight",
        "version": version,
        "os": "windows",
        "arch": "x86_64",
        "installerProtocol": 2,
    }
    identity_path = root / "resources/update-package.json"
    identity_path.write_text(json.dumps(identity), encoding="utf-8")
    files = [application]
    updater_bin = root / "msinsight-updater.exe"
    if not updater_bin.is_file() or updater_bin.is_symlink():
        raise ValueError("Missing Windows updater payload")
    pe_architecture(updater_bin)
    files.append(updater_bin)
    for folder in ["resources", "config", ".mindstudio_insight/agent-workspace/.agents/skills"]:
        base = root / folder
        if base.is_symlink():
            raise ValueError("Linked payload")
        if base.is_dir():
            for path in sorted(base.rglob("*")):
                if path.is_symlink():
                    raise ValueError("Linked payload")
                if path.is_file() and path != identity_path:
                    files.append(path)
    identity["files"] = {}
    for path in files:
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            while chunk := stream.read(65536):
                digest.update(chunk)
        identity["files"][path.relative_to(root).as_posix()] = {
            "size": path.stat().st_size,
            "sha256": digest.hexdigest(),
        }
    # Write the populated manifest (excluding self to avoid circular hash) so native
    # msinsight-updater can verify every payload file and retire obsolete resources.
    encoded_manifest = json.dumps(identity)
    if len(encoded_manifest.encode("utf-8")) > 16 * 1024 * 1024:
        raise ValueError("Windows update inventory exceeds supported size")
    identity_path.write_text(encoded_manifest, encoding="utf-8")
    return identity


def render_installer(root: Path, version: str, template: str):
    identity = generate_worker(root, version)
    payload_size = sum(entry["size"] for entry in identity.get("files", {}).values())
    return template.replace("{update_payload_size}", str(payload_size))
