#!/usr/bin/env python
# -*- coding: UTF-8 -*-

"""
-------------------------------------------------------------------------
This file is part of the MindStudio project.
Copyright (c) 2025 Huawei Technologies Co.,Ltd.

MindStudio is licensed under Mulan PSL v2.
You can use this software according to the terms and conditions of the Mulan PSL v2.
You may obtain a copy of Mulan PSL v2 at:

         http://license.coscl.org.cn/MulanPSL2

THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
See the Mulan PSL v2 for more details.
-------------------------------------------------------------------------
"""

# This legacy entry point coordinates all platform packaging stages in one module.
# Splitting the orchestrator is outside the runtime fix; keep all functional checks.
# pylint: disable=too-many-lines

import argparse
import hashlib
import json
import logging
import multiprocessing
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from functools import partial
from pathlib import Path
from typing import List
from node_runtime import stage_node_runtime
from windows_update_worker import render_installer, product_version
from sign_windows import (
    signing_enabled,
    sign_many,
    sign_and_verify,
    print_sha256,
    sha256sum,
)


from rag_development import (
    DevelopmentVersion,
    VersionFileTransaction,
    capture_source_snapshot,
    preflight_rag_inputs,
    select_exact_installer,
    validate_rag_arguments,
    write_installer_evidence,
    write_internal_metadata,
)

PROJECT_PATH = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))


class Const:
    DEFAULT_BUILD_VERSION = '26.0.0'
    WINDOWS_OS = 'Windows'
    MAC_OS = 'Darwin'
    LINUX_OS = 'Linux'
    OUT_DIR = 'out'
    PRODUCT_DIR = 'product'
    FRAMEWORK_DIR = 'framework'
    MODULES_DIR = 'modules'
    SERVER_DIR = 'server'
    insight_web_agent_DIR = 'insight_web_agent'
    SCRIPT_DIR = 'scripts'
    BUILD_DIR = 'build'
    SRC_DIR = 'src'
    MANIFEST_DIR = 'manifest'
    DEPENDENCY_DIR = 'dependency'
    CONFIG_INI = 'config.ini'
    JUPYTERLAB_PLUGINS_DIR = os.path.join('plugins', 'jupyterlab')
    PLATFORM_DIR = os.path.join(PROJECT_PATH, 'platform')
    PLATFORM_PREVIEW_DIR = os.path.join(PLATFORM_DIR, 'preview')
    PLATFORM_TARGET_DIR = os.path.join(PLATFORM_DIR, 'target')
    ASCEND_INSIGHT_PREFIX = 'MindStudio-Insight'
    ASCEND_INSIGHT = 'MindStudio_Insight'
    BIN_SUFFIX = '.exe' if platform.system() == WINDOWS_OS else ''
    PRODUCT_FORMAT = {
        # Windows NSI安装程序
        WINDOWS_OS: '.exe',
        # MacOS下的app dmg安装包
        MAC_OS: '.dmg',
        # Linux下压缩文件
        LINUX_OS: '.zip',
    }
    PACKAGE_SUFFIX = PRODUCT_FORMAT.get(platform.system(), '.zip')
    MAC_OS_APPNAME = 'MindStudioInsight.app'
    PYTHON = 'python' if platform.system() == WINDOWS_OS else 'python3'
    PNPM = 'pnpm.cmd' if platform.system() == WINDOWS_OS else 'pnpm'
    CARGO = 'cargo.exe' if platform.system() == WINDOWS_OS else 'cargo'
    GRADLE = 'gradle.bat' if platform.system() == WINDOWS_OS else 'gradle'
    GRADLEW = 'gradlew.bat' if platform.system() == WINDOWS_OS else 'gradlew'
    JUPYTER = 'jupyter'
    NODE = 'node.exe' if platform.system() == WINDOWS_OS else 'node'
    PIP = 'pip' if platform.system() == WINDOWS_OS else 'pip3'
    PLUGINS_VERSION_PLACEHOLDER = '{plugins_version}'
    PLUGINS_NUMERIC_VERSION_PLACEHOLDER = '{plugins_numeric_version}'
    RAG_PACKAGE_ENV = 'MSINSIGHT_RAG_PACKAGE'
    RAG_PACKAGE_SHA256_ENV = 'MSINSIGHT_RAG_PACKAGE_SHA256'
    RAG_MODEL_DIR_ENV = 'MSINSIGHT_RAG_MODEL_DIR'
    RAG_MODE_ENV = 'MSINSIGHT_RAG_MODE'
    RAG_BUILD_MODE_ENV = 'MSINSIGHT_RAG_BUILD_MODE'
    RAG_TARGET_PLATFORM_ENV = 'MSINSIGHT_RAG_TARGET_PLATFORM'
    RAG_TARGET_ARCH_ENV = 'MSINSIGHT_RAG_TARGET_ARCH'
    RAG_TARGET_LIBC_ENV = 'MSINSIGHT_RAG_TARGET_LIBC'
    # 证书设置为“-”代表缺省临时签名，需要使用签名证书时通过环境变量INSIGHT_APP_SIGN指定签名证书名或证书id
    MAC_SIGNATURE_CERTIFICATE_ID = "-"


class BuildContext:
    def __init__(
        self, build_version: str, whl_version: str, os_tag: str, rag=None, rag_build_online=False, *, debug=False
    ):
        self.build_version = build_version
        self.whl_version = whl_version
        self.os_tag = os_tag
        self.debug = debug
        self.rag = rag
        self.rag_build_online = rag_build_online
        self.rag_facts = None
        self.source_snapshot = None

    @property
    def offline(self):
        """Local-dependency policy for selected stages, not a whole-build network ban."""
        return self.rag is not None and not self.rag_build_online


def init():
    clean()
    os.makedirs(os.path.join(PROJECT_PATH, Const.OUT_DIR), exist_ok=True)
    os.makedirs(os.path.join(PROJECT_PATH, Const.PRODUCT_DIR), exist_ok=True)


def _remove_build_entry(path):
    if os.path.isdir(path):
        shutil.rmtree(path)
    else:
        os.remove(path)


def clean():
    out = os.path.join(PROJECT_PATH, Const.OUT_DIR)
    if os.path.exists(out):
        preserve = os.path.join(out, 'rag', 'dev-integration')
        for entry in os.listdir(out):
            target = os.path.join(out, entry)
            if entry == 'rag' and os.path.isdir(preserve):
                for rag_entry in os.listdir(target):
                    rag_target = os.path.join(target, rag_entry)
                    if rag_entry != 'dev-integration':
                        _remove_build_entry(rag_target)
                continue
            _remove_build_entry(target)
    ascend_insight = os.path.join(PROJECT_PATH, Const.PRODUCT_DIR)
    if os.path.exists(ascend_insight):
        shutil.rmtree(ascend_insight)
    framework_dist = os.path.join(PROJECT_PATH, Const.MODULES_DIR, Const.FRAMEWORK_DIR, 'build')
    if os.path.exists(framework_dist):
        shutil.rmtree(framework_dist)
    modules = [
        'cluster',
        'memory',
        'timeline',
        'compute',
        'jupyter',
        'operator',
        'lib',
        'statistic',
        'memscope',
        'memsnapshot',
        'reinforcement-learning',
        'memory-on-chip',
        'insight_web_agent',
    ]
    for module in modules:
        build_dir = os.path.join(PROJECT_PATH, Const.MODULES_DIR, module, Const.BUILD_DIR)
        if os.path.exists(build_dir):
            shutil.rmtree(build_dir)


# 后台下载npm和cargo依赖，与server并行执行，以缩短构建时间
def download_dependency_background() -> bool:
    modules_dir = os.path.join(PROJECT_PATH, Const.MODULES_DIR)
    build_modules = [Const.PNPM, 'install', '--force']
    platform_dir = os.path.join(PROJECT_PATH, Const.PLATFORM_DIR)
    build_platform = [Const.CARGO, 'fetch']
    if platform.system() == Const.LINUX_OS:
        build_platform.extend(['--manifest-path', os.path.join(platform_dir, 'linux', 'Cargo.toml')])
    try:
        with subprocess.Popen(build_modules, cwd=modules_dir, stdout=subprocess.PIPE):
            logging.info('[download dependency]Start to download dependency for modules in background.')
        with subprocess.Popen(build_platform, cwd=platform_dir, stdout=subprocess.PIPE):
            logging.info('[download dependency]Start to download dependency for platform in background.')
        return True
    except Exception as e:
        logging.error('[download dependency] Failed to start to download dependency in background. %s.', e)
        return False


