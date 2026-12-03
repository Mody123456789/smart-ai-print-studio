"""Packaging CLI routing without invoking npm or PyInstaller."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace

import pytest


ROOT = Path(__file__).resolve().parents[1]


def load_builder():
    spec = importlib.util.spec_from_file_location('_smartprint_build_options', ROOT / 'scripts/build_desktop.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_default_distribution_path_remains_the_existing_dist_folder():
    builder = load_builder()
    assert builder.parse_args([]).distpath == ROOT / 'dist'


def test_custom_distribution_path_is_forwarded_and_reported(monkeypatch, tmp_path, capsys):
    builder = load_builder()
    requested = tmp_path / 'side by side build'
    spec = tmp_path / 'test.spec'
    calls = []
    monkeypatch.setattr(builder.os.path, 'exists', lambda _path: True)
    monkeypatch.setattr(builder, 'create_pyinstaller_spec', lambda **_kwargs: str(spec))
    monkeypatch.setattr(builder.subprocess, 'run', lambda command, **kwargs: (
        calls.append((command, kwargs)) or SimpleNamespace(returncode=0)))

    with pytest.raises(SystemExit) as exited:
        builder.main(['--skip-frontend', '--distpath', str(requested)])

    assert exited.value.code == 0
    assert len(calls) == 1, 'Skipping the frontend must only invoke PyInstaller'
    command, kwargs = calls[0]
    assert command[command.index('--distpath') + 1] == str(requested.resolve())
    assert command[-1] == str(spec)
    assert kwargs['cwd'] == str(ROOT)
    assert str(requested / 'SmartPrintStudio' / 'SmartPrintStudio.exe') in capsys.readouterr().out


def test_relative_distribution_path_is_resolved_before_the_build_changes_working_directory(monkeypatch, tmp_path):
    builder = load_builder()
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(builder.os.path, 'exists', lambda _path: True)
    monkeypatch.setattr(builder, 'create_pyinstaller_spec', lambda **_kwargs: 'test.spec')
    calls = []
    monkeypatch.setattr(builder.subprocess, 'run', lambda command, **_kwargs: (
        calls.append(command) or SimpleNamespace(returncode=0)))

    with pytest.raises(SystemExit):
        builder.main(['--skip-frontend', '--distpath', 'alternate'])

    assert calls[0][calls[0].index('--distpath') + 1] == str(tmp_path / 'alternate')
