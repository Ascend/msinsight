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
# Fixture resources span test phases and are closed by tearDown/finally.
# pylint: disable=consider-using-with
# Keep the existing shared process fixtures in one integration test module.
# pylint: disable=too-many-lines
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import plistlib
import select
import shlex
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import zipfile

SOURCE = Path(__file__).resolve().parents[1] / "src"
SPEC = importlib.util.spec_from_file_location("installer_prepare", SOURCE / "installer_prepare.py")
PREPARE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PREPARE)
CONTROL_SPEC = importlib.util.spec_from_file_location("installer_unix_control", SOURCE / "installer_unix_control.py")
CONTROL = importlib.util.module_from_spec(CONTROL_SPEC)
CONTROL_SPEC.loader.exec_module(CONTROL)


def current_uid():
    return getattr(os, "getuid", lambda: -1)()


def write_inventory(root):
    resources = root / "resources"
    files = {
        path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in resources.rglob("*")
        if path.is_file() and path.name != "update-package.json"
    }
    (resources / "update-package.json").write_text(
        json.dumps(
            {
                "productId": "msinsight",
                "installerProtocol": 2,
                "version": "0.0.1",
                "os": "linux",
                "arch": "x86_64",
                "managedResources": files,
            }
        ),
        encoding="utf-8",
    )


def elf(arch="x86_64"):
    data = bytearray(64)
    data[:6] = b"\x7fELF\x02\x01"
    struct.pack_into("<H", data, 18, 62 if arch == "x86_64" else 183)
    return bytes(data)


def worker_auth_fixture(root, target, payload):
    """Mock publisher decision for lifecycle fixtures; real crypto is covered by Rust UT."""
    package = root / "worker-original.zip"
    with zipfile.ZipFile(package, "w") as archive:
        for path in payload.rglob("*"):
            if path.is_file():
                archive.write(path, path.relative_to(payload).as_posix())
    metadata = root / "worker-meta.json"
    metadata.write_text(json.dumps({"sha256": hashlib.sha256(package.read_bytes()).hexdigest()}))
    verifier = target / "MindStudio-Insight"
    verifier.write_text(
        "#!/usr/bin/python3\n"
        "import hashlib,json,pathlib,sys\n"
        "mode, meta, package, version = sys.argv[1:5]\n"
        "expected_sha = sys.argv[5] if len(sys.argv) > 5 else ''\n"
        "pkg_hash = hashlib.sha256(pathlib.Path(package).read_bytes()).hexdigest()\n"
        "meta_hash = json.loads(pathlib.Path(meta).read_text())['sha256']\n"
        "valid = (mode == '--msinsight-verify-update' and version == '0.0.2'\n"
        " and meta_hash == pkg_hash and (not expected_sha or expected_sha.lower() == pkg_hash.lower()))\n"
        "sys.exit(0 if valid else 1)\n"
    )
    verifier.chmod(0o755)
    # Deliberately synthetic layout here: exercise worker lifecycle, not ELF preparation twice.
    helper = (
        "import json,pathlib,sys,zipfile\n"
        "if len(sys.argv) == 3 and sys.argv[1] == '--prepare-authenticated':\n"
        " p=json.loads(pathlib.Path(sys.argv[2]).read_text())\n"
        " with zipfile.ZipFile(p['installer']) as z: z.extractall(pathlib.Path(p['job'])/'payload')\n"
        " sys.exit(0)\n" + (SOURCE / "installer_prepare.py").read_text()
    )
    return [
        helper,
        str(package),
        str(metadata),
        "0.0.2",
        "x86_64",
        (SOURCE / "installer_unix_control.py").read_text(),
    ]


def locked_worker_command(values, fail_copy=False):
    source = (SOURCE / "installer_unix_worker.sh").read_text()
    if fail_copy:
        source = source.replace(
            'cp -p "$secure/payload/MindStudio-Insight" "$secure/new-executable"', 'false # inert fixture copy failure'
        )
    prefix = source.split("# LOCK_BOUNDARY")[0]
    control = (SOURCE / "installer_unix_control.py").read_text()
    inner = " ".join(shlex.quote(value) for value in ["/bin/sh", "-c", source, "msinsight-update"]) + ' "$@"'
    wrapper = (
        prefix
        + "\npython=/usr/bin/python3\nexec \"$python\" -I -B -c "
        + shlex.quote(control)
        + ' --run-worker "$platform" "$target" "$state" "$task" -- '
        + inner
    )
    return ["/bin/sh", "-c", wrapper, "msinsight-lock", *values]


def control_command(target, state, task, script):
    return [
        sys.executable,
        "-I",
        "-B",
        "-c",
        (SOURCE / "installer_unix_control.py").read_text(),
        "--run-worker",
        "linux",
        str(target),
        str(state),
        task,
        "--",
        "/bin/sh",
        "-c",
        script,
    ]


def render_relay(values):
    text = (SOURCE / "installer_unix_relay.sh").read_text()
    for key, value in values.items():
        text = text.replace("@@" + key + "@@", shlex.quote(value))
    if "@@" in text:
        raise ValueError("Unresolved relay placeholder")
    return text.replace("/usr/bin/zenity --error", "/bin/true --error")