def traverse_folder_and_chmod(path, dir_mode, file_mode):
    os.chmod(path, dir_mode)
    for root, dirs, files in os.walk(path):
        for one in files:
            os.chmod(os.path.join(root, one), file_mode)
        os.chmod(root, dir_mode)


def build_server(jobs=None):
    logging.info(
        'Server dependency policy follows 26.3.0: Windows SQLite uses local source/cache with download fallback; '
        'packaged Python dependencies may be installed. This is not a strictly offline build.'
    )
    output_path = os.path.join(PROJECT_PATH, Const.SERVER_DIR, 'output')
    if os.path.exists(output_path):
        shutil.rmtree(output_path)
    os.mkdir(output_path)

    build_path = os.path.join(PROJECT_PATH, Const.SERVER_DIR, Const.BUILD_DIR)
    # 开源软件预处理，只要是生成sqlite的源码
    preprocess_command = [Const.PYTHON, 'preprocess_third_party.py']
    result = exec_command(preprocess_command, build_path, Const.SERVER_DIR)
    if result != 0:
        return 1
    # 编译代码
    server_command = [Const.PYTHON, 'build.py', 'build']
    if jobs is not None:
        server_command.extend(['--jobs', str(jobs)])
    result = exec_command(server_command, build_path, Const.SERVER_DIR)
    if result != 0:
        return 1
    # 归一化构建产物目录，方便后续其他组件拷贝
    for tmp in os.listdir(output_path):
        tmp_path = os.path.join(output_path, Const.BUILD_DIR, Const.SERVER_DIR)
        os.makedirs(tmp_path)
        bin_path = os.path.join(output_path, tmp, 'bin')
        for file in os.listdir(bin_path):
            if os.path.isdir(os.path.join(bin_path, file)):
                shutil.copytree(os.path.join(bin_path, file), os.path.join(tmp_path, file))
                continue
            if file.endswith('.a'):  # 跳过.a文件
                continue
            shutil.copyfile(os.path.join(bin_path, file), os.path.join(tmp_path, file))
    return 0


def build_frontend(allow_dependency_install=True, *, debug=False):
    if allow_dependency_install:
        os.putenv('npm_config_strict_ssl', 'false')
        os.putenv('npm_config_registry', 'https://registry.npmmirror.com/')
    os.putenv('DISABLE_ESLINT_PLUGIN', 'true')

    module_name = 'frontend'
    module_build_path = os.path.join(PROJECT_PATH, Const.MODULES_DIR, Const.BUILD_DIR)
    module_command = [Const.PYTHON, 'build.py']
    if debug:
        module_command.append('--debug')
    if not allow_dependency_install:
        module_command.append('--no-install')
    result = exec_command(module_command, module_build_path, module_name)
    if result != 0:
        return 1

    framework_path = os.path.join(PROJECT_PATH, Const.MODULES_DIR, Const.FRAMEWORK_DIR)
    if allow_dependency_install:
        result = exec_command([Const.PNPM, 'install'], framework_path, module_name)
        if result != 0:
            return 1

    result = exec_command([Const.PNPM, 'build'], framework_path, module_name)
    if result != 0:
        return 1

    return 0


def build_server_low_memory():
    return build_server(jobs=2)


def build_frontend_offline():
    return build_frontend(allow_dependency_install=False)


def build_acp_node_service(context=None):
    module_name = 'acp_node_service'
    acp_module_path = os.path.join(PROJECT_PATH, Const.MODULES_DIR, Const.insight_web_agent_DIR)
    command = [Const.PNPM, 'server:build:debug' if getattr(context, 'debug', False) else 'server:build']
    result = exec_command(command, acp_module_path, module_name, env=rag_subprocess_environment(context))
    if result != 0:
        return 1

    source_path = os.path.join(acp_module_path, 'dist-server')
    target_path = os.path.join(
        PROJECT_PATH, Const.SERVER_DIR, 'output', Const.BUILD_DIR, Const.SERVER_DIR, Const.insight_web_agent_DIR
    )
    if os.path.exists(target_path):
        shutil.rmtree(target_path)
    shutil.copytree(source_path, target_path)
    archive_dir = os.environ.get('MSINSIGHT_NODE_ARCHIVE_DIR', os.path.join(PROJECT_PATH, '.cache', 'node-runtime'))
    try:
        stage_node_runtime(
            target_path,
            archive_dir,
            offline=context.offline if context is not None else False,
            env=rag_subprocess_environment(context),
        )
        # Only development bundles use PATH. Product packages require their own runtime.
        shutil.copyfile(
            os.path.join(acp_module_path, 'scripts', 'mindstudio-insight-rag.cmd'),
            os.path.join(target_path, 'mindstudio-insight-rag.cmd'),
        )
    except (OSError, ValueError, shutil.Error) as error:
        logging.error('[%s]Failed to bundle Node.js runtime: %s', module_name, error)
        return 1
    logging.info('[%s]Copied ACP node service to %s', module_name, target_path)
    return 0


def set_npm_config():
    os.putenv('npm_config_strict_ssl', 'false')
    os.putenv('npm_config_registry', 'https://registry.npmmirror.com/')


def update_jupyterlab_plugin_version(jupyterlab_version, plugin_path):
    package_json_path = os.path.join(plugin_path, 'package.json')
    if not os.path.exists(package_json_path):
        return 1

    with open(package_json_path, 'r', encoding='utf-8') as file:
        try:
            package_data = json.load(file)
        except json.JSONDecodeError:
            return 1

    package_data['version'] = jupyterlab_version

    with open(package_json_path, 'w', encoding='utf-8') as file:
        try:
            json.dump(package_data, file, indent=2)
        except json.JSONDecodeError:
            return 1
    return 0


def get_os_platform():
    os_system = platform.system().lower()
    os_machine = platform.machine().lower()
    if 'windows' in os_system:
        return 'win_' + os_machine
    return os_system + '_' + os_machine


def get_os_tag():
    os_info = platform.platform()
    if os_info.find(Const.WINDOWS_OS) > -1:
        return 'win'
    framework = 'x86_64' if os_info.find('x86_64') > -1 else 'aarch64'
    if os_info.find('mac') > -1:
        return 'macos_' + framework
    return 'linux_' + framework


def get_package_name(version: str, os_tag: str):
    return f"{Const.ASCEND_INSIGHT_PREFIX}_{version}_{os_tag}{Const.PACKAGE_SUFFIX}"


def product_output(debug):
    root = Path(PROJECT_PATH) / Const.OUT_DIR
    return root / 'debug' if debug else root


def build_jupyterlab(jupyterlab_version, os_name, allow_dependency_install=True, debug=False):
    # 设置环境变量暂时不构建jupyterlab
    if os.getenv('BUILD_JUPYTERLAB', '').lower() != 'true':
        logging.info('The JupyterLab extension is not compiled because BUILD_JUPYTERLAB is not set.')
        return 0
    plugin_path = os.path.join(PROJECT_PATH, Const.JUPYTERLAB_PLUGINS_DIR)
    result = prepare_jupyterlab_build_dependencies(plugin_path, allow_dependency_install)
    if result != 0:
        return 1

    # 设置npm代理
    set_npm_config()

    # 拷贝前后端资源
    copy_resource_in_jupyterlab(plugin_path)

    # 修改jupyterlab中package.json版本
    result = update_jupyterlab_plugin_version(jupyterlab_version, plugin_path)
    if result != 0:
        return 1

    # 1. 清理jupyterlab环境
    result = exec_command([Const.JUPYTER, 'lab', 'clean'], plugin_path, 'jupyterlab_plugin')
    if result != 0:
        return 1
    # 2. 构建whl包
    setup_path, output_path = 'setup.py', 'output'
    result = exec_command(
        [Const.PYTHON, setup_path, 'bdist_wheel', '--plat-name=' + get_os_platform(), '--dist-dir', output_path],
        plugin_path,
        'jupyterlab_plugin',
    )
    if result != 0:
        return 1

    # 3. 此处暂时需要构建两次
    setup_path, output_path = 'setup.py', 'output'
    result = exec_command(
        [Const.PYTHON, setup_path, 'bdist_wheel', '--plat-name=' + get_os_platform(), '--dist-dir', output_path],
        plugin_path,
        'jupyterlab_plugin',
    )
    if result != 0:
        return 1

    # copy jupyterlab plugin to out directory
    plugin_name = 'mindstudio_insight_jupyterlab-' + jupyterlab_version + '-py3-none-' + get_os_platform() + '.whl'
    dst_file = os.path.join(product_output(debug), plugin_name)
    whl_source_path = os.path.join(plugin_path, 'output')
    for file in os.listdir(whl_source_path):
        if file.endswith('.whl'):
            shutil.copy(os.path.join(whl_source_path, file), dst_file)

    return 0


