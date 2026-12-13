import os
from pathlib import Path
import subprocess
import sys

def test_isolated_service_startup():
    env = {k:v for k,v in os.environ.items() if k in ('SystemRoot','SYSTEMROOT','PATH','TEMP','TMP')}
    result = subprocess.run([sys.executable,'-I','-B',str(Path(__file__).with_name('relayd.py')),'review'], env=env, capture_output=True, text=True, timeout=60)
    assert result.returncode != 0
    assert 'ModuleNotFoundError' not in result.stderr
    assert 'relayd needs' in result.stderr
