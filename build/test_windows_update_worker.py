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
import hashlib
import json
from pathlib import Path
import struct
import tempfile
import unittest

from windows_update_worker import generate_worker, render_installer


def pe(machine=0x8664):
    value = bytearray(128)
    value[:2] = b"MZ"
    struct.pack_into("<I", value, 60, 80)
    value[80:84] = b"PE\0\0"
    struct.pack_into("<H", value, 84, machine)
    return value


class WindowsWorkerTests(unittest.TestCase):
    def test_identity_covers_real_payload_and_native_updater(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "resources").mkdir()
            (root / "config").mkdir()
            (root / "MindStudio-Insight.exe").write_bytes(pe())
            (root / "msinsight-updater.exe").write_bytes(pe())
            server = root / "resources/profiler/server/profiler_server.exe"
            server.parent.mkdir(parents=True)
            server.write_bytes(pe())
            (root / "resources/file.txt").write_text("payload", encoding="utf-8")
            identity = generate_worker(root, "26.0.6")
            self.assertEqual(identity["arch"], "x86_64")
            self.assertEqual(
                identity["files"]["resources/file.txt"]["sha256"],
                hashlib.sha256(b"payload").hexdigest(),
            )
            self.assertIn("msinsight-updater.exe", identity["files"])
            self.assertEqual(
                json.loads((root / "resources/update-package.json").read_text(encoding="utf-8"))["version"],
                "26.0.6",
            )

    def test_render_installer_populates_payload_size_without_ps1(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "resources").mkdir()
            (root / "MindStudio-Insight.exe").write_bytes(pe())
            (root / "msinsight-updater.exe").write_bytes(pe())
            server = root / "resources/profiler/server/profiler_server.exe"
            server.parent.mkdir(parents=True)
            server.write_bytes(pe())
            rendered = render_installer(root, "26.0.6", '!define UPDATE_PAYLOAD_SIZE "{update_payload_size}"\n')
            self.assertRegex(rendered, r'^!define UPDATE_PAYLOAD_SIZE "[1-9]\d*"$')
            self.assertFalse((root / "online-install.ps1").exists())

    def test_wrong_payload_architecture_cannot_become_a_windows_x64_update(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "resources").mkdir()
            (root / "MindStudio-Insight.exe").write_bytes(pe(0x14C))
            with self.assertRaisesRegex(ValueError, "architecture"):
                generate_worker(root, "26.0.6")

    def test_symlinked_or_missing_payload_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            with self.assertRaises(ValueError):
                generate_worker(Path(temporary), "26.0.6")

    def test_build_rejects_missing_updater_before_publishing(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "MindStudio-Insight.exe").write_bytes(pe())
            server = root / "resources/profiler/server/profiler_server.exe"
            server.parent.mkdir(parents=True)
            server.write_bytes(pe())
            with self.assertRaisesRegex(ValueError, "Missing Windows updater"):
                generate_worker(root, "26.0.6")

    def test_wrong_server_architecture_is_rejected_before_publishing(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server = root / "resources/profiler/server/profiler_server.exe"
            server.parent.mkdir(parents=True)
            server.write_bytes(pe(0x14C))
            (root / "MindStudio-Insight.exe").write_bytes(pe())
            with self.assertRaisesRegex(ValueError, "architecture"):
                generate_worker(root, "26.0.6")


if __name__ == "__main__":
    unittest.main()
