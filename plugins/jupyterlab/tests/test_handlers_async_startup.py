"""Exercise interleaved startup, disconnect and cleanup without business binaries."""

import asyncio
import json
import socket
import subprocess
import sys
import threading
import types

import pytest

from test_handlers_lifecycle import handlers, isolate_handler_state


class Child:
    def __init__(self, wait_gate=None, fail_wait=False):
        self.exit_code = None
        self.terminate_calls = 0
        self.kill_calls = 0
        self.wait_calls = 0
        self.wait_gate = wait_gate
        self.fail_wait = fail_wait
        self.waiting = threading.Event()

    def poll(self):
        return self.exit_code

    def terminate(self):
        self.terminate_calls += 1

    def kill(self):
        self.kill_calls += 1

    def wait(self, timeout):
        self.wait_calls += 1
        self.waiting.set()
        if self.fail_wait:
            raise subprocess.TimeoutExpired('test-child', timeout)
        if self.wait_gate is not None:
            assert self.wait_gate.wait(2), 'test must release cleanup worker'
        self.exit_code = 0
        return 0


class Request:
    def __init__(self):
        self.settings = {'mindstudio_server_app': types.SimpleNamespace(ip='127.0.0.1')}
        self.application = types.SimpleNamespace(settings=self.settings)
        self.request = types.SimpleNamespace(protocol='http', host='localhost:8888', headers={})
        self.status = 200
        self.body = None
        self._startup_task = None
        self._client_disconnected = False

    def set_status(self, status):
        self.status = status

    def finish(self, body):
        self.body = json.loads(body)

    async def get(self):
        get = getattr(handlers.IFrameConfigHandler.get, '__wrapped__', handlers.IFrameConfigHandler.get)
        await get(self)

    def disconnect(self):
        self._client_disconnected = True
        self._startup_task.cancel()


@pytest.fixture(autouse=True)
def isolated_state(monkeypatch):
    isolate_handler_state(monkeypatch)


def prepare_spawns(monkeypatch):
    calls = []
    monkeypatch.setattr(handlers, 'check_jupyter_server_proxy_installed', lambda *_args: False)
    monkeypatch.setattr(handlers, 'get_process_env', lambda: {'PATH': 'test-path'})
    monkeypatch.setattr(handlers, 'ensure_mindstudio_insight_dir', lambda: '/test-cache')
    monkeypatch.setattr(handlers.os.path, 'isfile', lambda _path: True)
    monkeypatch.setattr(handlers.os, 'access', lambda *_args: True)
    monkeypatch.setattr(handlers.os, 'chmod', lambda *_args: None)
    monkeypatch.setattr(handlers, '_bundled_node_path', lambda _path: '/test-bundle/node')
    monkeypatch.setattr(handlers, '_node_version', lambda *_args: (22, 14, 0))

    def spawn(command, **options):
        child = Child()
        calls.append((command, options, child))
        return child

    monkeypatch.setattr(handlers.subprocess, 'Popen', spawn)
    return calls


async def drain_cleanup():
    if handlers.cleanup_tasks:
        await asyncio.gather(*list(handlers.cleanup_tasks.values()))


def test_interleaved_requests_keep_ports_tokens_and_children_paired(monkeypatch):
    calls = prepare_spawns(monkeypatch)

    async def scenario():
        arrivals = asyncio.Event()
        release = asyncio.Event()
        waiting = []

        async def ready(process, host, port, server_id):
            waiting.append((server_id, port, process))
            if len(waiting) == 2:
                arrivals.set()
            await release.wait()

        monkeypatch.setattr(handlers, 'wait_profiler_server', ready)
        first, second = Request(), Request()
        requests = [asyncio.create_task(first.get()), asyncio.create_task(second.get())]
        await asyncio.wait_for(arrivals.wait(), 2)
        assert first.body is None and second.body is None
        assert len({port for _, port, _ in waiting}) == 2
        release.set()
        await asyncio.wait_for(asyncio.gather(*requests), 2)
        one, two = first.body, second.body
        assert one['profilerServerId'] != two['profilerServerId']
        assert one['acpCapabilityToken'] != two['acpCapabilityToken']
        assert len({one['port'], two['port'], one['acpPort'], two['acpPort']}) == 4
        for payload in (one, two):
            server_id = payload['profilerServerId']
            assert payload['acpStatus'] == 'starting'
            assert handlers.profiler_ports[server_id] == payload['port']
            assert handlers.acp_endpoints[server_id] == ('127.0.0.1', payload['acpPort'])
            assert handlers.acp_capability_tokens[server_id] == payload['acpCapabilityToken']
            command, options, _ = next(call for call in calls if call[2] is handlers.acp_process[server_id])
            assert options['env']['ACP_CAPABILITY_TOKEN'] == payload['acpCapabilityToken']
            assert command[command.index('--allowed-origin') + 1] == 'http://localhost:8888'
        second_children = [
            handlers.profiler_process[two['profilerServerId']],
            handlers.acp_process[two['profilerServerId']],
        ]
        await handlers.terminate_profiler_server(one['profilerServerId'])
        assert all(child.terminate_calls == 0 for child in second_children)
        assert one['profilerServerId'] not in handlers.acp_capability_tokens
        await handlers.terminate_profiler_server(two['profilerServerId'])
        assert not handlers.profiler_process and not handlers.acp_process

    asyncio.run(scenario())


