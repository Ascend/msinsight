"""Verify server preparation and bundled Python dependency policies."""

import importlib.util
import sys
from pathlib import Path

import pytest

from test_rag_development import load_top_build_module


def test_online_server_allows_source_preparation_and_python_install(monkeypatch, tmp_path):
    top = load_top_build_module()
    monkeypatch.setattr(top, "PROJECT_PATH", str(tmp_path))
    (tmp_path / "server").mkdir()
    commands = []

    def execute(command, *_):
        commands.append(command)
        # Stop before output normalization: native compilation is not part of this test.
        return 0 if len(commands) == 1 else 1

    monkeypatch.setattr(top, "exec_command", execute)
    assert top.build_server() == 1
    assert commands == [
        [top.Const.PYTHON, "preprocess_third_party.py"],
        [top.Const.PYTHON, "build.py", "build"],
    ]


@pytest.mark.parametrize("low_memory", [False, True])
def test_server_preparation_uses_2630_policy_and_preserves_output(tmp_path, monkeypatch, caplog, low_memory):
    top = load_top_build_module()
    monkeypatch.setattr(top, "PROJECT_PATH", str(tmp_path))
    (tmp_path / "server").mkdir()
    commands = []

    def execute(command, workdir, module):
        commands.append(command)
        assert Path(workdir) == tmp_path / "server" / "build"
        assert module == "server"
        if len(commands) == 2:
            output = tmp_path / "server/output/native/bin"
            (output / "runtime").mkdir(parents=True)
            (output / "profiler_server").write_bytes(b"test binary")
            (output / "runtime/fixture.txt").write_text("runtime", encoding="utf-8")
        return 0

    monkeypatch.setattr(top, "exec_command", execute)
    caplog.set_level("INFO")
    build = top.build_server_low_memory if low_memory else top.build_server
    assert build() == 0
    expected_build = [top.Const.PYTHON, "build.py", "build"]
    if low_memory:
        expected_build.extend(["--jobs", "2"])
    assert commands == [[top.Const.PYTHON, "preprocess_third_party.py"], expected_build]
    assert all("--offline" not in command and "--no-install" not in command for command in commands)
    assert "not a strictly offline build" in caplog.text
    target = tmp_path / "server/output/build/server"
    assert (target / "profiler_server").read_bytes() == b"test binary"
    assert (target / "runtime/fixture.txt").read_text(encoding="utf-8") == "runtime"


@pytest.mark.parametrize("low_memory", [False, True])
def test_preparation_failure_stops_before_compilation(tmp_path, monkeypatch, low_memory):
    top = load_top_build_module()
    monkeypatch.setattr(top, "PROJECT_PATH", str(tmp_path))
    (tmp_path / "server").mkdir()
    commands = []
    monkeypatch.setattr(top, "exec_command", lambda command, *_: commands.append(command) or 17)
    build = top.build_server_low_memory if low_memory else top.build_server
    assert build() == 1
    assert commands == [[top.Const.PYTHON, "preprocess_third_party.py"]]
    assert not (tmp_path / "server/output/build").exists()


def test_build_help_explains_server_network_exception(monkeypatch, capsys):
    top = load_top_build_module()
    monkeypatch.setattr(sys, "argv", ["build.py", "--help"])
    with pytest.raises(SystemExit) as exit_info:
        top.parse_args()
    assert exit_info.value.code == 0
    output = " ".join(capsys.readouterr().out.split())
    assert "MSINSIGHT_RAG_BUILD_MODE=0" in output
    assert "may still access the network" in output
    assert "not a strictly offline build" in output


def test_development_server_build_installs_python_dependencies() -> None:
    top_level = (Path(__file__).parent / "build.py").read_text(encoding="utf-8")
    server_build = (Path(__file__).parents[1] / "server" / "build" / "build.py").read_text(encoding="utf-8")
    preprocess = (Path(__file__).parents[1] / "server" / "build" / "preprocess_third_party.py").read_text(
        encoding="utf-8"
    )
    server_library = (Path(__file__).parents[1] / "server" / "msinsight" / "CMakeLists.txt").read_text(encoding="utf-8")
    sqlite_library = (Path(__file__).parents[1] / "server" / "third_party" / "sqlite" / "CMakeLists.txt").read_text(
        encoding="utf-8"
    )
    server_cmake = (Path(__file__).parents[1] / "server" / "CMakeLists.txt").read_text(encoding="utf-8")

    assert "def build_server_low_memory" in top_level
    assert "preprocess_command.append('--offline')" not in top_level
    assert "return build_server(jobs=2)" in top_level
    assert "cmd_list.insert(1, '--offline')" in top_level
    assert "cmd_list.append('--offline')" not in top_level
    assert "if context.rag is not None:" in top_level
    assert "for name, builder in [('server', server_builder), ('frontend', frontend_builder)]" in top_level
    assert "allow_dependency_install and pip_install_third_party" in server_build
    assert "        '--target'," not in server_build
    assert "[python_interpreter_path, '-m', 'pip', 'check']" in server_build
    assert "['cmake', '--build', '.', '-j', str(jobs)]" in server_build
    assert "shutil.copytree(os.path.join(SCRIPTS_DIR, 'MemSnapDump')" in server_build
    assert "shutil.move(os.path.join(SCRIPTS_DIR, 'MemSnapDump')" not in server_build
    assert "Strict offline mode is not supported" in preprocess
    assert "urlretrieve" in preprocess  # Both server paths retain the 26.3.0 download fallback.
    for symbol in ("__stack_chk_fail", "__stack_chk_fail_local", "__stack_chk_guard"):
        assert symbol in server_library
        assert symbol in sqlite_library
    assert 'ENV{MSINSIGHT_SERVER_DATABASE_VERSION}' in server_cmake
    assert 'MATCHES "^[0-9]+$"' in server_cmake
    assert "COMPILE_TIME_LENGTH EQUAL 10" in server_cmake


def test_packaged_python_installs_into_copied_interpreter_and_checks_dependencies(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = Path(__file__).parents[1] / "server" / "build" / "build.py"
    spec = importlib.util.spec_from_file_location("insight_server_build_test", path)
    assert spec is not None and spec.loader is not None
    server = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(server)
    monkeypatch.setattr(server, "IS_WINDOWS", True)
    monkeypatch.setattr(server, "OUTPUT_DIR", str(tmp_path))
    commands = []
    monkeypatch.setattr(server, "execute_cmd", lambda cmd, cwd: commands.append(cmd) or 0)

    assert server.pip_install_third_party_for_cluster_analysis() == 0
    python = str(tmp_path / "win_mingw64" / "bin" / "python" / "python.exe")
    assert commands[0][:5] == [python, "-m", "pip", "install", "-r"]
    assert "--target" not in commands[0]
    assert commands[1] == [python, "-m", "pip", "check"]

    monkeypatch.setattr(server, "execute_cmd", lambda cmd, cwd: 1 if cmd[-1] == "check" else 0)
    assert server.pip_install_third_party_for_cluster_analysis() == 1
