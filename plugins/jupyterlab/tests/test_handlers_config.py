"""Registration and effective Jupyter configuration across both child launchers."""

import json
import asyncio
from unittest.mock import AsyncMock
import types
from contextlib import nullcontext

import pytest

from test_handlers_lifecycle import FakeProcess, NodeVersionResult, handlers
from mindstudio_insight_jupyterlab import _load_jupyter_server_extension


@pytest.fixture(autouse=True)
def isolated_launch_state(monkeypatch):
    for name in (
        'profiler_process',
        'acp_process',
        'acp_capability_tokens',
        'acp_endpoints',
        'profiler_ports',
        'cleanup_tasks',
        'cleanup_locks',
    ):
        monkeypatch.setattr(handlers, name, {})
    monkeypatch.setattr(handlers, 'closing_sessions', set())


def register_extension(ip, trust_xheaders=False):
    routes = []
    web_app = types.SimpleNamespace(
        settings={'base_url': '/user/alice/', 'trust_xheaders': trust_xheaders},
        add_handlers=lambda host, entries: routes.extend(entries),
    )
    server_app = types.SimpleNamespace(
        ip=ip,
        web_app=web_app,
        log=types.SimpleNamespace(info=lambda message: None),
    )
    _load_jupyter_server_extension(server_app)
    return server_app, routes


def test_extension_entry_registers_config_and_preserves_acp_routes():
    server_app, routes = register_extension('192.0.2.10')
    assert server_app.web_app.settings['mindstudio_server_app'] is server_app
    assert server_app.web_app.settings['shutdown_hook'] is handlers.shutdown_hook
    registered = {route[0].rsplit('/', 1)[-1]: route[1] for route in routes}
    assert registered['get_iframe_config'] is handlers.IFrameConfigHandler
    assert registered['get_acp_status'] is handlers.AcpStatusHandler
    assert registered['terminate_profiler_server'] is handlers.TerminateProfilerHandler
    assert all(route[0].lstrip('/').startswith('user/alice/') for route in routes)


@pytest.mark.parametrize(
    'ip,expected',
    [
        ('127.0.0.1', '127.0.0.1'),
        ('192.0.2.10', '192.0.2.10'),
        ('0.0.0.0', '0.0.0.0'),
        ('', '0.0.0.0'),
        ('*', '0.0.0.0'),
        ('::', '::'),
        ('::1', '::1'),
    ],
)
@pytest.mark.parametrize('proxy_enabled', [False, True])
def test_effective_ip_drives_profiler_and_acp_without_reading_config_files(
    monkeypatch,
    ip,
    expected,
    proxy_enabled,
):
    server_app, _ = register_extension('127.0.0.1', trust_xheaders=True)
    # Model the effective value, including an override of the original config.
    server_app.ip = ip
    host = '127.0.0.1' if proxy_enabled else expected
    monkeypatch.setattr('builtins.open', lambda *_args, **_kwargs: pytest.fail('must use effective configuration'))
    proxy_checks = []

    def detect_proxy(*_args):
        proxy_checks.append(True)
        return proxy_enabled

    monkeypatch.setattr(handlers, 'check_jupyter_server_proxy_installed', detect_proxy)
    monkeypatch.setattr(handlers, 'wait_profiler_server', AsyncMock())
    monkeypatch.setattr(handlers, 'ensure_mindstudio_insight_dir', lambda: '/test-cache')
    monkeypatch.setattr(handlers, 'get_process_env', lambda: {})
    monkeypatch.setattr(handlers.os.path, 'isfile', lambda _path: True)
    monkeypatch.setattr(handlers.os, 'access', lambda *_args: True)
    monkeypatch.setattr(handlers.os, 'chmod', lambda *_args: None)
    monkeypatch.setattr(handlers, '_bundled_node_path', lambda _path: '/bundle/node')
    monkeypatch.setattr(handlers.subprocess, 'run', lambda *_args, **_kwargs: NodeVersionResult())
    monkeypatch.setattr(handlers, '_acp_port_ready', lambda *_args: True)
    allocated_hosts = []
    spawned = []

    def allocate(bind_host, *_args):
        allocated_hosts.append(bind_host)
        return 9009 + len(allocated_hosts)

    def spawn(command, **options):
        spawned.append((command, options))
        return FakeProcess()

    monkeypatch.setattr(handlers, 'find_available_port', allocate)
    monkeypatch.setattr(handlers.subprocess, 'Popen', spawn)
    response = types.SimpleNamespace(
        settings=server_app.web_app.settings,
        application=server_app.web_app,
        request=types.SimpleNamespace(
            protocol='http',
            host='127.0.0.1:8888',
            headers={'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'notebooks.example.com'},
        ),
    )
    response.finish = lambda body: setattr(response, 'body', json.loads(body))
    response.set_status = lambda status: pytest.fail(f'unexpected HTTP status {status}')
    get = getattr(handlers.IFrameConfigHandler.get, '__wrapped__', handlers.IFrameConfigHandler.get)
    asyncio.run(get(response))

    assert proxy_checks == [True]
    assert allocated_hosts == [host, host]
    assert len(spawned) == 2
    profiler, acp = spawned[0], spawned[1]
    assert profiler[0][profiler[0].index('--wsHost') + 1] == host
    assert acp[0][acp[0].index('--host') + 1] == host
    assert acp[0][acp[0].index('--allowed-origin') + 1] == 'https://notebooks.example.com'
    assert '--capability-token' not in acp[0]
    token = acp[1]['env']['ACP_CAPABILITY_TOKEN']
    assert token and response.body['acpCapabilityToken'] == token
    assert response.body['acpStatus'] == 'starting'
    assert response.body['acpNodeVersion'] == '22.14.0'
    assert response.body['proxy'] is proxy_enabled
    assert response.body['port'] == 9010
    assert response.body['acpPort'] == 9011
    server_id = response.body['profilerServerId']
    assert server_id in handlers.profiler_process
    assert handlers.acp_capability_tokens[server_id] == token
    assert handlers.acp_endpoints[server_id] == (host, 9011)


@pytest.mark.parametrize('host,family', [('127.0.0.1', 'AF_INET'), ('::1', 'AF_INET6'), ('::', 'AF_INET6')])
def test_port_allocation_uses_listener_address_family(monkeypatch, host, family):
    bound = []

    class Socket:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            pass

        def bind(self, address):
            bound.append(address)

    def create(address_family, kind):
        assert address_family == getattr(handlers.socket, family)
        assert kind == handlers.socket.SOCK_STREAM
        return Socket()

    monkeypatch.setattr(handlers.socket, 'socket', create)
    assert handlers.find_available_port(host, 9010) == 9010
    assert bound == [(host, 9010)]


@pytest.mark.parametrize(
    'host,probe_host',
    [
        ('0.0.0.0', '127.0.0.1'),
        ('::', '::1'),
        ('::0', '::1'),
        ('::1', '::1'),
    ],
)
def test_acp_probe_preserves_listener_address_family(monkeypatch, host, probe_host):
    probes = []

    def connect(address, timeout):
        probes.append((address, timeout))
        return nullcontext()

    monkeypatch.setattr(handlers.socket, 'create_connection', connect)
    assert handlers._acp_port_ready(host, 9011)
    assert probes == [((probe_host, 9011), 0.2)]