@pytest.mark.parametrize('failure', ['timeout', 'exit', 'disconnect'])
def test_failed_or_cancelled_profiler_start_only_cleans_own_session(monkeypatch, failure):
    calls = prepare_spawns(monkeypatch)
    existing = Child()
    handlers.profiler_process['existing'] = existing
    handlers.profiler_ports['existing'] = 9000

    async def scenario():
        reached = asyncio.Event()

        async def ready(*_args):
            reached.set()
            if failure == 'timeout':
                raise asyncio.TimeoutError()
            if failure == 'exit':
                raise RuntimeError('exited')
            await asyncio.Event().wait()

        monkeypatch.setattr(handlers, 'wait_profiler_server', ready)
        request = Request()
        task = asyncio.create_task(request.get())
        await asyncio.wait_for(reached.wait(), 2)
        if failure == 'disconnect':
            request.disconnect()
        await asyncio.wait_for(task, 2)
        await drain_cleanup()
        if failure == 'disconnect':
            assert request.body is None
        else:
            assert request.status == (504 if failure == 'timeout' else 503)
        assert len(calls) == 1  # ACP must not start before profiler readiness.
        assert calls[0][2].terminate_calls == 1
        assert handlers.profiler_process == {'existing': existing}
        assert handlers.profiler_ports == {'existing': 9000}
        assert existing.terminate_calls == 0

    asyncio.run(scenario())


def test_optional_node_probe_timeout_keeps_analysis_available_and_cannot_spawn_late(monkeypatch):
    calls = prepare_spawns(monkeypatch)
    probe_started, release_probe = threading.Event(), threading.Event()

    def version(*_args):
        probe_started.set()
        assert release_probe.wait(2)
        return (22, 14, 0)

    monkeypatch.setattr(handlers, '_node_version', version)
    monkeypatch.setattr(handlers, 'ACP_PREPARE_TIMEOUT', 0.03)

    async def scenario():
        async def ready(*_args):
            return None

        monkeypatch.setattr(handlers, 'wait_profiler_server', ready)
        request = Request()
        task = asyncio.create_task(request.get())
        assert await asyncio.to_thread(probe_started.wait, 1)
        try:
            await asyncio.wait_for(task, 1)
            assert request.status == 200
            assert request.body['acpStatus'] == 'start-failed'
            assert 'acpCapabilityToken' not in request.body
            assert len(calls) == 1 and calls[0][2].terminate_calls == 0
        finally:
            release_probe.set()
        await handlers.terminate_profiler_server(request.body['profilerServerId'])

    asyncio.run(scenario())
    assert len(calls) == 1


def test_disconnect_during_node_probe_has_no_late_child(monkeypatch):
    calls = prepare_spawns(monkeypatch)
    started, release = threading.Event(), threading.Event()

    def version(*_args):
        started.set()
        assert release.wait(2)
        return (22, 14, 0)

    monkeypatch.setattr(handlers, '_node_version', version)

    async def scenario():
        async def ready(*_args):
            return None

        monkeypatch.setattr(handlers, 'wait_profiler_server', ready)
        request = Request()
        task = asyncio.create_task(request.get())
        assert await asyncio.to_thread(started.wait, 1)
        try:
            request.disconnect()
            await asyncio.wait_for(task, 1)
            await drain_cleanup()
            assert request.body is None
            assert not handlers.profiler_process and not handlers.acp_process
        finally:
            release.set()

    asyncio.run(scenario())
    assert len(calls) == 1 and calls[0][2].terminate_calls == 1