def prepare_jupyterlab_build_dependencies(plugin_path, allow_dependency_install):
    if not allow_dependency_install:
        logging.info('JupyterLab offline build uses the pre-provisioned Python environment.')
        return exec_command(
            [Const.PYTHON, '-c', 'import jupyter_packaging, jupyterlab, setuptools, wheel'],
            plugin_path,
            'jupyterlab_plugin',
        )
    requirements_path = os.path.join(plugin_path, 'requirements.txt')
    return exec_command(
        [
            Const.PIP,
            'install',
            '--retries',
            '5',
            '--timeout',
            '120',
            '-i',
            os.environ.get('PIP_INDEX_URL', 'https://pypi.org/simple'),
            '-r',
            requirements_path,
        ],
        plugin_path,
        'jupyterlab_plugin',
    )


def assemble_profiler_runtime(profiler_path):
    shutil.copytree(
        os.path.join(PROJECT_PATH, Const.MODULES_DIR, Const.FRAMEWORK_DIR, 'build'),
        os.path.join(profiler_path, 'frontend'),
    )
    shutil.copytree(
        os.path.join(PROJECT_PATH, Const.SERVER_DIR, 'output', 'build', 'server'), os.path.join(profiler_path, 'server')
    )
    shutil.copyfile(
        os.path.join(PROJECT_PATH, "build", "plugin_install.py"), os.path.join(profiler_path, "plugin_install.py")
    )
    shutil.copytree(os.path.join(PROJECT_PATH, Const.SCRIPT_DIR), os.path.join(profiler_path, Const.SCRIPT_DIR))


def copy_resource_in_jupyterlab(plugin_path):
    # 拷贝前后端资源
    jupyterlab_path = 'mindstudio_insight_jupyterlab'
    resources_dir = 'resources'
    resources_path = os.path.join(plugin_path, jupyterlab_path, resources_dir)
    if not os.path.exists(resources_path):
        os.makedirs(resources_path, 0o750)
    profiler_path = os.path.join(resources_path, "profiler")
    if not os.path.exists(profiler_path):
        os.makedirs(profiler_path, 0o750)
    assemble_profiler_runtime(profiler_path)


def seed_default_workspace_skills(preview_dir: str) -> int:
    """Pre-seed the default agent workspace with the merged product skills.

    The shipped install tree carries exactly one copy per skill name (Bundle
    records win); first-start sync replays the same bytes idempotently.
    """
    source = os.path.join(preview_dir, 'resources', 'profiler', 'server', 'insight_web_agent', 'skills')
    target = os.path.join(preview_dir, '.mindstudio_insight', 'agent-workspace', '.agents', 'skills')
    if not os.path.isdir(source):
        logging.error('Product skills source is absent: %s', source)
        return 1
    if os.path.exists(target):
        shutil.rmtree(target)
    shutil.copytree(source, target)
    names = sorted(entry for entry in os.listdir(target) if os.path.isdir(os.path.join(target, entry)))
    logging.info('Seeded default workspace skills: count=%d', len(names))
    return 0


def build_package(version, os_name, offline=False, debug=False):
    os.putenv('CARGO_REGISTRY', 'https://mirrors.tuna.tsinghua.edu.cn/git/crates.io-index')
    if os.getenv('BEPHOME') is not None:  # 规避目前cargo不能跑bep问题
        os.putenv('LD_PRELOAD', '')

    preview_dir = Const.PLATFORM_PREVIEW_DIR
    target_dir = Const.PLATFORM_TARGET_DIR
    os.putenv('CARGO_TARGET_DIR', target_dir)

    # 清理构建缓存
    resource_dir = 'resources'
    build_cache_paths = [preview_dir, target_dir]
    for tmp_path in build_cache_paths:
        if os.path.exists(tmp_path):
            traverse_folder_and_chmod(tmp_path, 0o750, 0o750)
            shutil.rmtree(tmp_path)
        os.makedirs(tmp_path, exist_ok=True)
    # 拷贝前后端文件
    shutil.copytree(os.path.join(Const.PLATFORM_DIR, resource_dir), os.path.join(preview_dir, resource_dir))
    profiler_path = os.path.join(preview_dir, resource_dir, 'profiler')
    os.mkdir(profiler_path, 0o750)
    assemble_profiler_runtime(profiler_path)
    write_unix_update_identity(preview_dir, version, os_name)
    if seed_default_workspace_skills(preview_dir) != 0:
        return 1
    # 在macos下使用cargo bundle --release直接构建为app
    if platform.system() == Const.MAC_OS:
        cmd_list = [Const.CARGO, 'bundle', '--release']
        set_mac_app_signature_certificate_id()
    elif platform.system() == Const.LINUX_OS:
        # Enable updates for shipped desktops without changing Linux Debug/Web defaults.
        cmd_list = [
            Const.CARGO,
            'build',
            '--release',
            '--manifest-path',
            os.path.join(Const.PLATFORM_DIR, 'linux', 'Cargo.toml'),
            '--features',
            'desktop-updater',
        ]
    else:
        cmd_list = [Const.CARGO, 'build', '--release']
    if offline:
        # --offline is a Cargo option, not a cargo-bundle subcommand option.
        cmd_list.insert(1, '--offline')
    package_name = Const.ASCEND_INSIGHT_PREFIX + '_' + version + '_' + os_name + Const.PACKAGE_SUFFIX

    result = exec_command(cmd_list, Const.PLATFORM_DIR, 'bin_package')
    if result != 0:
        return 1
    return zip_package(profiler_path, package_name, preview_dir, target_dir, debug)


file_names = {
    (Const.WINDOWS_OS, 'bin'): 'MindStudioInsight.exe',
    (Const.WINDOWS_OS, 'target'): 'MindStudio-Insight.exe',
    (Const.MAC_OS, 'target'): 'MindStudio Insight',
}


def package_win(dst_file: str, preview_dir: str) -> bool:
    """
        Windows版本打包，输出件为单一的MindStudio-Insight_{版本}_win.exe
    :param dst_file: 目标文件
    :return: 是否成功
    """
    shutil.copytree(os.path.join(Const.PLATFORM_DIR, 'config'), os.path.join(preview_dir, 'config'))  # 仅Windows需要
    bundle_path = os.path.join(Const.PLATFORM_DIR, 'bundle')
    shutil.copyfile(os.path.join(bundle_path, 'installer.nsi'), os.path.join(preview_dir, 'installer.nsi'))
    version = os.path.basename(dst_file)[len(Const.ASCEND_INSIGHT_PREFIX) + 1 : -len('_win.exe')]
    client = json.loads(
        (Path(PROJECT_PATH) / Const.MODULES_DIR / Const.FRAMEWORK_DIR / Const.SRC_DIR / 'version_info.json').read_text(
            encoding='utf-8'
        )
    )
    if client.get('version') != version or product_version(Path(preview_dir) / 'MindStudio-Insight.exe') != version:
        raise ValueError('Windows payload product version does not match this build')
    installer_source = Path(preview_dir) / 'installer.nsi'
    rendered = render_installer(
        Path(preview_dir),
        version,
        installer_source.read_text(encoding='utf-8'),
    )
    installer_source.write_text(rendered, encoding='utf-8')
    NSIS_PATH = os.getenv('NSIS_PATH', 'C:\\Program Files (x86)\\NSIS')
    nsis_cmd = os.path.join(NSIS_PATH, 'bin', 'makensis.exe')
    result = exec_command(
        [nsis_cmd, os.path.join('preview', 'installer.nsi')], os.path.dirname(preview_dir), 'bin_package'
    )
    if result != 0:
        return False

    try:
        source = select_exact_installer(
            Path(preview_dir),
            os.path.basename(dst_file)[len(Const.ASCEND_INSIGHT_PREFIX) + 1 : -len('_win.exe')],
            'win',
        )
    except (FileNotFoundError, ValueError):
        return False
    shutil.copyfile(source, dst_file)
    return True


def collect_inner_exes(preview_dir: str) -> List[Path]:
    preview_path = Path(preview_dir)
    candidates = [
        preview_path / 'MindStudio-Insight.exe',
        preview_path / 'msinsight-updater.exe',
    ]
    resources_path = preview_path / 'resources'

    if resources_path.is_dir():
        candidates.extend(resources_path.rglob('*.exe'))

    result = []
    seen = set()
    for candidate in candidates:
        candidate = candidate.resolve()
        if candidate in seen:
            continue
        seen.add(candidate)
        if candidate.is_file():
            result.append(candidate)
        else:
            logging.info('[%s] Inner exe not found, skip signing: %s', 'sign', candidate)
    return result


