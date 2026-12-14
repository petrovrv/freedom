# SPDX-License-Identifier: AGPL-3.0-or-later
"""Tests of hub/filesctl.py (SPEC §3.4c п. 2.1, 2.3): plan, deploy, add with a fake ssh; no catalog-bind here (it runs in an agent job on the home PC).
NOTHING here connects to a host. Run: python -m unittest test_hubctl (in this folder)."""
import argparse
import io
import json
import sys
import tarfile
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
    def test_deployment_archive_imports_cardstore(self):
        import subprocess, tempfile
        with tempfile.TemporaryDirectory() as root:
            with tarfile.open(fileobj=io.BytesIO(ctl._tar()), mode='r:gz') as archive:
                self.assertIn('link_decay.py', archive.getnames())
                archive.extractall(root, filter='data')
            result = subprocess.run([sys.executable, '-B', '-c', 'import cardstore'], cwd=root, capture_output=True, timeout=90)
            self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))

    def test_plan_has_no_side_effects_and_lists_the_actions(self):
        with mock.patch.object(ctl, 'ssh', side_effect=AssertionError('plan must not connect')):
            plan = ctl.plan_of()
        self.assertEqual(plan['module'], 'files')
        self.assertEqual(sorted(plan['agentActions']), sorted(['observe', 'catalog_bind', 'resolve', 'obj_get', 'obj_links', 'obj_changes', 'status']))
        self.assertIn('link_decide', plan['pageActions'])
        self.assertNotIn('observe', plan['pageActions'])
        self.assertNotIn('link_decide', plan['agentActions'])
        self.assertTrue(plan['handler'][0].startswith('/'))
        self.assertIn('/srv/data/aiwb-files/{slug}', plan['write'][0])
        self.assertEqual(plan['handler'][1], '/opt/aiwb-files/keeper.py')
        self.assertFalse(plan['runsAgainstHomehub'])
        buf = io.StringIO()
        with redirect_stdout(buf):
            ctl.plan(argparse.Namespace())
        self.assertEqual(json.loads(buf.getvalue())['module'], 'files')

    def test_agent_rules_come_from_the_manifest(self):
        rules = ctl.agent_rules()
        self.assertEqual(rules['observe']['action'], 'observe_agent')
        self.assertEqual(rules['catalog_bind']['action'], 'catalog_bind_agent')
        self.assertEqual(rules['obj_get']['action'], 'obj_get')
        for rule in rules.values():
            self.assertIs(rule['args']['additionalProperties'], False)
            self.assertEqual(rule['version'], '0.9.2')
        self.assertEqual(rules['observe']['args']['required'], ['events'])

    def test_deploy_copies_both_files_and_registers_with_policies(self):
        ssh = FakeSsh()
        reg = mock.Mock(return_value=[])
        with mock.patch.object(ctl, 'ssh', ssh), mock.patch.object(ctl.relayctl, 'register', reg), redirect_stdout(io.StringIO()):
            ctl.deploy(argparse.Namespace())
        names = sorted(tarfile.open(fileobj=io.BytesIO(ssh.calls[0][1]), mode='r:gz').getnames())
        self.assertEqual(names, ['aiwb_objaddr.py', 'cardstore.py', 'embedded.py', 'enrichment.py', 'exclusions.py', 'keeper.py', 'link_decay.py'])
        args, kw = reg.call_args
        self.assertEqual(args[1], 'files')
        self.assertEqual(kw['env_file'], '/etc/aiwb-files/{slug}.env')
        self.assertEqual(kw['only_if'], '/etc/aiwb-files/{slug}.env')
        self.assertEqual(kw['write'], ['/srv/data/aiwb-files/{slug}'])
        self.assertEqual(tuple(kw['page_actions']), ctl.keeper.PAGE_ACTIONS)
        self.assertNotIn('observe', kw['page_actions'])
        self.assertEqual(kw['agent_actions']['observe']['action'], 'observe_agent')
        self.assertEqual(set(kw['agent_actions']), set(ctl.keeper.AGENT_ACTIONS))
        self.assertNotIn('outward_actions', kw)

    def test_add_binds_the_person_to_the_environment(self):
        ssh = FakeSsh()
        with mock.patch.object(ctl, 'ssh', ssh), mock.patch.object(ctl.accountctl, 'person_user', return_value='aiwb-bob'), \
                mock.patch.object(ctl.accountctl, 'ensure_person'), redirect_stdout(io.StringIO()):
            ctl.add(argparse.Namespace(slug='bob', env='alice'))
        cmds = ' '.join(c for c, _ in ssh.calls)
        self.assertIn('install -d -m 0700 -o aiwb-bob', cmds)
        self.assertIn('/srv/data/aiwb-files/bob', cmds)
        self.assertIn(b'AIWB_ENV=alice\n', [d for _, d in ssh.calls if d])
        with self.assertRaises(SystemExit):
            ctl.add(argparse.Namespace(slug='bob', env='Bad Env!'))
        with self.assertRaises(SystemExit):
            ctl.add(argparse.Namespace(slug='../x', env='alice'))

    def test_no_catalog_bind_and_no_host_key_on_the_hub(self):
        self.assertFalse(hasattr(ctl, 'co_call'))
        self.assertFalse(hasattr(ctl, 'catalog_bind'))

    def test_keeper_cmd_runs_as_the_person_with_the_env_file(self):
        ssh = FakeSsh()
        with mock.patch.object(ctl, 'ssh', ssh), mock.patch.object(ctl.accountctl, 'person_user', return_value='aiwb-bob'):
            ctl.keeper_cmd(argparse.Namespace(), 'bob', ['forget', 'aiwb://alice/files/file/X'])
        cmd = ssh.calls[0][0]
        self.assertIn('-p User=aiwb-bob', cmd)
        self.assertIn('EnvironmentFile=/etc/aiwb-files/bob.env', cmd)
        self.assertIn('ReadWritePaths=/srv/data/aiwb-files/bob', cmd)


if __name__ == '__main__':
    unittest.main()
