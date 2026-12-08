# SPDX-License-Identifier: AGPL-3.0-or-later
"""Container payload, never imported by the host. No audio path parameter."""
import json
import os
import time
from pathlib import Path
from policy import (PCM, SNAPSHOT, cgroup_limits, contained_repository, require,
                    numeric_result)


def publish(phase, result=None):
    target = Path('/tmp/status.new')
    target.write_text(json.dumps({'phase': phase, 'result': result}))
    target.replace('/tmp/status.json')


def main():
    # Suppress library/native diagnostic output, including any decoded text.
    with open(os.devnull, 'wb') as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
    require(os.getuid() == 65534 and os.getgid() == 65534)
    status = dict(line.split(':', 1) for line in Path('/proc/self/status').read_text().splitlines() if ':' in line)
    require(status['NoNewPrivs'].strip() == '1' and status['Seccomp'].strip() == '2')
    require(int(status['CapEff'].strip(), 16) == 0)
    require(set(os.listdir('/sys/class/net')) == {'lo'})
    cgroup_limits('/sys/fs/cgroup')  # Actual limits, before importing inference code.
    contained_repository(Path('/model'))
    Path('/tmp/home').mkdir()
    Path('/tmp/cache').mkdir()
    publish('ready')
    until = time.monotonic() + 85
    while not Path('/tmp/go').exists():
        require(time.monotonic() < until)
        time.sleep(.05)
    # Repeat immediately before the import/load gate.
    cgroup_limits('/sys/fs/cgroup')
    contained_repository(Path('/model'))
    from importlib.metadata import version
    require(version('faster-whisper') == '1.1.1' and version('ctranslate2') == '4.5.0')
    publish('load')
    started = time.monotonic()
    import numpy as np
    from faster_whisper import WhisperModel
    model = WhisperModel(SNAPSHOT, device='cpu', compute_type='int8', cpu_threads=2,
                         num_workers=1, local_files_only=True)
    loaded = time.monotonic()
    publish('decode')
    samples = np.frombuffer(PCM, dtype='<i2').astype(np.float32) / 32768.0
    segments, _ = model.transcribe(samples, language='en', beam_size=1, vad_filter=False,
                                   condition_on_previous_text=False)
    count, words = 0, False
    for segment in segments:
        count += 1
        words = words or bool(segment.text.strip())
        require(count <= 10000)
    result = numeric_result({'load_s': loaded - started, 'decode_s': time.monotonic() - loaded,
                             'segments': count, 'words_present': words})
    publish('done', result)
    # Keep cgroup available for host peak/OOM collection and explicit cleanup.
    while True:
        time.sleep(.1)


if __name__ == '__main__':
    try:
        main()
    except BaseException:
        publish('failed')
