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

# pylint: disable=logging-fstring-interpolation,unspecified-encoding,inconsistent-return-statements,global-variable-not-assigned,consider-using-with,useless-return
import asyncio
import json
import logging
import os
import re
import secrets
import signal
import shlex
import socket
import subprocess  # nosec B404
import sys
import threading
import uuid

import tornado
from jupyter_server.base.handlers import APIHandler
from jupyter_server.utils import url_path_join
from tornado.web import StaticFileHandler


logging.basicConfig(
    level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s', handlers=[logging.StreamHandler()]
)

profiler_process = {}
profiler_ports = {}
acp_process = {}
cleanup_tasks = {}
cleanup_locks = {}
closing_sessions = set()
login_shell_env = None
acp_capability_tokens = {}
acp_endpoints = {}

MINIMUM_NODE_VERSION = (22, 14, 0)
ACP_STATUS_READY = 'ready'
ACP_STATUS_STARTING = 'starting'
ACP_STATUS_START_FAILED = 'start-failed'
STARTUP_TIMEOUT = 40.0  # Leave transport time before the frontend's 45-second timeout.
PROFILER_READY_TIMEOUT = 30.0
ACP_PREPARE_TIMEOUT = 5.0
IPV4_WILDCARD = '0.0.0.0'  # nosec B104 - match Jupyter's configured listener address

HOST_PATTERN = (
    r"^(?=.{1,261}$)(?:"
    r"(?:[A-Za-z0-9-]{1,63}\.)*[A-Za-z0-9-]{1,63}(?::\d{1,5})?"
    r"|\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?"
    r"|[0-9A-Fa-f:]{2,45}"
    r"|\[[0-9A-Fa-f:]{2,45}\](?::\d{1,5})?"
    r")$"
)


def check_jupyter_server_proxy_installed(web_app, request):
    # Inspect effective routes rather than blocking the event loop on a CLI process.
    from tornado.httputil import HTTPHeaders, HTTPServerRequest, RequestStartLine

    probe = HTTPServerRequest(
        start_line=RequestStartLine('GET', url_path_join(web_app.settings['base_url'], 'proxy/9000/'), 'HTTP/1.1'),
        headers=HTTPHeaders({'Host': request.host}),
    )
    probe.protocol = request.protocol
    handler_class = web_app.find_handler(probe).handler_class
    return any(
        cls.__module__ == 'jupyter_server_proxy.handlers' and cls.__name__ == 'LocalProxyHandler'
        for cls in handler_class.__mro__
    )


def get_host_ip(server_app):
    # Use the effective configuration, including command-line overrides.
    host_ip = server_app.ip
    return IPV4_WILDCARD if host_ip in ('', '*') else host_ip


def get_local_ip(proxy_enabled, server_app):
    return '127.0.0.1' if proxy_enabled else get_host_ip(server_app)


