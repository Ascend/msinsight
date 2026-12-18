"""Real Tornado request/disconnect checks; run with Jupyter/Tornado preloaded."""

import asyncio
import json
import types

import pytest

from test_handlers_lifecycle import handlers, isolate_handler_state

testing = pytest.importorskip('tornado.testing')
web = pytest.importorskip('tornado.web')
httputil = pytest.importorskip('tornado.httputil')


class HttpStartupTests(testing.AsyncHTTPTestCase):
    def setUp(self):
        self.patch = pytest.MonkeyPatch()
        isolate_handler_state(self.patch)
        self.patch.setattr(handlers, 'get_process_env', lambda: {})
        self.patch.setattr(handlers, 'ensure_mindstudio_insight_dir', lambda: '/test-cache')
        self.patch.setattr(handlers.os.path, 'isfile', lambda _path: True)
        self.patch.setattr(handlers.os, 'access', lambda *_args: True)
        self.patch.setattr(handlers.os, 'chmod', lambda *_args: None)
        self.patch.setattr(handlers, '_bundled_node_path', lambda _path: '/test/node')
        self.patch.setattr(handlers, '_node_version', lambda *_args: (22, 14, 0))
        self.patch.setattr(handlers, '_acp_port_ready', lambda *_args: True)
        self.children, self.stopped = [], []
        self.reached, self.cleaned = asyncio.Event(), asyncio.Event()

        def spawn(*_args, **_kwargs):
            child = types.SimpleNamespace(exit_code=None)
            child.poll = lambda: child.exit_code
            self.children.append(child)
            return child

        def stop(child):
            if child is not None:
                child.exit_code = 0
                self.stopped.append(child)
                self.io_loop.add_callback(self.cleaned.set)

        async def ready(*_args):
            return None

        self.patch.setattr(handlers.subprocess, 'Popen', spawn)
        self.patch.setattr(handlers, '_terminate_process', stop)
        self.patch.setattr(handlers, 'wait_profiler_server', ready)
        super().setUp()

    def get_app(self):
        # Exercise actual handler initialization and connection-close callbacks.
        # Authentication policy is unchanged; these requests represent a signed-in user.
        class SignedInConfig(handlers.IFrameConfigHandler):
            def prepare(self):
                pass

            def get_current_user(self):
                return 'test-user'

        class SignedInTerminate(handlers.TerminateProfilerHandler):
            def prepare(self):
                pass

            def get_current_user(self):
                return 'test-user'

        self.patch.setattr(handlers, 'IFrameConfigHandler', SignedInConfig)
        self.patch.setattr(handlers, 'TerminateProfilerHandler', SignedInTerminate)
        app = web.Application(base_url='/user/alice/')
        handlers.setup_handlers(app, types.SimpleNamespace(ip='127.0.0.1'))
        return app

    def tearDown(self):
        async def cleanup():
            for server_id in list(handlers.profiler_process):
                await handlers.terminate_profiler_server(server_id)
            if handlers.cleanup_tasks:
                await asyncio.gather(*list(handlers.cleanup_tasks.values()))

        try:
            self.io_loop.run_sync(cleanup)
            super().tearDown()
        finally:
            self.patch.undo()

    @testing.gen_test
    async def test_real_routes_return_acp_fields_and_terminate_pair(self):
        response = await self.http_client.fetch(
            self.get_url('/user/alice/mindstudio_insight_jupyterlab/get_iframe_config')
        )
        payload = json.loads(response.body)
        assert payload['acpStatus'] == 'starting'
        assert payload['acpCapabilityToken']
        assert payload['proxy'] is False
        url = self.get_url('/user/alice/mindstudio_insight_jupyterlab/terminate_profiler_server')
        response = await self.http_client.fetch(url + '?profilerServerId=' + payload['profilerServerId'])
        assert json.loads(response.body)['status'] == 'terminated'
        assert len(self.stopped) == 2
        assert not handlers.profiler_process and not handlers.acp_process

    @testing.gen_test
    async def test_socket_disconnect_cancels_startup_and_reclaims_process(self):
        async def waiting(*_args):
            self.reached.set()
            await asyncio.Event().wait()

        self.patch.setattr(handlers, 'wait_profiler_server', waiting)
        reader, writer = await asyncio.open_connection('127.0.0.1', self.get_http_port())
        writer.write(
            b'GET /user/alice/mindstudio_insight_jupyterlab/get_iframe_config HTTP/1.1\r\nHost: localhost\r\n\r\n'
        )
        await writer.drain()
        await asyncio.wait_for(self.reached.wait(), 2)
        writer.close()
        await writer.wait_closed()
        await asyncio.wait_for(self.cleaned.wait(), 2)
        if handlers.cleanup_tasks:
            await asyncio.gather(*list(handlers.cleanup_tasks.values()))
        assert len(self.children) == 1 and self.stopped == self.children
        assert not handlers.profiler_process and not handlers.acp_process

    def test_proxy_detection_uses_effective_routes_including_subclasses(self):
        LocalProxyHandler = type(
            'LocalProxyHandler', (web.RequestHandler,), {'__module__': 'jupyter_server_proxy.handlers'}
        )
        DerivedProxyHandler = type('DerivedProxyHandler', (LocalProxyHandler,), {})
        app = web.Application([(r'/user/alice/proxy/.*', DerivedProxyHandler)], base_url='/user/alice/')
        request = httputil.HTTPServerRequest(
            start_line=httputil.RequestStartLine('GET', '/', 'HTTP/1.1'),
            headers=httputil.HTTPHeaders({'Host': 'localhost:8888'}),
        )
        request.protocol = 'http'
        assert handlers.check_jupyter_server_proxy_installed(app, request)
        assert not handlers.check_jupyter_server_proxy_installed(web.Application(base_url='/user/alice/'), request)

    @testing.gen_test
    async def test_request_deadline_returns_504_and_reclaims_process(self):
        async def waiting(*_args):
            await asyncio.Event().wait()

        self.patch.setattr(handlers, 'wait_profiler_server', waiting)
        self.patch.setattr(handlers, 'STARTUP_TIMEOUT', 0.05)
        response = await self.http_client.fetch(
            self.get_url('/user/alice/mindstudio_insight_jupyterlab/get_iframe_config'),
            raise_error=False,
        )
        assert response.code == 504
        assert 'error' in json.loads(response.body)
        await asyncio.wait_for(self.cleaned.wait(), 2)
        if handlers.cleanup_tasks:
            await asyncio.gather(*list(handlers.cleanup_tasks.values()))
        assert self.stopped == self.children
        assert not handlers.profiler_ports
