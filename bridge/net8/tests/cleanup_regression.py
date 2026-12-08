# SPDX-License-Identifier: AGPL-3.0-or-later
"""Bounded regression of a freshly built net8 harness; no real integration flags."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--dll', action='append', required=True)
p.add_argument('--bridge', type=Path, required=True)
p.add_argument('--evidence', type=Path, required=True)
a = p.parse_args()
a.evidence.mkdir(parents=True, exist_ok=True)
owned = Path(tempfile.mkdtemp(prefix='net8-cleanup-regression-')).resolve()
workspace = owned / 'workspace'
workspace.mkdir()
sentinel = owned / 'outside-sentinel.txt'
sentinel.write_text('must survive', encoding='utf-8')

def remove_owned(target):
    resolved = target.resolve(strict=True)
    if not resolved.is_relative_to(workspace.resolve()) or resolved == workspace:
        raise RuntimeError('Refusing cleanup outside owned test workspace: ' + str(resolved))
    shutil.rmtree(resolved)

try:
    fixture = workspace / 'fixture'
    shutil.copytree(a.bridge.resolve(), fixture, ignore=shutil.ignore_patterns('bin', 'obj'))
    golden = fixture / 'net8/tests/json-golden.txt'
    golden.write_text('deliberately wrong | null\n' + golden.read_text(encoding='utf-8'), encoding='utf-8')
    for dll_arg in a.dll:
        dll = Path(dll_arg).resolve(strict=True)
        for case in ('missing-bridge', 'runtime', 'setup', 'assertion', 'normal'):
            case_root = workspace / (dll.parent.name + '-' + case)
            case_root.mkdir()
            temp = case_root / 'temp'
            temp.mkdir()
            bridge = a.bridge.resolve()
            if case == 'missing-bridge':
                bridge = case_root / 'missing'
            elif case == 'runtime':
                bridge = case_root / 'empty-bridge'
                bridge.mkdir()
            elif case == 'setup':
                temp = case_root / 'file-not-directory'
                temp.write_text('blocked', encoding='utf-8')
            elif case == 'assertion':
                bridge = fixture
            env = dict(os.environ, TEMP=str(temp), TMP=str(temp))
            cmd = ['dotnet', str(dll), '--bridge', str(bridge)]
            if case == 'assertion':
                cmd.append('--adapters-only')
            start = time.monotonic()
            # run's timeout kills/waits only for this exact child, never a process-name sweep.
            result = subprocess.run(cmd, env=env, cwd=case_root, capture_output=True, timeout=120)
            output = (result.stdout + result.stderr).decode('utf-8', errors='replace')
            (a.evidence / (case_root.name + '.log')).write_text(output, encoding='utf-8')
            assert result.returncode == (0 if case == 'normal' else 1), (case, result.returncode, output)
            if case in ('missing-bridge', 'runtime', 'setup'):
                assert 'NET8 HARNESS: ERROR' in output and 'Exception' in output, output
            else:
                assert 'NET8 HARNESS: ERROR' not in output, output
                assert ('NET8 ADAPTERS: PASS' if case == 'normal' else 'NET8 ADAPTERS: FAIL') in output
            assert not list(case_root.rglob('aiwb-harness-*')), case_root
            assert sentinel.read_text(encoding='utf-8') == 'must survive'
            print(f'{case_root.name}: PASS exit={result.returncode} seconds={time.monotonic()-start:.2f}', flush=True)
            remove_owned(case_root)
    remove_owned(fixture)
    assert sentinel.read_text(encoding='utf-8') == 'must survive'
finally:
    # Keep evidence on failure; remove only known empty parents on success.
    if not any(workspace.iterdir()):
        workspace.rmdir()
        sentinel.unlink()
        owned.rmdir()
    else:
        print('Retained diagnostic workspace:', owned)