def test_total_deadline_includes_environment_preparation_without_blocking_loop(monkeypatch):
    calls = prepare_spawns(monkeypatch)
    started, release = threading.Event(), threading.Event()

    def environment():
        started.set()
        assert release.wait(2)
        return {}

    monkeypatch.setattr(handlers, 'get_process_env', environment)
    monkeypatch.setattr(handlers, 'STARTUP_TIMEOUT', 0.04)

    async def scenario():
        request = Request()
        task = asyncio.create_task(request.get())
        assert await asyncio.to_thread(started.wait, 1)
        try:
            await asyncio.wait_for(task, 1)
            assert request.status == 504
            assert not calls
            await drain_cleanup()
        finally:
            release.set()

    asyncio.run(scenario())
    assert not calls


def test_repeated_and_cancelled_termination_share_cleanup_and_hold_ports(monkeypatch):
    gate = threading.Event()
    profiler, acp = Child(), Child(wait_gate=gate)
    handlers.profiler_process['one'] = profiler
    handlers.profiler_ports['one'] = 9010
    handlers.acp_process['one'] = acp
    handlers.acp_endpoints['one'] = ('127.0.0.1', 9011)
    handlers.acp_capability_tokens['one'] = 'test-token'

    async def scenario():
        first = asyncio.create_task(handlers.terminate_profiler_server('one'))
        assert await asyncio.to_thread(acp.waiting.wait, 1)
        second = asyncio.create_task(handlers.terminate_profiler_server('one'))
        try:
            first.cancel()
            with pytest.raises(asyncio.CancelledError):
                await first
            assert handlers.profiler_ports['one'] == 9010
            assert handlers.acp_endpoints['one'][1] == 9011
            assert acp.terminate_calls == 1
            assert handlers.get_acp_runtime_status('one') == 'start-failed'
        finally:
            gate.set()
        await asyncio.wait_for(second, 2)
        assert acp.terminate_calls == 1 and profiler.terminate_calls == 1
        assert not handlers.profiler_ports and not handlers.acp_endpoints
        assert not handlers.acp_capability_tokens

    asyncio.run(scenario())


def test_cleanup_failure_retains_failed_child_and_reservation_for_retry():
    profiler, acp = Child(), Child(fail_wait=True)
    handlers.profiler_process['one'] = profiler
    handlers.profiler_ports['one'] = 9010
    handlers.acp_process['one'] = acp
    handlers.acp_endpoints['one'] = ('127.0.0.1', 9011)

    async def scenario():
        with pytest.raises(subprocess.TimeoutExpired):
            await handlers.terminate_profiler_server('one')
        assert handlers.acp_process['one'] is acp
        assert handlers.acp_endpoints['one'][1] == 9011
        assert 'one' in handlers.closing_sessions
        assert 'one' not in handlers.profiler_process  # Still try the other child.
        assert acp.kill_calls == 1 and acp.wait_calls == 2
        acp.fail_wait = False
        await handlers.terminate_profiler_server('one')
        assert not handlers.acp_process and not handlers.acp_endpoints
        assert 'one' not in handlers.closing_sessions

    asyncio.run(scenario())


def test_real_tcp_readiness_exit_timeout_and_cancellation():
    async def scenario():
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.bind(('127.0.0.1', 0))
        listener.listen(1)
        port = listener.getsockname()[1]
        child = Child()
        try:
            await handlers.wait_profiler_server(child, '0.0.0.0', port, 'one', timeout=0.5)
            child.exit_code = 1
            with pytest.raises(RuntimeError):
                await handlers.wait_profiler_server(child, '127.0.0.1', port, 'one', timeout=0.5)
        finally:
            listener.close()
        child.exit_code = None
        with pytest.raises(asyncio.TimeoutError):
            await handlers.wait_profiler_server(child, '127.0.0.1', port, 'one', timeout=0.02)
        waiter = asyncio.create_task(handlers.wait_profiler_server(child, '127.0.0.1', port, 'one'))
        await asyncio.sleep(0)
        waiter.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiter

    asyncio.run(scenario())


def test_real_owned_child_is_reaped_before_registry_is_released():
    with subprocess.Popen(
        [sys.executable, '-c', 'import time; time.sleep(60)'],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=sys.platform != 'win32',
    ) as child:
        handlers.profiler_process['owned-test-child'] = child
        handlers.profiler_ports['owned-test-child'] = 9010
        try:
            asyncio.run(handlers.terminate_profiler_server('owned-test-child'))
            assert child.poll() is not None
            assert 'owned-test-child' not in handlers.profiler_process
            assert 'owned-test-child' not in handlers.profiler_ports
        finally:
            if child.poll() is None:
                child.kill()
            child.wait(timeout=5)
