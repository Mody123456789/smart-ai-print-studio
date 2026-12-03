"""Verify the real extracted installer against the already verified release."""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / 'docs/verification/updated-installer'
BUNDLE = ROOT / 'dist/stability-update/SmartPrintStudio'
INSTALLER = ROOT / 'dist/installer/SmartPrintAI-Setup-2.0.0-stability-update.exe'
EXTRACTED = ROOT / '.unlazy/updated-installer/extracted/{app}'
RELEASE_SHA256 = 'bd478d4741be92faa6a560e81c8098bc974182242648dc7d0adcbc4d088eb8c1'


def sha256(path):
    checksum = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            checksum.update(block)
    return checksum.hexdigest()


def files(root):
    return {str(path.relative_to(root)).replace('\\', '/'): path
            for path in root.rglob('*') if path.is_file()}


def main():
    assert INSTALLER.is_file() and INSTALLER.stat().st_size > 1024 * 1024
    with INSTALLER.open('rb') as stream:
        assert stream.read(2) == b'MZ', 'Installer is not a Windows executable'
    assert sha256(BUNDLE / 'SmartPrintStudio.exe') == RELEASE_SHA256
    build_log = (EVIDENCE / 'iscc-build.log').read_text(encoding='utf-8-sig')
    assert 'Successful compile' in build_log, 'Compiler did not finish successfully'
    assert str(BUNDLE / 'SmartPrintStudio.exe') in build_log, 'Compiler did not use the updated bundle'
    if sys.argv[1:] == ['--build-only']:
        print('UPDATED_INSTALLER_BUILD_VERIFIED')
        return
    assert not sys.argv[1:], 'Unsupported verification arguments'
    assert EXTRACTED.is_dir(), 'Extract the real installer before verification'
    source_files, output_files = files(BUNDLE), files(EXTRACTED)
    assert source_files and source_files.keys() == output_files.keys(), {
        'missing': sorted(source_files.keys() - output_files.keys())[:30],
        'extra': sorted(output_files.keys() - source_files.keys())[:30],
    }
    manifest = {}
    for name, source in source_files.items():
        output = output_files[name]
        assert source.stat().st_size == output.stat().st_size, name
        digest = sha256(source)
        assert digest == sha256(output), f'Installer payload differs: {name}'
        manifest[name] = {'bytes': source.stat().st_size, 'sha256': digest}
    before = json.loads((EVIDENCE / 'installed-state-before.json').read_text(encoding='utf-8-sig'))
    after = json.loads((EVIDENCE / 'installed-state-after.json').read_text(encoding='utf-8-sig'))
    assert before == after, 'Existing installation registry changed'
    before_exe = json.loads((EVIDENCE / 'installed-exe-before.json').read_text(encoding='utf-8-sig'))
    assert sha256(Path(before_exe['Path'])).casefold() == before_exe['Hash'].casefold(), 'Installed executable changed'
    installer_digest = sha256(INSTALLER)
    report = {'passed': True, 'installer': str(INSTALLER), 'bytes': INSTALLER.stat().st_size,
              'sha256': installer_digest, 'source_bundle': str(BUNDLE), 'release_exe_sha256': RELEASE_SHA256,
              'payload_files': len(manifest), 'payload_bytes': sum(item['bytes'] for item in manifest.values()),
              'all_payload_files_identical': True, 'existing_install_unchanged': True,
              'installer_executed': False, 'validation_method': 'extract final installer; compare complete path/size/SHA256 manifest',
              'manifest': manifest}
    (EVIDENCE / 'installer-verification.json').write_text(json.dumps(report, indent=2), encoding='utf8')
    INSTALLER.with_suffix('.exe.sha256').write_text(f'{installer_digest}  {INSTALLER.name}\n', encoding='ascii')
    print(f'UPDATED_INSTALLER_VERIFIED: {len(manifest)} files; {INSTALLER.stat().st_size} bytes; sha256={installer_digest}')


if __name__ == '__main__':
    main()
