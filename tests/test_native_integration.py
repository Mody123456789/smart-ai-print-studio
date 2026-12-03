import json
from pathlib import Path
from unittest.mock import Mock

import pytest

from launcher import native_orca
from launcher.orca_profile import _read_config


def test_packaged_server_starts_without_console_streams(monkeypatch):
    import sys
    from launcher import app as desktop

    server = Mock()
    factory = Mock(return_value=server)
    monkeypatch.setattr(desktop.uvicorn, 'Server', factory)
    monkeypatch.setattr(sys, 'stdout', None)
    monkeypatch.setattr(sys, 'stderr', None)
    desktop.DesktopServerThread('127.0.0.1', 8123).run()
    config = factory.call_args.args[0]
    assert config.log_config is None
    server.run.assert_called_once()


def test_device_url_rejects_non_local_servers():
    assert native_orca.device_url('http://127.0.0.1:8010/') == 'http://127.0.0.1:8010/?mode=device'
    with pytest.raises(ValueError):
        native_orca.device_url('https://example.com')


def test_native_launch_preserves_paths_and_sets_device_url(tmp_path, monkeypatch):
    exe = tmp_path / 'orca-slicer.exe'
    exe.touch()
    model = tmp_path / 'edited plate.3mf'
    model.touch()
    monkeypatch.setenv('SMARTPRINT_ORCA_EXE', str(exe))
    monkeypatch.setenv('LOCALAPPDATA', str(tmp_path))
    monkeypatch.setattr(native_orca, '_process', None)
    process = Mock(pid=123)
    popen = Mock(return_value=process)
    monkeypatch.setattr(native_orca.subprocess, 'Popen', popen)
    result = native_orca.launch_native('http://127.0.0.1:8123', str(model))
    assert result['pid'] == 123
    args, kwargs = popen.call_args
    assert args[0][-1] == str(model.resolve())
    assert '--datadir' in args[0]
    assert kwargs['env']['SMARTPRINT_DEVICE_URL'] == 'http://127.0.0.1:8123/?mode=device'
    assert kwargs['env']['SMARTPRINT_DEVICE_PLUGIN'] == '1'
    assert Path(args[0][2]).is_dir()
    conf = _read_config(Path(args[0][2]) / 'OrcaSlicer.conf')
    assert conf['presets']['machine'] == 'SmartPrint Marlin'


def test_local_device_plugin_has_exact_url_and_no_extra_permissions(tmp_path):
    import json
    from launcher.orca_plugin import install_device_page
    directory = install_device_page(tmp_path, 'http://127.0.0.1:8123/?mode=device')
    source = (directory/'smartprint_device.py').read_text(encoding='utf8')
    compile(source, str(directory/'smartprint_device.py'), 'exec')
    assert 'PagesPluginCapabilityBase' in source
    assert 'http://127.0.0.1:8123/?mode=device' in source
    assert json.loads((directory/'.install_state.json').read_text())['permissions']=={}


def test_empty_native_profile_uses_standalone_orca_marlin_presets(tmp_path):
    from launcher.orca_profile import bootstrap_native_profile

    assert bootstrap_native_profile(tmp_path, {'bed_x': 250, 'bed_y': 210, 'bed_z': 210})
    conf = _read_config(tmp_path / 'OrcaSlicer.conf')
    selections = conf['orca_presets'][0]
    assert conf['firstguide']['finish'] is True
    assert selections == {'machine': 'SmartPrint Marlin', 'process': 'SmartPrint Process',
                          'filament': 'SmartPrint Filament'}
    presets = {}
    for kind, name in selections.items():
        path = tmp_path / 'user' / 'default' / kind / f'{name}.json'
        preset = json.loads(path.read_text())
        assert preset['name'] == path.stem
        assert preset['inherits'] == ''
        assert preset['version'] == '0.1.0'
        assert preset['instantiation'] == 'true'
        presets[kind] = preset
    assert presets['machine']['gcode_flavor'] == 'marlin'
    assert presets['machine']['printable_area'] == ['0x0', '250x0', '250x210', '0x210']
    assert presets['machine']['default_print_profile'] == selections['process']
    assert presets['machine']['default_filament_profile'] == [selections['filament']]
    assert presets['process']['compatible_printers'] == [selections['machine']]
    assert presets['filament']['compatible_printers'] == [selections['machine']]
    before = {str(path): path.read_bytes() for path in tmp_path.rglob('*') if path.is_file()}
    assert not bootstrap_native_profile(tmp_path, {'bed_x': 500})
    assert before == {str(path): path.read_bytes() for path in tmp_path.rglob('*') if path.is_file()}


def test_default_only_native_profile_preserves_preferences(tmp_path):
    from launcher.orca_profile import bootstrap_native_profile

    path = tmp_path / 'OrcaSlicer.conf'
    path.write_text(json.dumps({'app': {'language': 'de_DE', 'dark_color_mode': '1'},
                                'presets': {'machine': 'Default Printer'}}) +
                    '\n# MD5 checksum OLD\n')
    assert bootstrap_native_profile(tmp_path)
    conf = _read_config(path)
    assert conf['app']['language'] == 'de_DE'
    assert conf['app']['dark_color_mode'] == '1'


def test_configured_native_profile_is_not_modified(tmp_path):
    from launcher.orca_profile import bootstrap_native_profile

    path = tmp_path / 'OrcaSlicer.conf'
    original = '{"presets":{"machine":"My tuned Marlin"}}\n# MD5 checksum KEEP\n'
    path.write_text(original)
    assert not bootstrap_native_profile(tmp_path)
    assert path.read_text() == original
    assert not (tmp_path / 'user').exists()


def test_existing_native_user_preset_is_not_modified(tmp_path):
    from launcher.orca_profile import bootstrap_native_profile

    directory = tmp_path / 'user' / 'default' / 'machine'
    directory.mkdir(parents=True)
    path = directory / 'My printer.json'
    original = '{"name":"My printer","version":"2.5.2"}'
    path.write_text(original)
    assert not bootstrap_native_profile(tmp_path)
    assert path.read_text() == original
    assert not (tmp_path / 'OrcaSlicer.conf').exists()