def find_available_port(host, start_port=9000, max_tries=100):
    reserved = set(profiler_ports.values()) | {port for _, port in list(acp_endpoints.values())}
    current_port = start_port
    for _ in range(max_tries):
        if current_port in reserved:
            current_port += 1
            continue
        with socket.socket(socket.AF_INET6 if ':' in host else socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind((host, current_port))
                return current_port
            except OSError:
                current_port += 1
    return None


def ensure_mindstudio_insight_dir():
    mindstudio_insight_dir = os.path.join(os.path.expanduser('~'), '.mindstudio_insight')
    os.makedirs(mindstudio_insight_dir, mode=0o750, exist_ok=True)
    return mindstudio_insight_dir


def start_profiler_server(host, server_id, env):
    if server_id in closing_sessions:
        return False
    try:
        mindstudio_insight_dir = ensure_mindstudio_insight_dir()
        selected_port = find_available_port(host)
        if selected_port is None:
            logging.error('No available profiler port')
            return False

        server_dir = os.path.join(os.path.dirname(__file__), 'resources', 'profiler', 'server')
        executable = os.path.join(server_dir, 'profiler_server')
        if sys.platform == 'win32':
            executable += '.exe'
        if not os.path.isfile(executable):
            logging.error('Profiler server executable does not exist: %s', executable)
            return False

        if sys.platform == 'win32':
            os.chmod(executable, 0o550)  # nosec B103
        else:
            # Preserve 26.2 permission tolerance without losing ACP startup state.
            try:
                if not os.access(executable, os.X_OK):
                    os.chmod(executable, 0o550)  # nosec B103
            except OSError as error:
                logging.warning('Failed to set execute permission on profiler_server, because %s', error)
        command = [
            executable if sys.platform == 'win32' else './profiler_server',
            '--wsPort',
            str(selected_port),
            '--wsHost',
            host,
            '--logPath',
            mindstudio_insight_dir,
        ]
        env = env.copy()
        popen_options = {'env': env}
        if sys.platform != 'win32':
            env['LD_LIBRARY_PATH'] = f".:{env.get('LD_LIBRARY_PATH', '')}"
            popen_options['cwd'] = server_dir
            popen_options['start_new_session'] = True
        process = subprocess.Popen(command, **popen_options)  # nosec B603
    except (OSError, subprocess.SubprocessError) as error:
        logging.error('Failed to start profiler server, because %s', error)
        return False

    # Allocation, spawn and registration contain no await on the request thread.
    profiler_process[server_id] = process
    profiler_ports[server_id] = selected_port
    return True


def _acp_result(status, port=None, token=None, node_version=None):
    return {
        'status': status,
        'port': port,
        'token': token,
        'nodeVersion': node_version,
    }


def _format_node_version(version):
    return '.'.join(str(part) for part in version)


def parse_node_version(version):
    match = re.match(r'^v?(\d+)\.(\d+)\.(\d+)', str(version).strip())
    if not match:
        return None
    return tuple(int(part) for part in match.groups())


def _node_version(node_path, env):
    try:
        result = subprocess.run(  # nosec B603
            [node_path, '--version'], capture_output=True, text=True, check=True, env=env, timeout=5
        )
        return parse_node_version(result.stdout)
    except (OSError, subprocess.SubprocessError):
        return None


def _probe_address(host):
    if host in ('::', '::0'):
        return '::1'
    return '127.0.0.1' if host == IPV4_WILDCARD else host


def _acp_port_ready(host, port):
    # Wildcard listener addresses must be probed via loopback, not bound here.
    connect_host = _probe_address(host)
    try:
        with socket.create_connection((connect_host, port), timeout=0.2):
            return True
    except OSError:
        return False


def get_acp_runtime_status(server_id):
    process = acp_process.get(server_id)
    endpoint = acp_endpoints.get(server_id)
    if process is None or endpoint is None or server_id in closing_sessions:
        return ACP_STATUS_START_FAILED
    exit_code = process.poll()
    if exit_code is not None:
        logging.error('ACP node service exited with code %s', exit_code)
        return ACP_STATUS_START_FAILED
    ready = _acp_port_ready(*endpoint)
    if server_id in closing_sessions or acp_process.get(server_id) is not process or process.poll() is not None:
        return ACP_STATUS_START_FAILED
    return ACP_STATUS_READY if ready else ACP_STATUS_STARTING


async def start_acp_node_service(allowed_origin, acp_host, server_id, env):
    env = env.copy()
    acp_service_dir = os.path.join(os.path.dirname(__file__), 'resources', 'profiler', 'server', 'insight_web_agent')
    node_path = _bundled_node_path(acp_service_dir)
    if not node_path:
        logging.error('Bundled Node.js runtime is missing in %s; repair the installation', acp_service_dir)
        return _acp_result(ACP_STATUS_START_FAILED)

    version = await asyncio.to_thread(_node_version, node_path, env)
    if version is None or version < MINIMUM_NODE_VERSION:
        node_version = _format_node_version(version) if version else None
        logging.error('Bundled Node.js runtime is invalid or unsupported: %s; repair the installation', node_path)
        return _acp_result(ACP_STATUS_START_FAILED, node_version=node_version)

    node_version = _format_node_version(version)
    try:
        mindstudio_insight_dir = ensure_mindstudio_insight_dir()
        acp_entry_path = os.path.join(acp_service_dir, 'index.mjs')
        if not os.path.isfile(acp_entry_path):
            logging.error('ACP node service entry does not exist: %s', acp_entry_path)
            return _acp_result(ACP_STATUS_START_FAILED, node_version=node_version)
        profiler = profiler_process.get(server_id)
        if profiler is None or profiler.poll() is not None or server_id in closing_sessions:
            logging.error('Cannot start ACP without a running profiler server')
            return _acp_result(ACP_STATUS_START_FAILED, node_version=node_version)

        selected_port = find_available_port(acp_host, profiler_ports[server_id] + 1)
        if selected_port is None:
            logging.error('No available ACP port')
            return _acp_result(ACP_STATUS_START_FAILED, node_version=node_version)

        capability_token = secrets.token_urlsafe(32)
        env['ACP_CAPABILITY_TOKEN'] = capability_token
        command = [
            node_path,
            acp_entry_path,
            '--path',
            mindstudio_insight_dir,
            '--resource-path',
            acp_service_dir,
            '--port',
            str(selected_port),
            '--host',
            acp_host,
            '--allowed-origin',
            allowed_origin,
        ]
        popen_options = {'cwd': acp_service_dir, 'env': env}
        if sys.platform != 'win32':
            popen_options['start_new_session'] = True
        process = subprocess.Popen(command, **popen_options)  # nosec B603
    except (OSError, subprocess.SubprocessError) as error:
        logging.error('Failed to start ACP node service, because %s', error)
        return _acp_result(ACP_STATUS_START_FAILED, node_version=node_version)

    acp_process[server_id] = process
    acp_endpoints[server_id] = (acp_host, selected_port)
    acp_capability_tokens[server_id] = capability_token
    # Do not hold the analysis UI until the optional ACP service is listening.
    if process.poll() is not None:
        await asyncio.to_thread(stop_acp_node_service, server_id)
        return _acp_result(ACP_STATUS_START_FAILED, node_version=node_version)
    return _acp_result(ACP_STATUS_STARTING, port=selected_port, token=capability_token, node_version=node_version)


def _bundled_node_path(acp_service_dir):
    name = 'node.exe' if sys.platform == 'win32' else 'node'
    path = os.path.abspath(os.path.join(acp_service_dir, 'runtime', name))
    return path if os.path.isfile(path) else None


def get_process_env():
    if sys.platform != 'darwin':
        return os.environ.copy()

    global login_shell_env
    if login_shell_env is None:
        login_shell_env = load_login_shell_env()
    return login_shell_env.copy()


def load_login_shell_env():
    env = os.environ.copy()
    shell = get_login_shell(env)
    home = os.path.expanduser('~')
    user = env.get('USER', '')
    capture_env = {
        'HOME': home,
        'USER': user,
        'LOGNAME': env.get('LOGNAME', user),
        'PATH': '/usr/bin:/bin:/usr/sbin:/sbin',
        'SHELL': shell,
    }
    try:
        result = subprocess.run(  # nosec B603
            [shell, '-l', '-i', '-c', f"cd {shlex.quote(home)}; env -0"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
            env=capture_env,
            timeout=10,
        )
        captured_env = parse_env_output(result.stdout)
        if captured_env:
            captured_env.pop('SHLVL', None)
            return captured_env
    except (OSError, subprocess.SubprocessError) as error:
        logging.error('Failed to load login shell environment, because %s', error)

    env['PATH'] = merge_path(
        [env.get('PATH', ''), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
    )
    return env


def get_login_shell(env):
    shell = env.get('SHELL')
    return shell if shell and os.path.exists(shell) else '/bin/zsh'


def parse_env_output(output):
    result = {}
    for entry in output.split(b'\0'):
        if not entry or b'=' not in entry:
            continue
        name, value = entry.split(b'=', 1)
        try:
            result[name.decode('utf-8')] = value.decode('utf-8')
        except UnicodeDecodeError:
            continue
    return result


def merge_path(paths):
    result = []
    for path in paths:
        for item in str(path).split(os.pathsep):
            if item and item not in result:
                result.append(item)
    return os.pathsep.join(result)


async def wait_profiler_server(process, host, port, server_id, timeout=PROFILER_READY_TIMEOUT):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    probe_host = _probe_address(host)
    family = socket.AF_INET6 if ':' in probe_host else socket.AF_INET
    while True:
        if process.poll() is not None or server_id in closing_sessions:
            raise RuntimeError('Profiler stopped before becoming ready')
        remaining = deadline - loop.time()
        if remaining <= 0:
            raise asyncio.TimeoutError('Timed out waiting for profiler TCP readiness')
        with socket.socket(family, socket.SOCK_STREAM) as probe:
            probe.setblocking(False)
            try:
                await asyncio.wait_for(loop.sock_connect(probe, (probe_host, port)), min(0.3, remaining))
            except (OSError, asyncio.TimeoutError):
                pass
            else:
                if process.poll() is None and server_id not in closing_sessions:
                    return
        await asyncio.sleep(min(0.1, max(0, deadline - loop.time())))


def _terminate_process(process):
    if process is None:
        return
    if process.poll() is not None:
        process.wait(timeout=3)
        return
    kill_group = getattr(os, 'killpg', lambda _pid, sig: process.send_signal(sig))
    try:
        if sys.platform == 'win32' and getattr(process, 'pid', None):
            taskkill = os.path.join(os.environ.get('SystemRoot', r'C:\Windows'), 'System32', 'taskkill.exe')
            subprocess.run(  # nosec B603
                [taskkill, '/pid', str(process.pid), '/t', '/f'],
                check=False,
                timeout=3,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        elif callable(kill_group) and getattr(process, 'pid', None):
            kill_group(process.pid, signal.SIGTERM)
        else:
            process.terminate()
    except ProcessLookupError:
        pass
    except subprocess.TimeoutExpired:
        # The Windows taskkill helper timed out; still attempt direct termination.
        process.kill()
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        try:
            if sys.platform != 'win32' and callable(kill_group) and getattr(process, 'pid', None):
                kill_group(process.pid, getattr(signal, 'SIGKILL', signal.SIGTERM))
            else:
                process.kill()
        except ProcessLookupError:
            pass
        # Do not release reservations until exit/reaping has actually succeeded.
        process.wait(timeout=3)


def _stop_acp_locked(server_id):
    process = acp_process.get(server_id)
    _terminate_process(process)
    acp_process.pop(server_id, None)
    acp_capability_tokens.pop(server_id, None)
    acp_endpoints.pop(server_id, None)


def stop_acp_node_service(server_id=None):
    server_ids = list(acp_process) if server_id is None else [server_id]
    for current_server_id in server_ids:
        with cleanup_locks.setdefault(current_server_id, threading.Lock()):
            _stop_acp_locked(current_server_id)


def stop_profiler_server(server_id=None):
    server_ids = set(profiler_process) | set(acp_process) if server_id is None else [server_id]
    for current_server_id in server_ids:
        closing_sessions.add(current_server_id)
        errors = []
        with cleanup_locks.setdefault(current_server_id, threading.Lock()):
            try:
                _stop_acp_locked(current_server_id)
            except (OSError, subprocess.SubprocessError) as error:
                errors.append(error)
            try:
                _terminate_process(profiler_process.get(current_server_id))
            except (OSError, subprocess.SubprocessError) as error:
                errors.append(error)
            else:
                profiler_process.pop(current_server_id, None)
                profiler_ports.pop(current_server_id, None)
        if errors:
            raise errors[0]
        closing_sessions.discard(current_server_id)


def begin_session_cleanup(server_id):
    if server_id not in cleanup_tasks:
        closing_sessions.add(server_id)
        task = asyncio.create_task(asyncio.to_thread(stop_profiler_server, server_id))
        cleanup_tasks[server_id] = task

        def completed(done):
            if cleanup_tasks.get(server_id) is done:
                cleanup_tasks.pop(server_id, None)
            if not done.cancelled() and done.exception() is not None:
                logging.error(
                    'Session cleanup failed (server_id=%s, type=%s)', server_id, type(done.exception()).__name__
                )
            elif server_id not in profiler_process and server_id not in acp_process:
                cleanup_locks.pop(server_id, None)

        task.add_done_callback(completed)
    return cleanup_tasks[server_id]


async def terminate_profiler_server(server_id):
    # A cancelled HTTP waiter must not cancel the shared process cleanup.
    await asyncio.shield(begin_session_cleanup(server_id))


def shutdown_hook(web_app):
    del web_app
    for server_id in set(profiler_process) | set(acp_process):
        try:
            stop_profiler_server(server_id)
        except (OSError, subprocess.SubprocessError) as error:
            logging.error('Shutdown cleanup failed (server_id=%s, type=%s)', server_id, type(error).__name__)


class AcpStatusHandler(APIHandler):
    @tornado.web.authenticated
    async def get(self):
        server_id = self.get_query_argument('profilerServerId')
        self.set_header('Cache-Control', 'no-store')
        status = await asyncio.to_thread(get_acp_runtime_status, server_id)
        self.finish(json.dumps({'status': status}))


class IFrameConfigHandler(APIHandler):
    _startup_task = None
    _client_disconnected = False

    @tornado.web.authenticated
    async def get(self):
        server_id = str(uuid.uuid4())
        self._startup_task = asyncio.create_task(build_iframe_config(self, server_id))
        try:
            payload = await asyncio.wait_for(self._startup_task, STARTUP_TIMEOUT)
            if getattr(self, '_client_disconnected', False):
                raise asyncio.CancelledError()
            self.finish(json.dumps(payload))
        except (Exception, asyncio.CancelledError) as error:
            begin_session_cleanup(server_id)
            if isinstance(error, asyncio.CancelledError) or getattr(self, '_client_disconnected', False):
                return
            logging.error('Startup failed (server_id=%s, type=%s)', server_id, type(error).__name__)
            self.set_status(504 if isinstance(error, asyncio.TimeoutError) else 503)
            self.finish(
                json.dumps(
                    {
                        'error': 'Timed out starting analysis service'
                        if isinstance(error, asyncio.TimeoutError)
                        else 'Failed to start analysis service'
                    }
                )
            )

    def on_connection_close(self):
        self._client_disconnected = True
        task = getattr(self, '_startup_task', None)
        if task is not None and not task.done():
            task.cancel()
        super().on_connection_close()


async def build_iframe_config(handler, server_id):
    deadline = asyncio.get_running_loop().time() + STARTUP_TIMEOUT
    proxy_enabled = check_jupyter_server_proxy_installed(handler.application, handler.request)
    host = get_local_ip(proxy_enabled, handler.settings['mindstudio_server_app'])
    # Environment and Node probes may block, but they never spawn owned services in a worker.
    env = await asyncio.to_thread(get_process_env)
    if not start_profiler_server(host, server_id, env):
        raise RuntimeError('Failed to spawn profiler')
    process, port = profiler_process[server_id], profiler_ports[server_id]
    await wait_profiler_server(process, host, port, server_id)
    acp = _acp_result(ACP_STATUS_START_FAILED)
    remaining = deadline - asyncio.get_running_loop().time() - 0.5
    if remaining > 0:
        allowed_origin = _get_allowed_origin(handler.request, handler.settings.get('trust_xheaders', False))
        try:
            acp = await asyncio.wait_for(
                start_acp_node_service(allowed_origin, host, server_id, env), min(ACP_PREPARE_TIMEOUT, remaining)
            )
        except Exception as error:
            logging.warning('Optional ACP startup failed (server_id=%s, type=%s)', server_id, type(error).__name__)
    if process.poll() is not None or server_id in closing_sessions or profiler_process.get(server_id) is not process:
        raise RuntimeError('Profiler stopped during startup')
    payload = {'proxy': proxy_enabled, 'port': port, 'profilerServerId': server_id, 'acpStatus': acp['status']}
    if acp.get('nodeVersion'):
        payload['acpNodeVersion'] = acp['nodeVersion']
    if acp['status'] in (ACP_STATUS_READY, ACP_STATUS_STARTING):
        payload['acpPort'] = acp['port']
        payload['acpCapabilityToken'] = acp['token']
    return payload


def _get_allowed_origin(request, trust_xheaders=False):
    protocol = request.protocol
    host = request.host
    if trust_xheaders:
        forwarded_protocol = request.headers.get('X-Forwarded-Proto', '').split(',', 1)[0].strip().lower()
        forwarded_host = request.headers.get('X-Forwarded-Host', '').split(',', 1)[0].strip()
        if forwarded_protocol in ('http', 'https'):
            protocol = forwarded_protocol
        if re.fullmatch(HOST_PATTERN, forwarded_host):
            host = forwarded_host
    return f'{protocol}://{host}'.rstrip('/')


class TerminateProfilerHandler(APIHandler):
    @tornado.web.authenticated
    async def get(self):
        server_id = self.get_query_argument('profilerServerId')
        if server_id not in profiler_process and server_id not in acp_process and server_id not in cleanup_tasks:
            self.set_status(404)
            self.finish(json.dumps({'error': 'Profiler server not found'}))
            return

        try:
            await terminate_profiler_server(server_id)
        except (OSError, subprocess.SubprocessError):
            self.set_status(500)
            self.finish(json.dumps({'error': 'Failed to stop analysis service'}))
            return
        self.finish(json.dumps({'status': 'terminated', 'profilerServerId': server_id}))


class RouteHandler(APIHandler):
    @tornado.web.authenticated
    def get(self):
        self.finish(json.dumps({'data': 'This is mindstudio_insight_jupyterlab get_example endpoint!'}))


class IFrameStaticFileHandler(StaticFileHandler):
    """Serve assets independently of another session's most recently allocated port."""


def setup_handlers(web_app, server_app):
    web_app.settings['mindstudio_server_app'] = server_app
    web_app.settings['shutdown_hook'] = shutdown_hook
    base_url = web_app.settings['base_url']
    iframe_route = url_path_join(base_url, '/mindstudio_insight_jupyterlab/get_iframe_config')
    terminate_route = url_path_join(base_url, '/mindstudio_insight_jupyterlab/terminate_profiler_server')
    acp_status_route = url_path_join(base_url, '/mindstudio_insight_jupyterlab/get_acp_status')
    static_path = os.path.join(os.path.dirname(os.path.realpath(__file__)), 'resources', 'profiler', 'frontend')
    static_route = url_path_join(base_url, '/resources/profiler/frontend/(.*)')
    api_route = url_path_join(base_url, '/mindstudio_insight_jupyterlab/get_example')
    web_app.add_handlers(
        HOST_PATTERN,
        [
            (iframe_route, IFrameConfigHandler),
            (terminate_route, TerminateProfilerHandler),
            (acp_status_route, AcpStatusHandler),
            (static_route, IFrameStaticFileHandler, {'path': static_path}),
            (api_route, RouteHandler),
        ],
    )
