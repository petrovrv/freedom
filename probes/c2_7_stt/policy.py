# SPDX-License-Identifier: AGPL-3.0-or-later
"""C2-7 0.1.5: fixed, silence-only evaluation contract. No dispatch on import."""
import hashlib
import math
import os
import stat
from pathlib import Path

IMAGE = 'ghcr.io/speaches-ai/speaches@sha256:21e3df06d842fb7802ab470dd77c25f0e8c0d22950e8d8c6ae886e851af53ef8'
REVISION = '536b0662742c02347bc0e980a01041f333bce120'
REPOSITORY = 'models--Systran--faster-whisper-small'
MODEL_VOLUME = 'whisper_hf-cache'
MODEL_ROOT = Path('/var/lib/docker/volumes/whisper_hf-cache/_data') / REPOSITORY
SNAPSHOT = '/model/snapshots/' + REVISION
PYTHON = '/home/ubuntu/speaches/.venv/bin/python'
RAM = 3 * 1024**3
PCM = bytes(64000)  # 32000 signed little-endian int16 samples, 16 kHz, mono.
FIXTURE_HASH = hashlib.sha256(PCM).hexdigest()
APPROVAL = 'C2-7-REVIEWED-SILENCE-ONLY-EXECUTION-APPROVED'
LABEL = 'org.freedom.c2-7'


# Sanitized Config.Env metadata from the exact pinned image; not a runtime test.
# No wildcard names, ambient host values or configurable environment input.
IMAGE_ENV = {
    'PATH': '/home/ubuntu/speaches/.venv/bin:/home/ubuntu/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    'HOME': '/home/ubuntu',
    'UVICORN_HOST': '0.0.0.0', 'UVICORN_PORT': '8000',
    'HF_HUB_ENABLE_HF_TRANSFER': '0', 'DO_NOT_TRACK': '1',
    'GRADIO_ANALYTICS_ENABLED': 'False', 'DISABLE_TELEMETRY': '1',
    'HF_HUB_DISABLE_TELEMETRY': '1',
}
PROBE_ENV = IMAGE_ENV | {
    'PATH': '/usr/local/bin:/usr/bin:/bin',
    'HOSTNAME': 'c2-7-stt-probe',
    'HOME': '/tmp/home', 'HF_HOME': '/tmp/cache',
    'HF_HUB_CACHE': '/tmp/cache/hub', 'XDG_CACHE_HOME': '/tmp/cache',
    'TRANSFORMERS_CACHE': '/tmp/cache/transformers',
    'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1',
    'OMP_NUM_THREADS': '2', 'OPENBLAS_NUM_THREADS': '2',
    'MKL_NUM_THREADS': '2', 'NUMEXPR_NUM_THREADS': '2',
    'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONNOUSERSITE': '1',
}


class Refused(Exception):
    """Only fixed error enums may cross the reporting boundary."""


def require(condition):
    if not condition:
        raise Refused('contract_refused')


def verify_environment(entries, expected):
    """Reject ambiguity before constructing a mapping; never expose values."""
    require(type(entries) is list and len(entries) == len(expected))
    found = {}
    for entry in entries:
        require(type(entry) is str and '=' in entry and '\x00' not in entry)
        name, value = entry.split('=', 1)
        require(name in expected and name not in found)
        require(value == expected[name])
        found[name] = value
    require(found == expected)


def contained_repository(root):
    """Read metadata only; preserve links. Reject special files and escaped links.

    This is not a lock against another privileged writer. Repeat inside the bind.
    The existing cache must remain quiescent throughout the agreed quiet window.
    """
    root = Path(root)
    require(root.is_absolute() and not root.is_symlink())
    canonical = root.resolve(strict=True)
    require(canonical == root)
    def walk_error(error):
        raise Refused('contract_refused') from error

    seen = 0
    for parent, directories, files in os.walk(root, followlinks=False, onerror=walk_error):
        for name in directories + files:
            seen += 1
            require(seen <= 256)
            item = Path(parent) / name
            target = item.resolve(strict=True)
            require(target.is_relative_to(canonical))
            mode = target.stat().st_mode
            require(stat.S_ISREG(mode) or stat.S_ISDIR(mode))
            if item.is_symlink():
                require(stat.S_ISREG(mode))  # No directory links/cycles.
    snapshot = root / 'snapshots' / REVISION
    for name in ('model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt'):
        item = snapshot / name
        require(item.is_file() and item.resolve(strict=True).is_relative_to(root))
        require(os.access(item, os.R_OK))
    require((snapshot / 'model.bin').stat().st_size == 483546902)
    require((root / 'refs' / 'main').read_text().strip() == REVISION)
    return snapshot


def cgroup_limits(root):
    root = Path(root)
    require((root / 'memory.max').read_text().strip() == str(RAM))
    require((root / 'memory.swap.max').read_text().strip() == '0')
    require((root / 'pids.max').read_text().strip() == '64')
    quota, period = map(int, (root / 'cpu.max').read_text().split())
    require(quota > 0 and period > 0 and quota == 2 * period)


def host_capacity(mem_available, load):
    require(mem_available >= 8 * 1024**3 and math.isfinite(load) and 0 <= load < 4)


def numeric_result(value):
    require(type(value) is dict and set(value) == {'load_s', 'decode_s', 'segments', 'words_present'})
    for key in ('load_s', 'decode_s'):
        require(type(value[key]) in (int, float) and math.isfinite(value[key]) and 0 <= value[key] <= 90)
    require(type(value['segments']) is int and 0 <= value['segments'] <= 10000)
    require(type(value['words_present']) is bool)
    return value


def create_args(name, token, code):
    """Only code location and fresh task identity vary. No audio/provider arguments."""
    return ['create', '--pull=never', '--name', name, '--label', LABEL + '=' + token,
            '--restart=no', '--no-healthcheck', '--network=none', '--ipc=private',
            '--cgroupns=private', '--user=65534:65534', '--read-only', '--cap-drop=ALL',
            '--security-opt=no-new-privileges', '--cpus=2', '--cpu-shares=128',
            '--memory=3g', '--memory-swap=3g', '--pids-limit=64', '--ulimit=core=0:0',
            '--shm-size=1m', '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=63m,mode=1777',
            '--log-driver=none', '--workdir=/tmp', '--hostname=c2-7-stt-probe',
            '--mount', f'type=volume,src={MODEL_VOLUME},dst=/model,volume-subpath={REPOSITORY},readonly',
            '--mount', f'type=bind,src={code},dst=/probe,readonly,bind-recursive=readonly,bind-propagation=rprivate',
            *['--env=' + key + '=' + value for key, value in PROBE_ENV.items()],
            '--entrypoint=' + PYTHON, IMAGE, '-B', '/probe/worker.py']
