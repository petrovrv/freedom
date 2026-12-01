# SPDX-License-Identifier: AGPL-3.0-or-later
"""Tests of hub/filesctl.py (SPEC §3.4c п. 2.1, 6): plan, deploy, add, catalog-bind with a fake ssh and a fake source of candidates.
NOTHING here connects to a host. Run: python -m unittest test_hubctl (in this folder)."""
import argparse
import io
import json
import os
import sys
import tarfile
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'hub'))
import filesctl as ctl  # noqa: E402


class FakeSsh:
    def __init__(self):
        self.calls = []

    def __call__(self, args, cmd, data=None, check=True):
        self.calls.append((cmd, data))
        return ''


class HubCtl(unittest.TestCase):
    def test_plan_has_no_side_effects_and_lists_the_actions(self):
        with mock.patch.object(ctl, 'ssh', side_effect=AssertionError('plan must not connect')):
            plan = ctl.plan_of()
        self.assertEqual(plan['module'], 'files')
        self.assertEqual(sorted(plan['agentActions']), sorted(['observe', 'resolve', 'obj_get', 'obj_links', 'obj_changes', 'status']))
        self.assertIn('link_state', plan['pageActions'])
        self.assertNotIn('link_state', plan['agentActions'])
        self.assertTrue(plan['handler'][0].startswith('/'))
        self.assertIn('/srv/data/files/{slug}', plan['write'][0])
        self.assertFalse(plan['runsAgainstHomehub'])
        buf = io.StringIO()
        with redirect_stdout(buf):
            ctl.plan(argparse.Namespace())
        self.assertEqual(json.loads(buf.getvalue())['module'], 'files')

    def test_agent_rules_come_from_the_manifest(self):
        rules = ctl.agent_rules()
        self.assertEqual(rules['observe']['action'], 'agent_observe')
        self.assertEqual(rules['obj_get']['action'], 'obj_get')
        for rule in rules.values():
            self.assertIs(rule['args']['additionalProperties'], False)
            self.assertEqual(rule['version'], '0.1.0')
        self.assertEqual(rules['observe']['args']['required'], ['events'])

    def test_deploy_copies_both_files_and_registers_with_policies(self):
        ssh = FakeSsh()
        reg = mock.Mock(return_value=[])
        with mock.patch.object(ctl, 'ssh', ssh), mock.patch.object(ctl.relayctl, 'register', reg), redirect_stdout(io.StringIO()):
            ctl.deploy(argparse.Namespace())
        names = sorted(tarfile.open(fileobj=io.BytesIO(ssh.calls[0][1]), mode='r:gz').getnames())
        self.assertEqual(names, ['cardstore.py', 'keeper.py'])
        args, kw = reg.call_args
        self.assertEqual(args[1], 'files')
        self.assertEqual(kw['env_file'], '/etc/files-keeper/{slug}.env')
        self.assertEqual(kw['only_if'], '/etc/files-keeper/{slug}.env')
        self.assertEqual(tuple(kw['page_actions']), ctl.keeper.PAGE_ACTIONS)
        self.assertEqual(set(kw['agent_actions']), set(ctl.keeper.AGENT_ACTIONS))
        self.assertNotIn('outward_actions', kw)

    def test_add_binds_the_person_to_the_environment(self):
        ssh = FakeSsh()
        with mock.patch.object(ctl, 'ssh', ssh), mock.patch.object(ctl.accountctl, 'person_user', return_value='aiwb-bob'), \
                mock.patch.object(ctl.accountctl, 'ensure_person'), redirect_stdout(io.StringIO()):
            ctl.add(argparse.Namespace(slug='bob', env='alice'))
        cmds = ' '.join(c for c, _ in ssh.calls)
        self.assertIn('install -d -m 0700 -o aiwb-bob', cmds)
        self.assertIn('/srv/data/files/bob', cmds)
        self.assertIn(b'AIWB_ENV=alice\n', [d for _, d in ssh.calls if d])
        with self.assertRaises(SystemExit):
            ctl.add(argparse.Namespace(slug='bob', env='Bad Env!'))
        with self.assertRaises(SystemExit):
            ctl.add(argparse.Namespace(slug='../x', env='alice'))

    def test_keeper_cmd_runs_as_the_person_with_the_env_file(self):
        ssh = FakeSsh()
        with mock.patch.object(ctl, 'ssh', ssh), mock.patch.object(ctl.accountctl, 'person_user', return_value='aiwb-bob'):
            ctl.keeper_cmd(argparse.Namespace(), 'bob', ['forget', 'aiwb://alice/files/file/X'])
        cmd = ssh.calls[0][0]
        self.assertIn('-p User=aiwb-bob', cmd)
        self.assertIn('EnvironmentFile=/etc/files-keeper/bob.env', cmd)
        self.assertIn('ReadWritePaths=/srv/data/files/bob', cmd)

    def test_fetch_candidates_pages_and_filters_kind(self):
        pages = [{'ok': True, 'items': [{'kind': 'file', 'name': 'a'}, {'kind': 'person', 'name': 'p'}], 'more': True},
                 {'ok': True, 'items': [{'kind': 'file', 'name': 'b'}], 'more': False}]
        seen = []

        def call(op, params):
            seen.append((op, dict(params)))
            return pages[len(seen) - 1]
        got = ctl.fetch_candidates('JOB-1', call=call, limit=2)
        self.assertEqual([c['name'] for c in got], ['a', 'b'])
        self.assertEqual(seen[0], ('catalog_job_list', {'jobId': 'JOB-1', 'kind': 'file', 'limit': 2, 'offset': 0}))
        self.assertEqual(seen[1][1]['offset'], 2)
        with self.assertRaises(SystemExit):
            ctl.fetch_candidates('JOB-1', call=lambda op, p: {'error': 'bad'})

    def test_catalog_bind_with_a_substituted_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / 'c.json'
            items = [{'kind': 'file', 'name': 'x', 'evidence': []}]
            f.write_text(json.dumps(items), encoding='utf-8')
            got = {}

            def run(args, slug, rest, data=None):
                got.update(slug=slug, rest=rest, data=json.loads(data))
                return '{"candidates": 1}\n'
            with redirect_stdout(io.StringIO()):
                ctl.catalog_bind(argparse.Namespace(slug='bob', candidates=str(f), job=''), run=run)
            self.assertEqual(got, {'slug': 'bob', 'rest': ['catalog-bind', '-'], 'data': items})
            with mock.patch.dict(os.environ):
                os.environ.pop('AIWB_JOB_ID', None)
                with self.assertRaises(SystemExit):
                    ctl.catalog_bind(argparse.Namespace(slug='bob', candidates='', job=''), run=run)
            with redirect_stdout(io.StringIO()):
                ctl.catalog_bind(argparse.Namespace(slug='bob', candidates='', job='J'), fetch=lambda job: items, run=run)
            self.assertEqual(got['data'], items)


if __name__ == '__main__':
    unittest.main()