def package_linux(dst_file: str, preview_dir: str) -> bool:
    """
        Linux版本打包，输出件为MindStudio-Insight_{版本}_linux_{arch}.zip压缩包
    :param dst_file: 目标文件
    :return: 是否成功
    """
    system = platform.system()
    target_file = file_names.get((system, 'target'), 'MindStudio-Insight')
    insight_bin_file = os.path.join(preview_dir, target_file)
    if not os.path.exists(insight_bin_file):
        logging.error(
            '[%s] %s', 'bin_package_linux', f'Linux packaging failed: executable file {insight_bin_file} not found.'
        )
        return False
    os.chmod(insight_bin_file, 0o550)  # 将ascend_insight二进制赋权为550
    shutil.make_archive(dst_file[:-4], 'zip', preview_dir)
    return True


def write_unix_update_identity(preview_dir: str, version: str, os_tag: str):
    targets = {
        'linux_x86_64': ('linux', 'x86_64'),
        'linux_aarch64': ('linux', 'aarch64'),
        'macos_x86_64': ('macos', 'x86_64'),
        'macos_aarch64': ('macos', 'aarch64'),
    }
    if os_tag not in targets:
        return
    system, arch = targets[os_tag]
    identity = {'productId': 'msinsight', 'version': version, 'os': system, 'arch': arch, 'installerProtocol': 2}
    target = Path(preview_dir) / 'resources' / 'update-package.json'
    if system == 'linux':
        inventory = {}
        preview_root = Path(preview_dir).resolve()
        for path in sorted(target.parent.rglob('*')):
            if path.is_symlink():
                try:
                    resolved = path.resolve(strict=True)
                    if preview_root not in resolved.parents and resolved != preview_root:
                        raise ValueError('Linux package resources must not contain escaping symbolic links')
                except (OSError, RuntimeError):
                    raise ValueError('Linux package resources must not contain broken symbolic links')
                if resolved.is_file() and path != target:
                    inventory[path.relative_to(preview_dir).as_posix()] = sha256sum(resolved).lower()
                continue
            if path.is_file() and path != target:
                inventory[path.relative_to(preview_dir).as_posix()] = sha256sum(path).lower()
        identity['managedResources'] = inventory
    encoded = json.dumps(identity, indent=2) + '\n'
    if len(encoded.encode('utf-8')) > 16 * 1024 * 1024:
        raise ValueError('Update package identity exceeds the supported size')
    target.write_text(encoded, encoding='utf-8')


def stamp_unix_executable(identity_path: Path, executable: Path):
    identity = json.loads(identity_path.read_text(encoding='utf-8'))
    identity['executableSha256'] = sha256sum(executable).lower()
    identity_path.write_text(json.dumps(identity, indent=2) + '\n', encoding='utf-8')


def verify_mac_bundled_python_executable(app_path: str) -> bool:
    """
    打包后校验内置 Python 解释器仍可执行。

    能力中心（capability-center.json 的 darwin 命令）与服务端 PythonUtil 都以绝对路径调用
    <app>/Contents/Resources/python/bin/python3；签名后的最小权限回收曾把该文件置为 0440，
    导致 pt_snap 能力被静默丢弃。这里显式拦住同类回归。
    """
    bundled_python = os.path.join(app_path, 'Contents', 'Resources', 'python', 'bin', 'python3')
    if not os.path.isfile(bundled_python) or not os.access(bundled_python, os.X_OK):
        logging.error('[%s] Bundled Python interpreter is missing or not executable: %s', 'bin_package', bundled_python)
        return False
    return True


def restore_mac_bundled_python_permissions(resources_dir: str) -> None:
    """
    恢复内置 Python 解释器的可执行位。

    package_mac() 已把解释器从 profiler/server/python 移到 Contents/Resources/python，而签名后的
    最小权限回收会先把整个 Resources 置为 0440、只把 profiler/server 子树恢复为 0550。能力中心
    （capability-center.json 的 darwin 命令）与服务端 PythonUtil 都以绝对路径调用该解释器，缺少
    执行位会让 pt_snap 能力被静默丢弃、集群分析无法运行。
    """
    bundled_python_bin_dir = os.path.join(resources_dir, 'python', 'bin')
    if os.path.isdir(bundled_python_bin_dir):
        traverse_folder_and_chmod(bundled_python_bin_dir, 0o750, 0o550)


def verify_mac_bundled_python_runtime(app_path: str) -> bool:
    """Exercise the packaged server's production Python resolver after signing and chmod.

    The desktop launcher exports DYLD_LIBRARY_PATH pointing at the bundled server directory before spawning
    profiler_server, so the probe must provide the same dynamic library search path.
    """
    resources = os.path.abspath(os.path.join(app_path, 'Contents', 'Resources'))
    server_dir = os.path.join(resources, 'profiler', 'server')
    server = os.path.join(server_dir, 'profiler_server')
    environment = os.environ.copy()
    inherited_library_path = environment.get('DYLD_LIBRARY_PATH')
    environment['DYLD_LIBRARY_PATH'] = (
        server_dir if not inherited_library_path else os.pathsep.join((server_dir, inherited_library_path))
    )
    try:
        # The server logger must never create files inside the signed bundle.
        with tempfile.TemporaryDirectory(prefix='insight-python-check-') as probe_dir:
            result = subprocess.run(
                [server, f'--resourceRoot={resources}', '--checkPython'],
                cwd=probe_dir,
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
                env=environment,
            )
    except (OSError, subprocess.TimeoutExpired) as error:
        logging.error('[bin_package] Bundled Python runtime check failed: %s', error)
        return False
    if result.returncode != 0:
        logging.error(
            '[bin_package] Bundled Python runtime check failed (%s): %s %s',
            result.returncode,
            result.stdout,
            result.stderr,
        )
        return False
    return True


def package_mac(dst_file: str, package_name: str, preview_dir: str, target_dir: str) -> bool:
    system = platform.system()
    bin_file = file_names.get((system, 'bin'), 'MindStudioInsight')
    app_dir = os.path.join(target_dir, 'release', 'bundle', 'osx', Const.MAC_OS_APPNAME)
    app_bin_file_dir = os.path.join(app_dir, 'Contents', 'MacOS')
    app_resources_dir = os.path.join(app_dir, 'Contents', 'Resources')
    preview_app = os.path.join(preview_dir, Const.MAC_OS_APPNAME)
    os.chmod(os.path.join(app_bin_file_dir, bin_file), 0o550)  # 4、app内二进制文件 ascend_insight 550
    shutil.copytree(os.path.join(preview_dir, 'resources'), app_resources_dir, dirs_exist_ok=True)
    python_src_dir = os.path.join(app_resources_dir, 'profiler', 'server', 'python')
    python_dst_dir = os.path.join(app_resources_dir, 'python')
    if os.path.exists(python_dst_dir):
        shutil.rmtree(python_dst_dir)
    shutil.move(python_src_dir, python_dst_dir)
    shutil.move(app_dir, preview_app)
    # 签名app
    if not resign_mac_app(preview_app):
        return False
    if not chmod_mac_app(preview_app, 'aarch64' if 'aarch64' in package_name else 'x86_64'):
        return False
    if not verify_mac_bundled_python_executable(preview_app):
        return False
    if not verify_mac_bundled_python_runtime(preview_app):
        return False
    if not verify_mac_packaged_rag(preview_app):
        return False
    if exec_command(['codesign', '--verify', '--deep', '--strict', preview_app], preview_dir, 'bin_package') != 0:
        return False
    # 通过dmgbuild打包
    if not build_dmg_for_mac_app(dst_file):
        logging.info('[%s] %s', 'bin_package', 'Build dmg for application failed.')
        return False
    # 将dmg文件设置为640
    os.chmod(dst_file, 0o640)
    return True


def build_platform_package(dst_file: str, package_name: str, preview_dir: str, target_dir: str) -> bool:
    system = platform.system()
    if system == Const.WINDOWS_OS:
        result = package_win(dst_file, preview_dir)
        if result and signing_enabled():
            sign_and_verify(dst_file)
            print_sha256(dst_file)
        return result
    if system == Const.MAC_OS:
        return package_mac(dst_file, package_name, preview_dir, target_dir)
    return package_linux(dst_file, preview_dir)


