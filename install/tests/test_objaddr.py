import json
import sys
from pathlib import Path
from unittest.mock import patch
import pytest
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'install'))
import aiwb_objaddr as a
CASES = json.loads((ROOT/'co-web/src/objAddr.cases.json').read_text(encoding='utf-8'))

def test_shared_cases():
    for raw, expected in CASES['normalize']: assert a.normalize(raw, CASES['self']) == expected
    for raw, expected in CASES['parse']: assert a.parse(raw, CASES['self']) == expected
    for raw in CASES['invalid']:
        with pytest.raises(ValueError): a.normalize(raw, CASES['self'])

def test_external_and_unconfigured():
    raw='aiwb://owner/co/chat/X@v2#p3'
    assert a.to_external(raw,'HOME.example') == raw.replace('owner/','owner@home.example/')
    assert a.normalize(a.to_external(raw,'home.example'),'home.example') == raw
    assert a.remote(a.to_external(raw,'home.example'), '')['status'] == 'remote'
    with pytest.raises(ValueError): a.to_external(raw,'')

def test_deployment_copies():
    for module in ['files','web','calendar','home-relay']:
        assert (ROOT/'install/aiwb_objaddr.py').read_bytes() == (ROOT/f'modules/{module}/home/aiwb_objaddr.py').read_bytes()