class InstallerPreparationTests(unittest.TestCase):
    def test_identity_requires_exact_product_match(self):
        with tempfile.TemporaryDirectory(prefix="insight-profile-") as directory:
            resources = Path(directory)
            plan = {"version": "1.0.0", "arch": "x86_64"}
            value = {
                "productId": "msinsight",
                "version": "1.0.0",
                "os": "linux",
                "arch": "x86_64",
                "installerProtocol": 2,
            }
            path = resources / "update-package.json"
            path.write_text(json.dumps(value), encoding="utf-8")
            PREPARE.identity(resources, plan, "linux")
            value["productId"] = "other-product"
            path.write_text(json.dumps(value), encoding="utf-8")
            with self.assertRaises(PREPARE.InstallError):
                PREPARE.identity(resources, plan, "linux")

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="insight-unix-user's-")
        self.root = Path(self.temporary.name)
        self.target = self.root / "installed application"
        self.target.mkdir()
        self.job = self.root / "private-job"
        self.job.mkdir()
        for name in ["resources/profiler/frontend/index.html", "resources/profiler/server/profiler_server"]:
            path = self.target / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"original")
        (self.target / "MindStudio-Insight").write_bytes(elf())
        write_inventory(self.target)
        self.package = self.root / "update.zip"
        self.plan = {
            "platform": "linux",
            "arch": "x86_64",
            "version": "0.0.2",
            "target": str(self.target),
            "application": str(self.target / "MindStudio-Insight"),
            "job": str(self.job),
            "installer": str(self.package),
            "commit": str(self.job / "update.commit"),
        }

    def tearDown(self):
        self.temporary.cleanup()

    def test_platform_tool_runner_rejects_unknown_programs_and_never_uses_a_shell(self):
        with patch.object(PREPARE.subprocess, "run") as execute:
            with self.assertRaises(PREPARE.InstallError):
                PREPARE.run_tool(["/tmp/arbitrary-program"])
            execute.assert_not_called()
            execute.return_value.returncode = 0
            execute.return_value.stdout = b"verified"
            self.assertEqual(PREPARE.run_tool(["/usr/bin/codesign", "--verify", "/fixture.app"]), "verified")
            self.assertIsNone(execute.call_args.kwargs["input"])
            self.assertFalse(execute.call_args.kwargs["shell"])
            self.assertFalse(execute.call_args.kwargs["check"])
            self.assertEqual(execute.call_args.kwargs["timeout"], 600)
            PREPARE.run_tool(["/usr/bin/hdiutil", "attach", "-readonly", "/fixture.dmg"])
            self.assertEqual(execute.call_args.kwargs["input"], b"Y\n")

    def write_zip(self, extras=None, arch="x86_64", version="0.0.2", product="msinsight"):
        entries = {
            "MindStudio-Insight": elf(arch),
            "resources/profiler/frontend/index.html": b"new frontend",
            "resources/profiler/server/profiler_server": elf(arch),
            "resources/update-package.json": json.dumps(
                {
                    "productId": product,
                    "installerProtocol": 2,
                    "version": version,
                    "os": "linux",
                    "arch": arch,
                }
            ).encode(),
            ".mindstudio_insight/agent-workspace/.agents/skills/user/SKILL.md": b"bundled seed",
        }
        entries.update(extras or {})
        stamp = json.loads(entries["resources/update-package.json"])
        stamp["managedResources"] = {
            name: hashlib.sha256(value).hexdigest()
            for name, value in entries.items()
            if name.startswith("resources/") and name != "resources/update-package.json"
        }
        entries["resources/update-package.json"] = json.dumps(stamp).encode()
        with zipfile.ZipFile(self.package, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, value in entries.items():
                entry = zipfile.ZipInfo(name)
                entry.filename = name  # Preserve malicious separators even on Windows.
                archive.writestr(entry, value)

    def test_extracts_only_program_files_and_does_not_write_target(self):
        self.write_zip({".mindstudio_insight/private.json": b"not a seed"})
        result = PREPARE.prepare_linux(self.plan)
        payload = self.job / "payload"
        self.assertTrue((payload / "MindStudio-Insight").is_file())
        self.assertEqual((payload / PREPARE.SEED_PATH / "user/SKILL.md").read_bytes(), b"bundled seed")
        self.assertFalse((payload / ".mindstudio_insight/private.json").exists())
        self.assertEqual((self.target / "resources/profiler/frontend/index.html").read_bytes(), b"original")
        self.assertIn("needsAuthorization", result)
        if os.name != "nt":
            self.assertTrue((payload / "MindStudio-Insight").stat().st_mode & stat.S_IXUSR)

    def test_linux_privileged_without_display_fails_with_installer_tools(self):
        self.write_zip()
        with patch.object(PREPARE.os, "access", return_value=False):
            with patch.dict(PREPARE.os.environ, {}, clear=True):
                with self.assertRaisesRegex(PREPARE.InstallError, "installer_tools"):
                    PREPARE.prepare_linux(self.plan)

    def test_missing_old_inventory_blocks_preparation_without_guessing_ownership(self):
        self.write_zip()
        (self.target / "resources/update-package.json").unlink()
        with self.assertRaisesRegex(PREPARE.InstallError, "installer_layout"):
            PREPARE.prepare_linux(self.plan)
        self.assertEqual((self.target / "resources/profiler/frontend/index.html").read_bytes(), b"original")

    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux filesystems")
    def test_cross_volume_seed_replaces_only_bundled_file(self):
        if not os.access("/dev/shm", os.W_OK):
            self.skipTest("a second writable filesystem is required")
        with tempfile.TemporaryDirectory(dir="/dev/shm") as directory:
            target = Path(directory)
            if target.stat().st_dev == self.job.stat().st_dev:
                self.skipTest("same filesystem")
            self.write_zip()
            PREPARE.prepare_linux(self.plan)
            seed = target / PREPARE.SEED_PATH / "user/SKILL.md"
            seed.parent.mkdir(parents=True)
            seed.write_bytes(b"old")
            extra = seed.with_name("extra")
            extra.write_bytes(b"keep")
            PREPARE.install_seed_files(target, self.job / "payload")
            self.assertEqual(seed.read_bytes(), b"bundled seed")
            self.assertEqual(extra.read_bytes(), b"keep")
            self.assertEqual(sorted(p.name for p in seed.parent.iterdir()), ["SKILL.md", "extra"])

    @unittest.skipIf(os.name == "nt", "POSIX directory handles")
    def test_linux_workspace_link_never_writes_to_external_skills(self):
        self.write_zip()
        PREPARE.prepare_linux(self.plan)
        payload = self.job / "payload"
        outside = self.root / "external"
        outside.mkdir()
        seed = self.target / PREPARE.SEED_PATH
        seed.parent.mkdir(parents=True, exist_ok=True)
        if seed.exists():
            shutil.rmtree(seed)
        seed.symlink_to(outside, target_is_directory=True)
        with self.assertRaises(PREPARE.InstallError):
            PREPARE.check_linux_resources(self.target, payload)
        with self.assertRaises(OSError):
            PREPARE.install_seed_files(self.target, payload)
        self.assertEqual(list(outside.iterdir()), [])

    def test_malicious_inventory_cannot_delete_outside_program_resources(self):
        self.write_zip()
        PREPARE.prepare_linux(self.plan)
        sentinel = self.root / "sentinel"
        sentinel.write_text("keep")
        stamp_path = self.target / "resources/update-package.json"
        stamp = json.loads(stamp_path.read_text())
        for name in [
            "../sentinel",
            "resources/../../sentinel",
            "/absolute",
            "resources\\bad",
            "resources/.mindstudio_insight/user",
            "resources/update-package.json",
        ]:
            with self.subTest(name=name):
                stamp["managedResources"] = {name: hashlib.sha256(b"keep").hexdigest()}
                stamp_path.write_text(json.dumps(stamp))
                with self.assertRaises(PREPARE.InstallError):
                    PREPARE.check_linux_resources(self.target, self.job / "payload")
                self.assertEqual(sentinel.read_text(), "keep")

    @unittest.skipIf(os.name == "nt", "POSIX symlink validation")
    def test_retirement_rejects_a_resource_link_before_removing_any_files(self):
        self.write_zip()
        PREPARE.prepare_linux(self.plan)
        retired = self.target / "resources/retired.txt"
        retired.write_text("keep")
        write_inventory(self.target)
        outside = self.root / "outside"
        outside.write_text("keep")
        retired.unlink()
        retired.symlink_to(outside)
        with self.assertRaises(PREPARE.InstallError):
            PREPARE.check_linux_resources(self.target, self.job / "payload")
        self.assertEqual(outside.read_text(), "keep")

    def test_both_linux_architectures_are_checked_against_executable_headers(self):
        self.plan["arch"] = "aarch64"
        self.write_zip(arch="aarch64")
        PREPARE.prepare_linux(self.plan)

    def test_wrong_binary_architecture_is_rejected(self):
        self.write_zip(arch="aarch64")
        with self.assertRaisesRegex(PREPARE.InstallError, "installer_layout"):
            PREPARE.prepare_linux(self.plan)

    def test_product_and_version_must_match_the_package_identity(self):
        for field, value in [("version", "0.0.3"), ("product", "another-product")]:
            with self.subTest(field=field):
                self.write_zip(**{field: value})
                with self.assertRaises(PREPARE.InstallError):
                    PREPARE.prepare_linux(self.plan)

    def test_rejects_zip_paths_before_creating_an_extracted_file(self):
        for name in ["../escape", "/absolute", "C:/escape", "resources\\escape", "resources/../escape"]:
            with self.subTest(name=name):
                self.write_zip({name: b"bad"})
                with self.assertRaisesRegex(PREPARE.InstallError, "installer_layout"):
                    PREPARE.prepare_linux(self.plan)
                self.assertFalse((self.root / "escape").exists())
                self.assertFalse((self.job / "payload" / "MindStudio-Insight").exists())

    def test_rejects_archive_symlinks_and_special_files(self):
        self.write_zip()
        with zipfile.ZipFile(self.package, "a") as archive:
            link = zipfile.ZipInfo("resources/link")
            link.create_system = 3
            link.external_attr = (stat.S_IFLNK | 0o777) << 16
            archive.writestr(link, "/outside")
        with self.assertRaisesRegex(PREPARE.InstallError, "installer_layout"):
            PREPARE.prepare_linux(self.plan)

    def test_cancelled_preparation_never_modifies_existing_installation(self):
        self.write_zip()
        Path(self.plan["commit"] + ".abort").write_text("abort")
        with self.assertRaisesRegex(PREPARE.InstallError, "cancelled"):
            PREPARE.prepare_linux(self.plan)
        self.assertEqual((self.target / "MindStudio-Insight").read_bytes(), elf())

    def test_insufficient_space_is_rejected_before_extraction(self):
        self.write_zip()
        with patch.object(PREPARE.shutil, "disk_usage", return_value=type("Usage", (), {"free": 0})()):
            with self.assertRaisesRegex(PREPARE.InstallError, "installer_space"):
                PREPARE.prepare_linux(self.plan)
        self.assertFalse((self.job / "payload" / "MindStudio-Insight").exists())

    def test_linux_space_budget_includes_new_files_during_the_overlay(self):
        usage = type("Usage", (), {"free": PREPARE.RESERVE + 2000})()
        with patch.object(PREPARE.shutil, "disk_usage", return_value=usage):
            with self.assertRaisesRegex(PREPARE.InstallError, "installer_space"):
                PREPARE.require_space(self.plan, 1000)
            PREPARE.require_space({**self.plan, "platform": "macos"}, 1000)

    def test_installer_does_not_adopt_a_user_data_root_as_installation(self):
        self.write_zip()
        self.plan["target"] = str(self.root / ".mindstudio_insight")
        with self.assertRaisesRegex(PREPARE.InstallError, "install_location"):
            PREPARE.prepare_linux(self.plan)

    def mac_bundle(self):
        bundle = self.root / "MindStudioInsight.app"
        (bundle / "Contents/MacOS").mkdir(parents=True)
        with (bundle / "Contents/Info.plist").open("wb") as target:
            plistlib.dump(
                {"CFBundleIdentifier": "com.huawei.ascend.mindstudio", "CFBundleExecutable": "MindStudioInsight"},
                target,
            )
        (bundle / "Contents/MacOS/MindStudioInsight").write_bytes(
            struct.pack("<IIII", 0xFEEDFACF, 0x01000007, 3, 2) + bytes(48)
        )
        resources = bundle / "Contents/Resources"
        resources.mkdir()
        (resources / "update-package.json").write_text(
            json.dumps(
                {
                    "productId": "msinsight",
                    "installerProtocol": 2,
                    "version": "0.0.2",
                    "os": "macos",
                    "arch": "x86_64",
                }
            )
        )
        return bundle

    def test_mac_bundle_identity_and_cpu_architecture_are_verified(self):
        bundle = self.mac_bundle()
        PREPARE.validate_mac_bundle(bundle, self.plan)
        self.plan["arch"] = "aarch64"
        with self.assertRaisesRegex(PREPARE.InstallError, "installer_layout"):
            PREPARE.validate_mac_bundle(bundle, self.plan)

    def test_mac_wrong_bundle_identifier_is_rejected(self):
        bundle = self.mac_bundle()
        (bundle / "Contents/Info.plist").write_bytes(
            plistlib.dumps(
                {
                    "CFBundleIdentifier": "another.product",
                    "CFBundleExecutable": "MindStudioInsight",
                }
            )
        )
        with self.assertRaisesRegex(PREPARE.InstallError, "installer_layout"):
            PREPARE.validate_mac_bundle(bundle, self.plan)

    @unittest.skipIf(os.name == "nt", "POSIX symlink validation")
    def test_mac_external_symlinks_are_rejected_but_internal_resource_link_is_allowed(self):
        bundle = self.mac_bundle()
        (bundle / "Contents/MacOS/resources").symlink_to("../Resources", target_is_directory=True)
        PREPARE.validate_mac_bundle(bundle, self.plan)
        (bundle / "Contents/Resources/outside").symlink_to(self.root)
        with self.assertRaisesRegex(PREPARE.InstallError, "installer_layout"):
            PREPARE.validate_mac_bundle(bundle, self.plan)

    def test_identity_normalizes_equivalent_version_formats(self):
        resources = self.root / "id-norm"
        resources.mkdir(parents=True)
        for pkg_version, plan_version in [
            ("26.0.10.0", "26.0.10"),
            ("V7.0.RC1", "7.0.0-rc.1"),
            ("26.2.3.BETA", "26.2.3-beta"),
        ]:
            (resources / "update-package.json").write_text(
                json.dumps(
                    {
                        "productId": "msinsight",
                        "installerProtocol": 2,
                        "os": "linux",
                        "arch": "x86_64",
                        "version": pkg_version,
                    }
                ),
                encoding="utf-8",
            )
            PREPARE.identity(resources, {"arch": "x64", "version": plan_version}, "linux")
        (resources / "update-package.json").write_text(
            json.dumps(
                {
                    "productId": "msinsight",
                    "installerProtocol": 2,
                    "os": "linux",
                    "arch": "x86_64",
                    "version": "26.0.9",
                }
            ),
            encoding="utf-8",
        )
        with self.assertRaisesRegex(PREPARE.InstallError, "installer_layout"):
            PREPARE.identity(resources, {"arch": "x64", "version": "26.0.10"}, "linux")

    def test_mac_publisher_mismatch_and_gatekeeper_rejection_are_not_bypassed(self):
        calls = []

        def different_team(args, reason):
            calls.append(args)
            return "TeamIdentifier=OLD\n" if "current.app" in args[-1] else "TeamIdentifier=NEW\n"

        with self.assertRaisesRegex(PREPARE.InstallError, "installer_signature"):
            PREPARE.verify_publisher(Path("current.app"), Path("new.app"), different_team)
        self.assertFalse(any("spctl" in args[0] for args in calls))

        def rejected(args, reason):
            if "spctl" in args[0]:
                raise PREPARE.InstallError(reason)
            return "TeamIdentifier=SAME\n"

        with self.assertRaisesRegex(PREPARE.InstallError, "installer_signature"):
            PREPARE.verify_publisher(Path("current.app"), Path("new.app"), rejected)

    def test_mac_publisher_allows_ad_hoc_upgrade_without_env_switch_and_enforces_spctl_for_formal_team(self):
        calls = []

        def ad_hoc_pair(args, reason):
            calls.append(args)
            if "spctl" in args[0]:
                raise AssertionError("spctl should not be invoked for ad-hoc-to-ad-hoc upgrades")
            return "TeamIdentifier=not set\n"

        PREPARE.verify_publisher(Path("current.app"), Path("new.app"), ad_hoc_pair)
        self.assertFalse(any("spctl" in args[0] for args in calls))

        def formal_rejected(args, reason):
            calls.append(args)
            if "spctl" in args[0]:
                raise PREPARE.InstallError(reason)
            return "TeamIdentifier=SAME\n"

        calls.clear()
        with self.assertRaisesRegex(PREPARE.InstallError, "installer_signature"):
            PREPARE.verify_publisher(Path("current.app"), Path("new.app"), formal_rejected)
        self.assertTrue(any("spctl" in args[0] for args in calls))

        calls.clear()
        with patch.dict(os.environ, {"MSINSIGHT_UPDATE_ALLOW_TEST_SIGNATURE": "1"}):
            PREPARE.verify_publisher(Path("current.app"), Path("new.app"), formal_rejected)
        self.assertTrue(any("spctl" in args[0] for args in calls))

    def test_mac_publisher_allows_env_var_to_relax_spctl(self):
        calls = []

        def rejected(args, reason):
            calls.append(args)
            if "spctl" in args[0]:
                raise PREPARE.InstallError(reason)
            return "TeamIdentifier=SAME\n"

        with patch.dict(os.environ, {"MSINSIGHT_UPDATE_ALLOW_TEST_SIGNATURE": "1"}):
            PREPARE.verify_publisher(Path("current.app"), Path("new.app"), rejected)

    def test_mac_publisher_rejects_ad_hoc_when_current_is_formal(self):
        def mixed(args, reason):
            return "TeamIdentifier=OFFICIAL\n" if "current.app" in args[-1] else "TeamIdentifier=not set\n"

        with self.assertRaisesRegex(PREPARE.InstallError, "installer_signature"):
            PREPARE.verify_publisher(Path("current.app"), Path("new.app"), mixed)

    def test_mac_publisher_allows_damaged_or_unverified_old_target_if_candidate_is_valid(self):
        calls = []

        def damaged_old_target(args, reason):
            calls.append(args)
            if "current.app" in args[-1]:
                raise PREPARE.InstallError(reason)
            return "TeamIdentifier=OFFICIAL\n"

        PREPARE.verify_publisher(Path("current.app"), Path("new.app"), damaged_old_target)
        self.assertTrue(any("new.app" in args[-1] for args in calls))

        def damaged_old_to_ad_hoc(args, reason):
            calls.append(args)
            if "current.app" in args[-1]:
                raise PREPARE.InstallError(reason)
            return "TeamIdentifier=not set\n"

        calls.clear()
        with self.assertRaisesRegex(PREPARE.InstallError, "installer_signature"):
            PREPARE.verify_publisher(Path("current.app"), Path("new.app"), damaged_old_to_ad_hoc)

    def test_linux_resources_allows_internal_symlinks_and_rejects_escaping_symlinks(self):
        root = self.target
        (root / "resources/sub").mkdir(parents=True, exist_ok=True)
        (root / "resources/internal_target").write_text("ok")
        (root / "resources/sub/internal_link").symlink_to(root / "resources/internal_target")
        PREPARE.linux_target(self.plan)

        outside = self.root / "escape_target"
        outside.write_text("leak")
        (root / "resources/sub/bad_link").symlink_to(outside)
        with self.assertRaisesRegex(PREPARE.InstallError, "install_location"):
            PREPARE.linux_target(self.plan)

    def test_mac_update_guidance_distinguishes_disk_images_from_other_locations(self):
        image = Path("/Volumes/MindStudio Installer")
        mount_info = plistlib.dumps({"images": [{"system-entities": [{"mount-point": str(image)}]}]}).decode()
        for path, expected in [
            (image / "MindStudioInsight.app", "mac_disk_image"),
            (Path("/Volumes/External/MindStudioInsight.app"), "mac_move_to_applications"),
            (Path("/private/var/folders/x/AppTranslocation/id/d/Insight.app"), "mac_move_to_applications"),
            (Path("/System/Volumes/Data/External/Insight.app"), "install_location"),
        ]:
            with self.subTest(path=path), patch.object(PREPARE, "run_tool", return_value=mount_info):
                with self.assertRaisesRegex(PREPARE.InstallError, expected):
                    PREPARE.prepare_macos({**self.plan, "target": str(path)})

    def test_mac_instance_check_ignores_own_backend_but_detects_an_extra_one(self):
        target = self.target.resolve()
        backend = target / "Contents/Resources/profiler/server/profiler_server"
        own = f"24521 {target}/Contents/MacOS/MindStudioInsight\n25307 {backend}\n"
        with patch.object(CONTROL.subprocess, "check_output", return_value=own):
            CONTROL.assert_no_instances("macos", target, 24521, 25307)
        with patch.object(CONTROL.subprocess, "check_output", return_value=own + f"36771 {backend}\n"):
            with self.assertRaisesRegex(ValueError, "installation_busy"):
                CONTROL.assert_no_instances("macos", target, 24521, 25307)

    def test_mac_preparation_detaches_image_and_discards_staging_after_signature_failure(self):
        bundle = self.mac_bundle()
        plan = {
            **self.plan,
            "platform": "macos",
            "target": str(bundle),
            "application": str(bundle / "Contents/MacOS/MindStudioInsight"),
        }
        calls = []

        def tool(args, reason="installer_layout"):
            calls.append(args)
            if "attach" in args:
                shutil.copytree(bundle, self.job / "mount/MindStudioInsight.app")
            elif args[0].endswith("ditto"):
                shutil.copytree(args[1], args[2])
            return ""

        with (
            patch.object(PREPARE, "run_tool", tool),
            patch.object(PREPARE, "verify_publisher", side_effect=PREPARE.InstallError("installer_signature")),
        ):
            with self.assertRaisesRegex(PREPARE.InstallError, "installer_signature"):
                PREPARE.prepare_macos(plan)
        self.assertEqual(calls[-1][1], "detach")
        self.assertFalse((self.job / "payload").exists())
        self.assertTrue((bundle / "Contents/MacOS/MindStudioInsight").is_file())

    def test_mac_failed_detach_blocks_installation_and_discards_copied_payload(self):
        bundle = self.mac_bundle()
        plan = {
            **self.plan,
            "platform": "macos",
            "target": str(bundle),
            "application": str(bundle / "Contents/MacOS/MindStudioInsight"),
        }

        def tool(args, reason="installer_layout"):
            if "attach" in args:
                shutil.copytree(bundle, self.job / "mount/MindStudioInsight.app")
            elif "detach" in args:
                raise PREPARE.InstallError("installer_mount")
            elif args[0].endswith("ditto"):
                shutil.copytree(args[1], args[2])
            return ""

        with patch.object(PREPARE, "run_tool", tool), patch.object(PREPARE, "verify_publisher"):
            with self.assertRaisesRegex(PREPARE.InstallError, "installer_mount"):
                PREPARE.prepare_macos(plan)
        self.assertFalse((self.job / "payload").exists())
        self.assertTrue((bundle / "Contents/MacOS/MindStudioInsight").is_file())


class BuildIdentityTests(unittest.TestCase):
    def test_desktop_assembly_writes_identity_before_compilation(self):
        build_root = SOURCE.parents[1] / "build"
        sys.path.insert(0, str(build_root))
        try:
            spec = importlib.util.spec_from_file_location("build_identity_entry_test", build_root / "build.py")
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                platform_dir = root / "platform"
                (platform_dir / "resources").mkdir(parents=True)
                preview, target = root / "preview", root / "target"

                def compiled(*args):
                    value = json.loads((preview / "resources/update-package.json").read_text())
                    self.assertEqual(value["version"], "0.0.2")
                    self.assertEqual(value["os"], "linux")
                    return 0

                with (
                    patch.object(module.Const, "PLATFORM_DIR", str(platform_dir)),
                    patch.object(module.Const, "PLATFORM_PREVIEW_DIR", str(preview)),
                    patch.object(module.Const, "PLATFORM_TARGET_DIR", str(target)),
                    patch.object(module.platform, "system", return_value=module.Const.LINUX_OS),
                    patch.object(module.os, "putenv"),
                    patch.object(module, "assemble_profiler_runtime"),
                    patch.object(module, "seed_default_workspace_skills", return_value=0),
                    patch.object(module, "exec_command", side_effect=compiled),
                    patch.object(module, "zip_package", return_value=0),
                ):
                    self.assertEqual(module.build_package("0.0.2", "linux_x86_64"), 0)
        finally:
            sys.path.remove(str(build_root))

    def test_jupyter_resource_copy_does_not_call_desktop_update_identity(self):
        build_root = SOURCE.parents[1] / "build"
        sys.path.insert(0, str(build_root))
        try:
            spec = importlib.util.spec_from_file_location("build_jupyter_entry_test", build_root / "build.py")
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            with (
                tempfile.TemporaryDirectory() as directory,
                patch.object(module, "assemble_profiler_runtime"),
                patch.object(module, "write_unix_update_identity") as identity,
            ):
                module.copy_resource_in_jupyterlab(directory)
                identity.assert_not_called()
        finally:
            sys.path.remove(str(build_root))

    def test_all_four_unix_build_targets_receive_an_identity_without_changing_windows(self):
        build_root = SOURCE.parents[1] / "build"
        sys.path.insert(0, str(build_root))
        try:
            spec = importlib.util.spec_from_file_location("build_for_update_test", build_root / "build.py")
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            for target in ["linux_x86_64", "linux_aarch64", "macos_x86_64", "macos_aarch64"]:
                with self.subTest(target=target), tempfile.TemporaryDirectory() as directory:
                    root = Path(directory)
                    (root / "resources").mkdir()
                    (root / "resources/bundled.txt").write_bytes(b"program resource")
                    module.write_unix_update_identity(directory, "0.0.2", target)
                    stamp = json.loads((root / "resources/update-package.json").read_text())
                    self.assertEqual(stamp["productId"], "msinsight")
                    self.assertEqual(stamp["version"], "0.0.2")
                    self.assertEqual(stamp["arch"], target.split("_", 1)[1])
                    if target.startswith("linux"):
                        self.assertEqual(PREPARE.resource_inventory(root), stamp["managedResources"])
                        self.assertEqual(
                            stamp["managedResources"],
                            {
                                "resources/bundled.txt": hashlib.sha256(b"program resource").hexdigest(),
                            },
                        )
            with tempfile.TemporaryDirectory() as directory:
                module.write_unix_update_identity(directory, "0.0.2", "win")
                self.assertEqual(list(Path(directory).iterdir()), [])
        finally:
            sys.path.remove(str(build_root))

    def test_both_mac_architectures_are_signed_after_resource_assembly(self):
        text = (SOURCE.parents[1] / "build/build.py").read_text(encoding="utf-8")
        self.assertIn("if not resign_mac_app(preview_app):", text)
        self.assertNotIn('if "aarch64" in package_name and not resign_mac_app', text)


@unittest.skipUnless(sys.platform.startswith("linux"), "Linux POSIX worker fixture, not macOS acceptance")
class UnixWorkerTests(unittest.TestCase):
    def test_relay_collects_failed_executor_result_before_waiting_for_acknowledgement(self):
        self.check_relay_result("failed", "INSTALLER_FAILED")

    def test_relay_reports_specific_mac_process_conflict(self):
        self.check_relay_result("mac_instance_busy", "MAC_INSTANCE_BUSY")

    def check_relay_result(self, outcome, expected_signal):
        with tempfile.TemporaryDirectory(prefix="insight-relay-failure-") as directory:
            root = Path(directory)
            task = "update-failure"
            job = root / (task + ".work")
            state = job / "state"
            job.mkdir()
            commit, result, log = root / (task + ".commit"), job / "result", root / "upgrade.log"
            commit.write_text("pending")
            result.write_text("pending")
            acknowledged = root / "acknowledged"
            worker = (
                "mkdir "
                + shlex.quote(str(state))
                + "; printf '%s\\n' '2026-11-27T00:00:00Z [WARN] [worker] event=fixture level=warn timezone=UTC taskId=update-failure phase=fixture outcome=failed' > "
                + shlex.quote(str(state / "events.log"))
                + f"; printf {outcome} > "
                + shlex.quote(str(state / "result"))
                + "; count=0; while [ ! -f "
                + shlex.quote(str(commit) + ".ack")
                + ' ]; do count=$((count + 1)); [ "$count" -lt 50 ] || exit 1; sleep 0.1; done'
                + "; printf done > "
                + shlex.quote(str(acknowledged))
            )
            values = {
                "PLATFORM": "linux",
                "APPLICATION": str(root / "must-not-start"),
                "APP_PATH": os.environ["PATH"],
                "COMMIT": str(commit),
                "RESULT": str(result),
                "STATE": str(state),
                "LOG": str(log),
                "TASK": task,
                "JOB": str(job),
                "PRIVILEGED": "no",
                "WORKER": worker,
            }
            text = render_relay(values)
            relay = subprocess.run(["/bin/sh", "-c", text], capture_output=True, text=True, timeout=8, check=False)
            self.assertEqual(relay.returncode, 1)
            self.assertEqual(relay.stdout.strip(), expected_signal)
            self.assertTrue(acknowledged.exists())
            self.assertEqual(result.read_text(), outcome)
            self.assertIn("phase=fixture", log.read_text())
            self.assertFalse(Path(str(commit) + ".ack").exists())

    @unittest.skipIf(current_uid() == 0, "GUI relay must run as an ordinary user")
    def test_relay_relaunches_with_original_user_path_and_cleans_only_its_payload(self):
        with tempfile.TemporaryDirectory(prefix="insight-relay-user's-") as directory:
            root = Path(directory)
            task = "update-relay"
            job = root / (task + ".work")
            payload = job / "payload"
            target = root / "installed application"
            for folder in [payload / "resources", target / "resources"]:
                folder.mkdir(parents=True)
            receipt = root / "restarted"
            finished = root / "restart-finished"
            application = target / "MindStudio-Insight"
            application.write_text("old program")
            (payload / "MindStudio-Insight").write_text(
                "#!/bin/sh\nprintf '%s\\n' \"$(id -u)\" \"$PATH\" > "
                + shlex.quote(str(receipt))
                + "\nsleep 2\nprintf done > "
                + shlex.quote(str(finished))
                + "\n"
            )
            (payload / "resources/update.txt").write_text("new")
            (target / "keep-user-data.txt").write_text("keep")
            write_inventory(target)
            write_inventory(payload)
            commit, result, log = root / (task + ".commit"), job / "result", root / "upgrade.log"
            state = job / "state"
            commit.write_text("pending")
            Path(str(commit) + ".ready").write_text("", encoding="utf-8")
            result.write_text("pending")
            parent = subprocess.Popen(
                [sys.executable, "-c", "import sys; sys.stdin.buffer.read()"], stdin=subprocess.PIPE
            )
            original_path = str(root / "custom node bin") + ":" + os.environ["PATH"]
            authentication = worker_auth_fixture(root, target, payload)
            worker = " ".join(
                shlex.quote(value)
                for value in locked_worker_command(
                    [
                        "linux",
                        str(target),
                        str(payload),
                        str(commit),
                        str(parent.pid),
                        str(state),
                        task,
                        "0",
                        *authentication,
                    ]
                )
            )
            text = render_relay(
                {
                    "PLATFORM": "linux",
                    "APPLICATION": str(application),
                    "APP_PATH": original_path,
                    "COMMIT": str(commit),
                    "RESULT": str(result),
                    "STATE": str(state),
                    "LOG": str(log),
                    "TASK": task,
                    "JOB": str(job),
                    "PRIVILEGED": "no",
                    "WORKER": worker,
                }
            )
            relay = subprocess.Popen(["/bin/sh", "-c", text], stdout=subprocess.PIPE, text=True)
            try:
                self.assertTrue(select.select([relay.stdout], [], [], 8)[0], "Missing readiness response")
                self.assertEqual(relay.stdout.readline().strip(), "READY")
                self.assertFalse(receipt.exists())
                commit.write_text("commit")
                parent.stdin.close()
                parent.wait(timeout=5)
                relay.wait(timeout=8)
                deadline = time.monotonic() + 5
                while not receipt.exists() and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertEqual(receipt.read_text().splitlines(), [str(current_uid()), original_path])
                self.assertEqual((target / "keep-user-data.txt").read_text(), "keep")
                self.assertFalse(payload.exists())
                self.assertTrue(result.exists())
                deadline = time.monotonic() + 5
                while not finished.exists() and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertTrue(finished.exists())
            finally:
                if not parent.stdin.closed:
                    parent.stdin.close()
                parent.wait(timeout=5)
                if relay.poll() is None:
                    Path(str(commit) + ".abort").write_text("abort")
                    relay.wait(timeout=8)
                relay.stdout.close()

    def run_worker(self, outcome, wait_backend=False, tamper_payload=False):
        with tempfile.TemporaryDirectory(prefix="insight-install-worker-") as directory:
            root = Path(directory)
            target, payload = root / "target user's", root / "payload"
            for folder in [target / "resources", payload / "resources"]:
                folder.mkdir(parents=True)
            (target / "MindStudio-Insight").write_text("old program")
            (target / "resources/managed.txt").write_text("old")
            (target / "resources/retired.txt").write_text("old resource")
            write_inventory(target)
            (target / "resources/user-note.txt").write_text("keep")
            data = target / ".mindstudio_insight/agent-workspace/skills"
            data.mkdir(parents=True)
            (data / "SKILL.md").write_text("user skill")
            (payload / "MindStudio-Insight").write_text("new program")
            (payload / "resources/managed.txt").write_text("new")
            write_inventory(payload)
            for directory, content in [(target, "edited"), (payload, "new seed")]:
                seed = directory / PREPARE.SEED_PATH / "bundled/SKILL.md"
                seed.parent.mkdir(parents=True)
                seed.write_text(content)
            (target / PREPARE.SEED_PATH / "extra.md").write_text("keep")
            authentication = worker_auth_fixture(root, target, payload)
            if outcome == "reject":
                Path(authentication[1]).write_bytes(b"tampered after ordinary preparation")
            if outcome == "busy":
                authentication[-1] = (
                    "import sys\nif sys.argv[1] == '--check-instances':\n print('installation_busy')\n sys.exit(1)\n"
                    + authentication[-1]
                )
            if tamper_payload:
                (payload / "resources/managed.txt").write_text("forged user cache")
            commit = root / "task.commit"
            state = root / "state"
            result, log = state / "result", state / "events.log"
            commit.write_text("pending")
            Path(str(commit) + ".ready").write_text("", encoding="utf-8")
            parent = subprocess.Popen(
                [sys.executable, "-c", "import sys; sys.stdin.buffer.read()"], stdin=subprocess.PIPE
            )
            backend = (
                subprocess.Popen([sys.executable, "-c", "import sys; sys.stdin.buffer.read()"], stdin=subprocess.PIPE)
                if wait_backend
                else None
            )
            worker = subprocess.Popen(
                locked_worker_command(
                    [
                        "linux",
                        str(target),
                        str(payload),
                        str(commit),
                        str(parent.pid),
                        str(state),
                        "update-fixture",
                        str(backend.pid if backend else 0),
                        *authentication,
                    ],
                    fail_copy=outcome == "partial",
                )
            )
            try:
                if outcome in {"reject", "busy"}:
                    worker.wait(timeout=8)
                    self.assertNotEqual(worker.returncode, 0)
                    self.assertFalse((state / "ready").exists())
                    self.assertEqual((target / "resources/managed.txt").read_text(), "old")
                    self.assertEqual(result.read_text(), "busy" if outcome == "busy" else "failed")
                    if outcome == "busy":
                        self.assertIn("event=instance_check", log.read_text())
                    return
                deadline = time.monotonic() + 8
                while not (state / "ready").exists():
                    if worker.poll() is not None or time.monotonic() > deadline:
                        self.fail("Worker did not become ready")
                    time.sleep(0.02)
                self.assertEqual((target / "resources/managed.txt").read_text(), "old")
                if outcome in {"commit", "partial"}:
                    commit.write_text("commit")
                elif outcome == "abort":
                    Path(str(commit) + ".abort").write_text("abort")
                parent.stdin.close()
                parent.wait(timeout=5)
                if backend:
                    deadline = time.monotonic() + 5
                    while "waiting_backend" not in log.read_text() and time.monotonic() < deadline:
                        time.sleep(0.02)
                    self.assertEqual((target / "resources/managed.txt").read_text(), "old")
                    backend.stdin.close()
                    backend.wait(timeout=5)
                worker.wait(timeout=8)
                expected = "new" if outcome in {"commit", "partial"} else "old"
                self.assertEqual((target / "resources/managed.txt").read_text(), expected)
                self.assertEqual((target / "resources/user-note.txt").exists(), outcome not in {"commit", "partial"})
                self.assertEqual((target / "resources/retired.txt").exists(), outcome not in {"commit", "partial"})
                self.assertEqual((data / "SKILL.md").read_text(), "user skill")
                self.assertEqual((target / PREPARE.SEED_PATH / "extra.md").read_text(), "keep")
                self.assertEqual(
                    (target / PREPARE.SEED_PATH / "bundled/SKILL.md").read_text(),
                    "new seed" if outcome in {"commit", "partial"} else "edited",
                )
                expected_result = (
                    "installed" if outcome == "commit" else "partial" if outcome == "partial" else "cancelled"
                )
                self.assertEqual(result.read_text(), expected_result)
                persistent = json.loads((target / ".msinsight-update-state.json").read_bytes())
                self.assertEqual(
                    persistent["phase"],
                    "installed" if outcome == "commit" else "needsRepair" if outcome == "partial" else "failed",
                )
            finally:
                if not parent.stdin.closed:
                    parent.stdin.close()
                parent.wait(timeout=5)
                if backend:
                    if not backend.stdin.closed:
                        backend.stdin.close()
                    backend.wait(timeout=5)
                if worker.poll() is None:
                    Path(str(commit) + ".abort").write_text("abort")
                    worker.wait(timeout=8)

    def test_process_conflict_blocks_before_ready_without_replacing_files(self):
        self.run_worker("busy")

    def test_waits_for_explicit_commit_and_parent_exit_then_preserves_user_data(self):
        self.run_worker("commit")

    def test_rejects_original_archive_replacement_before_readiness(self):
        self.run_worker("reject")

    def test_ignores_forged_user_payload_and_reextracts_authenticated_archive(self):
        self.run_worker("commit", tamper_payload=True)

    def test_copy_failure_leaves_a_persistent_repair_record_and_does_not_restart(self):
        self.run_worker("partial")

    def test_abort_never_replaces_program_files(self):
        self.run_worker("abort")

    def test_parent_exit_without_commit_never_installs(self):
        self.run_worker("none")

    def test_owned_backend_exit_is_required_without_sending_it_a_signal(self):
        self.run_worker("commit", wait_backend=True)

    def test_worker_allows_internal_symlinks_and_rejects_escaping_symlinks(self):
        source = (SOURCE / "installer_unix_worker.sh").read_text(encoding="utf-8")
        prefix = source.split("# LOCK_BOUNDARY")[0]
        test_script = prefix + '\nmkdir -p "$state"; exit 0'
        with tempfile.TemporaryDirectory(prefix="insight-worker-symlink-") as directory:
            root = Path(directory)
            target = root / "target"
            target.mkdir()
            (target / "MindStudio-Insight").write_text("old")
            (target / "resources/sub dir").mkdir(parents=True)
            (target / "resources/internal_file").write_text("ok")
            (target / "resources/sub dir/link_ok").symlink_to(target / "resources/internal_file")

            commit = root / "task.commit"
            commit.write_text("pending")
            state = root / "state"

            outside = root / "outside_file"
            outside.write_text("leak")
            (target / "resources/sub dir/link_bad").symlink_to(outside)
            command = [
                "/bin/sh",
                "-c",
                test_script,
                "worker",
                "linux",
                str(target),
                str(root / "payload"),
                str(commit),
                str(os.getpid()),
                str(state),
                "symlink-task",
                "0",
                "",
                "",
                "",
                "",
                "",
                "control_dummy",
            ]
            res = subprocess.run(command, capture_output=True, timeout=5, check=False)
            self.assertEqual(res.returncode, 1)
            self.assertEqual((state / "result").read_text(encoding="utf-8"), "failed")
            shutil.rmtree(state)

            (target / "resources/sub dir/link_bad").unlink()
            res2 = subprocess.run(command, capture_output=True, timeout=5, check=False)
            self.assertEqual(res2.returncode, 0, res2.stderr)
            self.assertTrue(state.exists())

    def test_worker_refuses_an_existing_or_symlinked_state_directory(self):
        with tempfile.TemporaryDirectory(prefix="insight-state-test-") as directory:
            root = Path(directory)
            victim = root / "victim"
            victim.mkdir()
            sentinel = victim / "result"
            sentinel.write_text("unchanged")
            state = root / "state"
            state.symlink_to(victim, target_is_directory=True)
            result = subprocess.run(
                [
                    "/bin/sh",
                    str(SOURCE / "installer_unix_worker.sh"),
                    "linux",
                    str(root),
                    str(root),
                    str(root / "task.commit"),
                    str(os.getpid()),
                    str(state),
                    "update-state",
                    "0",
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=5,
                check=False,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(sentinel.read_text(), "unchanged")


@unittest.skipUnless(sys.platform.startswith("linux"), "POSIX lock/state fixtures")
class UnixControlTests(unittest.TestCase):
    @unittest.skipUnless(
        os.environ.get("MSINSIGHT_TEST_REPAIR_EXECUTABLE"), "Requires a source-built native CLI fixture"
    )
    def test_withdrawn_repair_entry_rejects_without_mutating_installation_records(self):
        with tempfile.TemporaryDirectory(prefix="insight-repair-cli-") as directory:
            root = Path(directory)
            application = root / "MindStudio-Insight"
            shutil.copy2(os.environ["MSINSIGHT_TEST_REPAIR_EXECUTABLE"], application)
            product = subprocess.run(
                [str(application), "--msinsight-product-info"], capture_output=True, text=True, timeout=15, check=False
            )
            self.assertEqual(product.returncode, 0, product.stderr)
            self.assertEqual(json.loads(product.stdout)["os"], "linux")
            _, state = CONTROL.paths("linux", root)
            state.write_bytes(b"unfinished evidence")
            marker = Path(str(state) + ".managed")
            marker.write_bytes(b"existing enrollment")
            for extra in [(), ("extra",)]:
                with self.subTest(arguments=extra):
                    result = subprocess.run(
                        [str(application), "--msinsight-verify-repair", *extra],
                        capture_output=True,
                        text=True,
                        timeout=15,
                        check=False,
                    )
                    self.assertEqual(result.returncode, 1)
                    self.assertEqual(state.read_bytes(), b"unfinished evidence")
                    self.assertEqual(marker.read_bytes(), b"existing enrollment")

    def test_enrolled_installation_cannot_lose_its_record_and_start_a_new_transaction(self):
        with tempfile.TemporaryDirectory(prefix="insight-enrollment-") as directory:
            root = Path(directory)
            CONTROL.write_state("linux", root, "old", "1.0.0", "installed")
            record = root / ".msinsight-update-state.json"
            marker = Path(str(record) + ".managed")
            self.assertTrue(marker.is_file())
            self.assertEqual(marker.read_text(encoding="utf-8"), "msinsight-update-managed-v1\n")
            record.unlink()
            with self.assertRaisesRegex(ValueError, "installation_repair"):
                CONTROL.run_locked("linux", root, root / "state", "new", ["/bin/sh", "-c", "exit 0"])
            self.assertTrue(marker.is_file())

    def test_two_executors_cannot_hold_the_same_installation_lock(self):
        with tempfile.TemporaryDirectory(prefix="insight-lock-") as directory:
            root = Path(directory)
            args = control_command(root, root / "first-state", "first", "printf ready; read signal")
            first = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            try:
                self.assertTrue(select.select([first.stdout], [], [], 5)[0])
                self.assertEqual(first.stdout.read(5), b"ready")
                second_args = args.copy()
                second_args[8], second_args[9] = str(root / "second-state"), "second"
                second = subprocess.run(second_args, capture_output=True, timeout=5, check=False)
                self.assertNotEqual(second.returncode, 0)
                self.assertEqual((root / "second-state/result").read_text(), "busy")
                first.stdin.write(b"done\n")
                first.stdin.close()
                first.wait(timeout=5)
            finally:
                if not first.stdin.closed:
                    first.stdin.close()
                first.wait(timeout=5)
                first.stdout.close()

    def test_unix_control_allows_needs_repair_recovery(self):
        with tempfile.TemporaryDirectory(prefix="insight-needs-repair-") as directory:
            root = Path(directory)
            CONTROL.write_state("linux", root, "old", "0.0.2", "needsRepair")
            command = control_command(root, root / "state", "new", "exit 0")
            result = subprocess.run(command, capture_output=True, timeout=5, check=False)
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_dead_executor_releases_lock_but_an_installing_record_still_requires_repair(self):
        with tempfile.TemporaryDirectory(prefix="insight-interrupted-") as directory:
            root = Path(directory)
            interrupted = control_command(root, root / "old-state", "old", "printf ready; read signal")
            child = subprocess.Popen(interrupted, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            try:
                self.assertTrue(select.select([child.stdout], [], [], 5)[0])
                self.assertEqual(child.stdout.read(5), b"ready")
                CONTROL.write_state("linux", root, "old", "0.0.2", "installing")
            finally:
                # End only the inert fixture executor without its normal finish path.
                child.stdin.close()
                child.wait(timeout=5)
                child.stdout.close()
            command = control_command(root, root / "state", "new", "exit 0")
            result = subprocess.run(command, capture_output=True, timeout=5, check=False)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual((root / "state/result").read_text(), "repair")
            self.assertEqual(json.loads((root / ".msinsight-update-state.json").read_bytes())["phase"], "installing")

    def test_linked_lock_cannot_modify_an_unrelated_file(self):
        with tempfile.TemporaryDirectory(prefix="insight-linked-lock-") as directory:
            root = Path(directory)
            victim = root / "keep"
            victim.write_text("unchanged")
            (root / ".msinsight-update.lock").symlink_to(victim)
            command = control_command(root, root / "state", "new", "exit 0")
            result = subprocess.run(command, capture_output=True, timeout=5, check=False)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(victim.read_text(), "unchanged")

    def test_elevated_worker_preserves_positional_arguments_without_clobbering_at(self):
        source = (SOURCE / "installer_unix_worker.sh").read_text(encoding="utf-8")
        prefix = source.split("# LOCK_BOUNDARY")[0]
        test_script = prefix + '\necho "ARGS: $#"'
        with tempfile.TemporaryDirectory(prefix="insight-elevated-args-") as root_dir:
            root = Path(root_dir)
            target = root / "target"
            target.mkdir()
            (target / "MindStudio-Insight").write_bytes(b"bin")
            (target / "resources").mkdir()
            commit = root / "commit"
            commit.write_text("pending", encoding="utf-8")
            state = Path("/var/tmp/msinsight-state-test-elevated")
            state.mkdir(exist_ok=True)
            try:
                args = [
                    "linux",
                    str(target),
                    "/payload",
                    str(commit),
                    "100",
                    str(state),
                    "test-elevated",
                    "200",
                    "res",
                    "inst",
                    "meta",
                    "1.0",
                    "x86_64",
                    "ctrl",
                ]
                cmd = ["/bin/sh", "-c", test_script, "msinsight-lock", *args]
                res = subprocess.run(cmd, capture_output=True, text=True, timeout=5, check=False)
                self.assertEqual(res.returncode, 0, res.stderr)
                self.assertEqual(res.stdout.strip(), "ARGS: 14")
            finally:
                if state.exists():
                    shutil.rmtree(state, ignore_errors=True)

    def test_mac_control_files_do_not_move_with_the_app_bundle(self):
        lock, state = CONTROL.paths("macos", Path("/Applications/Insight.app"))
        self.assertEqual(str(lock), "/Applications/.Insight.app.msinsight-update.lock")
        self.assertEqual(str(state), "/Applications/.Insight.app.msinsight-update-state.json")


if __name__ == "__main__":
    unittest.main()