def zip_package(profiler_path, package_name, preview_dir: str, target_dir: str, debug=False):
    system = platform.system()
    bin_file = file_names.get((system, 'bin'), 'MindStudioInsight')
    target_file = file_names.get((system, 'target'), 'MindStudio-Insight')
    # MacOs通过cargo bundle打包后的产物为app, 不拷贝二进制可执行文件
    if not system == Const.MAC_OS:
        shutil.copyfile(os.path.join(target_dir, 'release', bin_file), os.path.join(preview_dir, target_file))
        if system == Const.WINDOWS_OS:
            updater_src = os.path.join(target_dir, 'release', 'msinsight-updater.exe')
            if os.path.isfile(updater_src):
                shutil.copyfile(updater_src, os.path.join(preview_dir, 'msinsight-updater.exe'))
        if system == Const.LINUX_OS:
            stamp_unix_executable(
                Path(preview_dir) / 'resources/update-package.json',
                Path(preview_dir) / target_file,
            )
    # 打包
    dst_file = os.path.join(product_output(debug), package_name)
    # 此时目录preview/下的目录结构
    # MindStudio-Insight        rust底座打包二进制
    # resources                 资源目录
    # -- images                 icns等图片资源
    # -- license                许可证信息
    # -- profiler               前后端文件目录
    # ---- frontend             前端文件夹
    # ---- plugin_install.py    插件安装脚本
    # ---- server               后端文件夹
    # ------ libmsinsight       profiler_server库文件
    # ------ libsqlite          profiler_server库文件
    # ------ profiler_server    后端二进制
    # ------ {cluster_analyze}  可能为源码引入或二进制
    server_dir = os.path.join(profiler_path, Const.SERVER_DIR)
    msprof_analyze_dir = os.path.join(server_dir, "msprof_analyze")
    if system == Const.WINDOWS_OS and signing_enabled():
        sign_many(collect_inner_exes(preview_dir))
    traverse_folder_and_chmod(preview_dir, 0o750, 0o440)
    traverse_folder_and_chmod(server_dir, 0o750, 0o550)
    if not os.path.isdir(msprof_analyze_dir):
        logging.error('msprof_analyze runtime directory not found: %s', msprof_analyze_dir)
        return 1
    traverse_folder_and_chmod(msprof_analyze_dir, 0o750, 0o440)
    return 0 if build_platform_package(dst_file, package_name, preview_dir, target_dir) else 1


def resign_mac_app(preview_app: str):
    resources_dir = os.path.join(preview_app, "Contents/Resources")
    server_dir = os.path.join(resources_dir, "profiler/server")
    msprof_analyze_dir = os.path.join(server_dir, "msprof_analyze")
    # 签名前设置resources权限, 否则无法签名通过
    traverse_folder_and_chmod(resources_dir, 0o750, 0o640)
    # 重签
    if not sign_mac_app(preview_app, Const.MAC_SIGNATURE_CERTIFICATE_ID):
        return False
    logging.info('[%s] %s', 'bin_package', 'MacOS application resigned successfully, start to build dmg')
    # 签名后重新设置resources最小权限
    traverse_folder_and_chmod(resources_dir, 0o750, 0o440)
    traverse_folder_and_chmod(server_dir, 0o750, 0o550)

    restore_mac_bundled_python_permissions(resources_dir)
    if not os.path.isdir(msprof_analyze_dir):
        logging.error('msprof_analyze runtime directory not found: %s', msprof_analyze_dir)
        return False
    traverse_folder_and_chmod(msprof_analyze_dir, 0o750, 0o440)
    return True


def chmod_mac_app(app_path: str, arch: str) -> bool:
    path_list = get_mac_app_structure(app_path, arch)
    if not path_list:
        logging.warning(
            'Failed to get structure of %s, no further permission modification actions will be performed.', app_path
        )
        return False
    # 非递归地将目录设置为750, 文件设置为440
    for path in path_list:
        try:
            os.chmod(path, 0o750 if os.path.isdir(path) else 0o440)
        except Exception as e:
            logging.error('An exception occurred while performing chmod. Path:%s, Error:%s', path, e)
            return False
    return True


def get_mac_app_structure(app_path: str, arch: str) -> list:
    """
    获取mac app捆绑包特定的目录结构
    :param app_path: app路径 如 /tmp/example.app
    :return: 捆绑包内的文件、目录
    """
    app_structure_paths = [app_path]
    contents_dir = os.path.join(app_path, 'Contents')
    macos_dir = os.path.join(contents_dir, 'MacOS')
    resources_dir = os.path.join(contents_dir, 'Resources')
    info_file = os.path.join(contents_dir, 'Info.plist')
    icon_file = os.path.join(resources_dir, 'MindStudioInsight.icns')
    app_structure_paths.extend([contents_dir, macos_dir, resources_dir, info_file, icon_file])
    sign_dir = os.path.join(contents_dir, '_CodeSignature')
    sign_file = os.path.join(sign_dir, 'CodeResources')
    app_structure_paths.extend([sign_dir, sign_file])
    for path in app_structure_paths:
        if not os.path.exists(path):
            logging.warning('%s not found.', path)
            return []
    return app_structure_paths


def sign_mac_app(app_path: str, certificate_id: str = Const.MAC_SIGNATURE_CERTIFICATE_ID) -> bool:
    if not os.path.exists(app_path):
        return False
    logging.info('[%s] Start to sign/resign MacOS application, using certificate %s', 'bin_package', certificate_id)
    for native_path in mac_native_sign_targets(app_path):
        native_command = ["codesign", "--force", "-s", certificate_id, "--timestamp=none", native_path]
        if exec_command(native_command, os.path.dirname(native_path), 'bin_package') != 0:
            logging.error('[%s] Failed to sign nested native runtime: %s', 'bin_package', native_path)
            return False
    if not refresh_mac_native_runtime_manifest(app_path):
        return False
    sign_cmd_list = ["codesign", "--force", "-s", certificate_id, "--timestamp=none", app_path]
    result = exec_command(sign_cmd_list, os.path.dirname(app_path), 'bin_package')
    if result != 0:
        logging.error('[%s] %s', 'bin_package', 'MacOS application signed failed.')
        return False
    verify_command = ["codesign", "--verify", "--deep", "--strict", app_path]
    return exec_command(verify_command, os.path.dirname(app_path), 'bin_package') == 0


def mac_native_sign_targets(app_path: str) -> list:
    native_files = []
    for root, _, files in os.walk(app_path):
        for name in files:
            path = os.path.join(root, name)
            if is_macho_file(path):
                native_files.append(path)
    return sorted(native_files, key=lambda path: (mac_native_sign_priority(path), path))


MACHO_MAGICS = {
    b'\xce\xfa\xed\xfe',
    b'\xcf\xfa\xed\xfe',
    b'\xfe\xed\xfa\xce',
    b'\xfe\xed\xfa\xcf',
    b'\xca\xfe\xba\xbe',
    b'\xbe\xba\xfe\xca',
    b'\xca\xfe\xba\xbf',
    b'\xbf\xba\xfe\xca',
}


def is_macho_file(path: str) -> bool:
    candidate = Path(path)
    if candidate.is_symlink() or not candidate.is_file():
        return False
    try:
        with candidate.open('rb') as stream:
            return stream.read(4) in MACHO_MAGICS
    except OSError:
        return False


def mac_native_sign_priority(path: str) -> int:
    if path.endswith(('.dylib', '.so')):
        return 0
    if path.endswith('.node'):
        return 1
    return 2


def find_mac_rag_bundle_root(app_path: str) -> Path | None:
    # Only the standard bundle location is supported; legacy layouts are not refreshed.
    bundle_root = Path(app_path) / 'Contents' / 'Resources' / 'profiler' / 'server' / 'insight_web_agent'
    manifest = bundle_root / 'rag-runtime' / 'native-runtime-manifest.json'
    if manifest.is_file() and not manifest.is_symlink():
        return bundle_root
    return None


def refresh_mac_native_runtime_manifest(app_path: str) -> bool:
    bundle_root = find_mac_rag_bundle_root(app_path)
    if bundle_root is None:
        return True
    manifest_path = bundle_root / 'rag-runtime' / 'native-runtime-manifest.json'
    temporary = manifest_path.with_name(f'.{manifest_path.name}.tmp')
    try:
        if manifest_path.is_symlink() or not manifest_path.is_file():
            raise ValueError('native runtime manifest is not a regular file')
        manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
        files = manifest.get('files')
        if not isinstance(files, list) or not files:
            raise ValueError('native runtime manifest file closure is invalid')
        resolved_root = bundle_root.resolve()
        for file in files:
            relative_path = file.get('path') if isinstance(file, dict) else None
            if not isinstance(relative_path, str) or not relative_path or '\\' in relative_path:
                raise ValueError('native runtime manifest path is invalid')
            target = (bundle_root / Path(*relative_path.split('/'))).resolve()
            if not target.is_relative_to(resolved_root) or target.is_symlink() or not target.is_file():
                raise ValueError('native runtime manifest path escapes the bundle')
            content = target.read_bytes()
            file['sizeBytes'] = len(content)
            file['sha256'] = hashlib.sha256(content).hexdigest()
        content = (json.dumps(manifest, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
        with temporary.open('xb') as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, manifest_path)
        return True
    except (OSError, ValueError, json.JSONDecodeError) as error:
        temporary.unlink(missing_ok=True)
        logging.error('[%s] Failed to refresh RAG native runtime manifest: %s', 'bin_package', error)
        return False


def verify_mac_packaged_rag(app_path: str) -> bool:
    bundle_root = find_mac_rag_bundle_root(app_path)
    if bundle_root is None:
        return True
    smoke_entry = bundle_root / 'rag-required-smoke.mjs'
    if smoke_entry.is_symlink() or not smoke_entry.is_file():
        logging.error('[%s] Packaged RAG smoke entry is absent.', 'bin_package')
        return False
    node_path = bundle_root / 'runtime' / 'node'
    if node_path.is_symlink() or not node_path.is_file():
        logging.error('[%s] Bundled Node.js runtime is absent.', 'bin_package')
        return False
    command = [str(node_path), str(smoke_entry)]
    return exec_command(command, str(bundle_root), 'bin_package') == 0


def build_dmg_for_mac_app(dst_file) -> bool:
    cmd_list = ["dmgbuild", "-s", "macos_dmg_settings.json", '"MindStudio Installer"', dst_file]
    result = exec_command(cmd_list, os.path.join(PROJECT_PATH, Const.PLATFORM_DIR, 'bundle'), 'bin_package')
    if result != 0:
        return False
    return True


def exec_command(command, path, module_name, env=None):
    logging.basicConfig(level=logging.INFO)
    with subprocess.Popen(command, cwd=path, stdout=subprocess.PIPE, env=env) as process:
        for line in iter(process.stdout.readline, b''):
            logging.info('[%s]%s', module_name, line.decode('utf-8').strip())
        process.communicate(timeout=600)
    if process.returncode != 0:
        logging.error('[%s]Failed to execute %s.', module_name, ' '.join(command))
    return process.returncode


# 加载版本相关信息，参数为默认的版本数据
def init_version_info(build_version: str):
    build_time = datetime.now(tz=timezone.utc).strftime("%Y/%m/%d")
    # 1. 【前端】 创建（更新）版本信息文件
    update_frontend_version(build_version, build_time)
    # 2. 【后端】 创建（更新）版本信息文件
    # 3. 【产物】设置产物版本信息文件
    update_app_version(build_version)


# 创建、修改版本信息文件，文件目录在framework/src/下，文件名为version_info.json
def update_frontend_version(version, build_time):
    output_path = os.path.join(PROJECT_PATH, Const.MODULES_DIR, Const.FRAMEWORK_DIR, Const.SRC_DIR, 'version_info.json')
    with open(output_path, 'w', encoding='utf-8') as file:
        data = {'version': version, 'modifyTime': build_time}
        file.write(json.dumps(data))


def extract_numeric_part(version: str) -> List:
    try:
        return DevelopmentVersion.parse(version).pe_numeric.split('.')
    except ValueError:
        pass
    parts = version.split('.')
    numeric_part_list = []
    for p in parts:
        if p.isdigit():
            numeric_part_list.append(p)
        else:
            break
    # eg. VERSIONINFO -> FILEVERSION: 8, 2, 0, 0
    while len(numeric_part_list) < 4:
        numeric_part_list.append('0')
    return numeric_part_list


def replace_version_block(content: str, version_info: str, version_info_value: str, version: str) -> str:
    lines = content.splitlines()
    new_lines = []
    current_year = datetime.now().year

    for line in lines:
        stripped = line.strip()

        if stripped.startswith("FILEVERSION"):
            new_lines.append(re.sub(r'^(\s*)FILEVERSION\s+[\d,\s]+$', f'\\1FILEVERSION {version_info}', line))
        elif stripped.startswith("PRODUCTVERSION"):
            new_lines.append(re.sub(r'^(\s*)PRODUCTVERSION\s+[\d,\s]+$', f'\\1PRODUCTVERSION {version_info}', line))
        elif re.match(r'^\s*VALUE\s+"FileVersion"', line):
            new_lines.append(
                re.sub(
                    r'^(\s*)VALUE\s+"FileVersion",\s*".*?"$', f'\\1VALUE "FileVersion", "{version_info_value}"', line
                )
            )
        elif re.match(r'^\s*VALUE\s+"ProductVersion"', line):
            new_lines.append(
                re.sub(r'^(\s*)VALUE\s+"ProductVersion",\s*".*?"$', f'\\1VALUE "ProductVersion", "{version}"', line)
            )
        elif re.match(r'^\s*VALUE\s+"LegalCopyright"', line):
            new_lines.append(re.sub(r'(\d{4})-\d{4}', rf'\1-{current_year}', line))
        else:
            new_lines.append(line)

    return "\n".join(new_lines)


# 更新Windows产物exe版本信息，文件platform\bundle\main.rc
def update_winexe_version_info(version: str) -> None:
    numeric_part_list = extract_numeric_part(version)
    version_info = ', '.join(numeric_part_list[:4])
    version_info_value = '.'.join(numeric_part_list[:4])

    platform_bundle_path = os.path.join(PROJECT_PATH, Const.PLATFORM_DIR, 'bundle', 'main.rc')
    try:
        with open(platform_bundle_path, 'r', encoding='utf-8') as f:
            content = f.read()
    except FileNotFoundError:
        logging.error('Failed to find main.rc file.')
    except Exception as e:
        logging.error('Failed to read main.rc because %s', e)

    content = replace_version_block(content, version_info, version_info_value, version)

    try:
        with open(platform_bundle_path, 'w', encoding='utf-8') as f:
            f.write(content)
    except Exception as e:
        logging.error('Failed to write main.rc because %s', e)


def build_product_parallel(build_version, whl_version, os_name, offline=False, debug=False):
    logging.info('Start to build products')
    funcs = [build_package, build_jupyterlab]
    args_list = [
        (build_version, os_name, offline, debug),
        (whl_version, os_name, not offline, debug),
    ]

    with multiprocessing.Pool(
        processes=min(multiprocessing.cpu_count(), len(funcs)),
    ) as pool:
        results = []
        for func, args in zip(funcs, args_list):
            results.append(pool.apply_async(func, args))
        pool.close()
        pool.join()

    for func, result in zip(funcs, results):
        if result.get() != 0:
            logging.error('Failed to execute %s, and see the log for the error cause.', func)
            return 1

    logging.info('Finish to build products.')
    return 0


# 替换文件内容，对文件内容中的占位符使用指定内容替换
def replace_placeholders_in_file(file_path, placeholder, replacement):
    with open(file_path, 'r+', encoding='utf-8') as file:
        # 读取文件内容
        content = file.read()
        # 进行占位符替换
        content = content.replace(placeholder, replacement)
        # 将文件指针移到开头以便重写文件内容
        file.seek(0)
        file.write(content)
        file.truncate()  # 清除文件指针当前位置后面的内容


_CARGO_PACKAGE_VERSION_PATTERN = re.compile(
    r'(?ms)(^\[package\]\s*.*?^version\s*=\s*")[^"]+(")',
)
_CARGO_SEMVER_PATTERN = re.compile(
    r'^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$',
)


def cargo_manifest_version(version):
    candidate = str(version or '').strip()
    if _CARGO_SEMVER_PATTERN.fullmatch(candidate):
        return candidate
    logging.warning(
        'Cargo package version %r is invalid; filling default %s',
        version,
        Const.DEFAULT_BUILD_VERSION,
    )
    return Const.DEFAULT_BUILD_VERSION


def fill_cargo_package_version(content: str, version: str) -> str:
    lines = content.splitlines(keepends=True)
    in_package = False
    for index, line in enumerate(lines):
        stripped = line.strip()
        if stripped.startswith('[') and stripped.endswith(']'):
            in_package = stripped == '[package]'
            continue
        if not in_package:
            continue
        replaced, matched = re.subn(
            r'^(\s*version\s*=\s*")[^"]+(")',
            rf'\g<1>{version}\g<2>',
            line,
            count=1,
        )
        if matched:
            lines[index] = replaced
            return ''.join(lines)
    result = []
    inserted = False
    for line in lines:
        result.append(line)
        if not inserted and line.strip() == '[package]':
            newline = '\r\n' if line.endswith('\r\n') else '\n'
            result.append(f'version = "{version}"{newline}')
            inserted = True
    return ''.join(result)


def update_cargo_package_version(file_path, version):
    package_version = cargo_manifest_version(version)
    with open(file_path, 'r', encoding='utf-8') as file:
        content = file.read()
    updated, count = _CARGO_PACKAGE_VERSION_PATTERN.subn(
        rf'\g<1>{package_version}\g<2>',
        content,
        count=1,
    )
    if count != 1:
        logging.warning(
            'Unable to uniquely match [package] version in %s; filling default %s',
            file_path,
            Const.DEFAULT_BUILD_VERSION,
        )
        updated = fill_cargo_package_version(content, Const.DEFAULT_BUILD_VERSION)
    with open(file_path, 'w', encoding='utf-8') as file:
        file.write(updated)


def update_app_version(build_version):
    # 替换main.rc信息
    update_winexe_version_info(build_version)
    # 替换installer.nsi中的版本信息
    installer_nsi_path = os.path.join(PROJECT_PATH, Const.PLATFORM_DIR, 'bundle', 'installer.nsi')
    replace_placeholders_in_file(installer_nsi_path, Const.PLUGINS_VERSION_PLACEHOLDER, build_version)
    numeric_version = '.'.join(extract_numeric_part(build_version)[:4])
    replace_placeholders_in_file(
        installer_nsi_path,
        Const.PLUGINS_NUMERIC_VERSION_PLACEHOLDER,
        numeric_version,
    )
    # 替换Cargo.toml中的版本信息
    cargo_toml_path = os.path.join(PROJECT_PATH, Const.PLATFORM_DIR, "Cargo.toml")
    update_cargo_package_version(cargo_toml_path, build_version)
    linux_cargo_toml_path = os.path.join(PROJECT_PATH, Const.PLATFORM_DIR, 'linux', 'Cargo.toml')
    update_cargo_package_version(linux_cargo_toml_path, build_version)


def set_mac_app_signature_certificate_id():
    if os.getenv('INSIGHT_APP_SIGN'):
        Const.MAC_SIGNATURE_CERTIFICATE_ID = os.getenv('INSIGHT_APP_SIGN')


def clean_backend_build_cache():
    build_path = os.path.join(PROJECT_PATH, Const.SERVER_DIR, Const.BUILD_DIR)
    result = exec_command([Const.PYTHON, 'build.py', 'clean'], build_path, Const.SERVER_DIR)
    if result < 0:
        logging.error("Clean backend build cache failed")
        return
    output_path = os.path.join(PROJECT_PATH, Const.SERVER_DIR, 'output')
    shutil.rmtree(output_path)


def clean_build_cache():
    clean_backend_build_cache()
    return 0


def parse_args():
    parser = argparse.ArgumentParser(
        description='Build for Insight',
        epilog='MSINSIGHT_RAG_BUILD_MODE=0 reuses local dependencies in selected RAG build stages. '
        'Server SQLite preparation and packaged Python dependency installation may still access the network; '
        'this is not a strictly offline build.',
    )
    parser.add_argument(
        '--debug', action='store_true', help='Build a developer package with Agent tracing in out/debug'
    )
    parser.add_argument('-r', '--revision', type=str, default=None, help='Specify the revision version')
    parser.add_argument('-b', '--build_version', type=str, default=None, help='Specify the build version')
    parser.add_argument('-w', '--whl_version', type=str, default=None, help='Specify the whl version')
    parser.add_argument('type', nargs='?', default=None, help='Optional type, e.g. clean')
    return parser.parse_args()


def is_clean_command(args) -> bool:
    return bool(args.type and args.type.lower() == 'clean')


def rag_environment_present(env) -> bool:
    return any(name in env for name in rag_environment_names())


def rag_environment_names():
    return (Const.RAG_MODE_ENV, Const.RAG_PACKAGE_ENV, Const.RAG_PACKAGE_SHA256_ENV, Const.RAG_MODEL_DIR_ENV)


def environment_path(env, name):
    value = env.get(name)
    normalized = str(value).strip() if value is not None else ''
    return Path(normalized) if normalized else None


def resolve_rag_options(build_version, env):
    # RAG is configured exclusively through MSINSIGHT_RAG_* environment variables.
    if not rag_environment_present(env):
        return None
    return validate_rag_arguments(
        build_version=build_version,
        mode=str(env.get(Const.RAG_MODE_ENV) or 'development').strip(),
        pack=environment_path(env, Const.RAG_PACKAGE_ENV),
        sidecar=environment_path(env, Const.RAG_PACKAGE_SHA256_ENV),
        model_dir=environment_path(env, Const.RAG_MODEL_DIR_ENV),
    )


def rag_subprocess_environment(context, base_environment=None):
    environment = dict(os.environ if base_environment is None else base_environment)
    for name in (
        *rag_environment_names(),
        Const.RAG_BUILD_MODE_ENV,
        Const.RAG_TARGET_PLATFORM_ENV,
        Const.RAG_TARGET_ARCH_ENV,
        Const.RAG_TARGET_LIBC_ENV,
    ):
        environment.pop(name, None)
    if context is not None:
        target = rag_target_environment(context.os_tag)
        environment.update(target)
    if context is not None and context.rag is not None:
        environment.update(
            {
                Const.RAG_PACKAGE_ENV: str(context.rag.pack),
                Const.RAG_PACKAGE_SHA256_ENV: str(context.rag.sidecar),
                Const.RAG_MODEL_DIR_ENV: str(context.rag.model_dir),
                Const.RAG_MODE_ENV: context.rag.mode,
            }
        )
    return environment


def rag_target_environment(os_tag):
    targets = {
        'win': ('win32', 'x64', None),
        'linux_x86_64': ('linux', 'x64', 'glibc'),
        'linux_aarch64': ('linux', 'arm64', 'glibc'),
        'macos_x86_64': ('darwin', 'x64', None),
        'macos_aarch64': ('darwin', 'arm64', None),
    }
    if os_tag not in targets:
        raise ValueError(f'Unsupported RAG product target: {os_tag}')
    target_platform, target_arch, target_libc = targets[os_tag]
    result = {
        Const.RAG_TARGET_PLATFORM_ENV: target_platform,
        Const.RAG_TARGET_ARCH_ENV: target_arch,
    }
    if target_libc:
        result[Const.RAG_TARGET_LIBC_ENV] = target_libc
    return result


def build_context_from_args(args, env=None) -> BuildContext:
    environment = os.environ if env is None else env
    build_version = args.build_version or Const.DEFAULT_BUILD_VERSION
    whl_version = args.whl_version or Const.DEFAULT_BUILD_VERSION
    rag = resolve_rag_options(build_version, environment)
    rag_build_mode = str(environment.get(Const.RAG_BUILD_MODE_ENV) or '').strip()
    if rag_build_mode not in ('', '0', '1'):
        raise ValueError(f'{Const.RAG_BUILD_MODE_ENV} must be 0 or 1')
    if rag_build_mode == '1' and rag is None:
        raise ValueError(f'{Const.RAG_BUILD_MODE_ENV}=1 requires complete bundled RAG inputs')
    return BuildContext(
        build_version=build_version,
        whl_version=whl_version,
        os_tag=get_os_tag(),
        rag=rag,
        rag_build_online=rag_build_mode == '1',
        debug=getattr(args, 'debug', False),
    )


def prepare(context: BuildContext):
    init_version_info(context.build_version)
    init()


def run_parallel_functions(named_functions):
    if not named_functions:
        return 0

    with multiprocessing.Pool(processes=min(multiprocessing.cpu_count(), len(named_functions))) as pool:
        results = []
        for name, func in named_functions:
            results.append((name, pool.apply_async(func)))
        pool.close()
        pool.join()

    for name, result in results:
        if result.get() != 0:
            logging.error('Failed to build %s.', name)
            return 1
    return 0


def build_core_artifacts(context: BuildContext):
    frontend_builder = build_frontend_offline if context.offline else build_frontend
    if context.debug:
        frontend_builder = partial(build_frontend, allow_dependency_install=not context.offline, debug=True)
    server_builder = build_server_low_memory if context.offline else build_server
    if context.rag is not None:
        # Native MinGW compilation is memory-bound; development builds avoid competing frontends.
        for name, builder in [('server', server_builder), ('frontend', frontend_builder)]:
            if builder() != 0:
                logging.error('Failed to build %s.', name)
                return 1
        return build_acp_node_service(context)
    result = run_parallel_functions(
        [
            ('server', server_builder),
            ('frontend', frontend_builder),
        ]
    )

    if result != 0:
        return result

    return build_acp_node_service(context)


def build_optional_artifacts(context: BuildContext):
    return 0


def package_products(context: BuildContext):
    if context.debug:
        product_output(True).mkdir(parents=True, exist_ok=True)
    return build_product_parallel(
        context.build_version,
        context.whl_version,
        context.os_tag,
        offline=context.offline,
        debug=context.debug,
    )


def versioned_source_paths():
    return (
        Path(PROJECT_PATH) / Const.MODULES_DIR / Const.FRAMEWORK_DIR / Const.SRC_DIR / 'version_info.json',
        Path(PROJECT_PATH) / Const.PLATFORM_DIR / 'bundle' / 'main.rc',
        Path(PROJECT_PATH) / Const.PLATFORM_DIR / 'bundle' / 'installer.nsi',
        # Cargo can rewrite the local package version in each lockfile during packaging.
        Path(PROJECT_PATH) / Const.PLATFORM_DIR / 'Cargo.toml',
        Path(PROJECT_PATH) / Const.PLATFORM_DIR / 'Cargo.lock',
        Path(PROJECT_PATH) / Const.PLATFORM_DIR / 'linux' / 'Cargo.toml',
        Path(PROJECT_PATH) / Const.PLATFORM_DIR / 'linux' / 'Cargo.lock',
    )


def write_development_bundle_metadata(context: BuildContext):
    if context.rag is None:
        return 0
    bundle = Path(PROJECT_PATH) / Const.MODULES_DIR / Const.insight_web_agent_DIR / 'dist-server'
    install_path = bundle / 'rag-data' / context.rag_facts.kb_version / 'install.json'
    try:
        install = json.loads(install_path.read_bytes())
    except (OSError, json.JSONDecodeError) as error:
        logging.error('Unable to read preactivated RAG install identity: %s', error)
        return 1
    release_eligible = context.rag.mode == 'product-bundled' and not context.debug
    metadata = {
        'schemaVersion': '1.0',
        'mode': context.rag.mode,
        'productVersion': context.rag.version.product,
        'peNumericVersion': context.rag.version.pe_numeric,
        'consumerAcceptanceEvaluated': False,
        'promotionEvaluated': False,
        **({'traceDebug': True} if context.debug else {}),
        'releaseEligible': release_eligible,
        'releaseStatus': 'release-eligible' if release_eligible else 'development-integration-only',
        'package': {
            'kbVersion': context.rag_facts.kb_version,
            'sha256': context.rag_facts.package_sha256,
            'sizeBytes': context.rag_facts.package_size,
            'sourceSetId': context.rag_facts.source_set_id,
            'sourceSetSha256': context.rag_facts.source_set_sha256,
        },
        'runtimeContractSha256': install['runtimeContractSha256'],
        'softwareSource': context.source_snapshot.metadata(),
    }
    try:
        write_internal_metadata(bundle / 'rag-build-mode.json', metadata)
    except (OSError, ValueError, FileExistsError) as error:
        logging.error('Unable to write final RAG build metadata: %s', error)
        return 1
    result = exec_command(
        [Const.NODE, 'dist-server/rag-cli.mjs', 'verify'],
        os.path.join(PROJECT_PATH, Const.MODULES_DIR, Const.insight_web_agent_DIR),
        'rag_verify',
    )
    if result != 0:
        return result
    module_path = os.path.join(PROJECT_PATH, Const.MODULES_DIR, Const.insight_web_agent_DIR)
    for label, command in (
        ('rag_packaged_tests', [Const.PNPM, 'server:build:test']),
        ('rag_required_smoke', [Const.PNPM, 'rag:smoke:required']),
        ('rag_preview_scan', [Const.PNPM, 'rag:preview:scan']),
    ):
        result = exec_command(command, module_path, label)
        if result != 0:
            return result
    return 0


def propagate_final_bundle_metadata(context: BuildContext):
    if context.rag is None:
        return 0
    source = (
        Path(PROJECT_PATH) / Const.MODULES_DIR / Const.insight_web_agent_DIR / 'dist-server' / 'rag-build-mode.json'
    )
    destination = (
        Path(PROJECT_PATH)
        / Const.SERVER_DIR
        / 'output'
        / Const.BUILD_DIR
        / Const.SERVER_DIR
        / 'insight_web_agent'
        / 'rag-build-mode.json'
    )
    try:
        if source.is_symlink() or not source.is_file():
            raise FileNotFoundError('final RAG metadata source is absent')
        if destination.exists() or destination.is_symlink():
            raise FileExistsError('packaging tree already contains RAG metadata')
        shutil.copyfile(source, destination)
        if destination.read_bytes() != source.read_bytes():
            raise OSError('packaging tree RAG metadata differs from final writer bytes')
        rag_data = destination.parent / 'rag-data'
        sentinel = rag_data / '.lifecycle'
        if sentinel.exists() or sentinel.is_symlink():
            if sentinel.is_symlink() or not sentinel.is_file():
                raise OSError('packaging tree lifecycle sentinel is not a regular file')
            sentinel.unlink()
        staging = rag_data / '.staging'
        if staging.exists() or staging.is_symlink():
            if staging.is_symlink() or not staging.is_dir() or any(staging.iterdir()):
                raise OSError('packaging tree lifecycle staging directory is not empty and regular')
            staging.rmdir()
    except OSError as error:
        logging.error('Unable to propagate final RAG metadata into packaging tree: %s', error)
        return 1
    return 0


def finalize_installer_evidence(context: BuildContext):
    if context.rag is None or platform.system() != Const.WINDOWS_OS:
        return 0
    installer = product_output(context.debug) / get_package_name(context.build_version, context.os_tag)
    if installer.is_symlink() or not installer.is_file():
        logging.error('Final installer is absent; external RAG metadata was not generated.')
        return 1
    release_eligible = context.rag.mode == 'product-bundled' and not context.debug
    metadata = {
        'schemaVersion': '1.0',
        'mode': context.rag.mode,
        'productVersion': context.rag.version.product,
        'peNumericVersion': context.rag.version.pe_numeric,
        'consumerAcceptanceEvaluated': False,
        'promotionEvaluated': False,
        **({'traceDebug': True} if context.debug else {}),
        'releaseEligible': release_eligible,
        'releaseStatus': 'release-eligible' if release_eligible else 'development-integration-only',
        'package': {
            'kbVersion': context.rag_facts.kb_version,
            'sha256': context.rag_facts.package_sha256,
            'sizeBytes': context.rag_facts.package_size,
        },
        'softwareSource': context.source_snapshot.metadata(),
    }
    write_installer_evidence(installer, metadata)
    return 0


def main():
    logging.basicConfig(level=logging.INFO)
    args = parse_args()
    if is_clean_command(args):
        if rag_environment_present(os.environ) or os.environ.get(Const.RAG_BUILD_MODE_ENV, '').strip():
            raise ValueError('clean command does not accept bundled RAG options')
        return clean_build_cache()

    context = build_context_from_args(args)
    if context.rag is not None:
        logging.info(
            'RAG dependency policy for frontend/Node/Cargo/JupyterLab: %s; '
            'server SQLite/Python preparation may access the network in either mode. '
            'Knowledge package and model use configured local inputs.',
            'reuse pre-provisioned dependencies' if context.offline else 'allow dependency installation',
        )
        context.source_snapshot = capture_source_snapshot(Path(PROJECT_PATH))
        context.rag_facts = preflight_rag_inputs(
            context.rag.pack,
            context.rag.sidecar,
            context.rag.model_dir,
        )
    with VersionFileTransaction(versioned_source_paths()):
        prepare(context)
        result = build_core_artifacts(context)
        if result != 0:
            return result
        result = write_development_bundle_metadata(context)
        if result != 0:
            return result
        result = propagate_final_bundle_metadata(context)
        if result != 0:
            return result
        result = build_optional_artifacts(context)
        if result != 0:
            return result
        result = package_products(context)
        if result != 0:
            return result
        return finalize_installer_evidence(context)


if __name__ == "__main__":
    sys.exit(main())
