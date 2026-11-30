"""0.19.0: the policy the deploy registers at the home relay (home-relay 0.2.1+ denies every call not listed)."""
import ast
import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch

import compose
import relay

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('hubctl_policy_test', HERE / 'hub' / 'hubctl.py')
hubctl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hubctl)


class RelayPolicyTests(unittest.TestCase):
    def test_page_actions_are_exactly_the_handler_actions(self):
        self.assertEqual(len(hubctl.PAGE_ACTIONS), len(set(hubctl.PAGE_ACTIONS)))
        self.assertEqual(set(hubctl.PAGE_ACTIONS), set(relay.READ_ACTIONS) | set(compose.ACTIONS))

    def test_handler_refuses_what_is_not_listed(self):
        api = relay.MailApi.__new__(relay.MailApi)
        api.composer = None
        with self.assertRaises(ValueError):
            api.handle({'action': 'compose_send', 'args': {}})  # no composer: writing actions are not reachable
        with self.assertRaises(ValueError):
            api.handle({'action': 'shell', 'args': {}})

    def test_deploy_registers_page_actions_only(self):
        tree = ast.parse((HERE / 'hub' / 'hubctl.py').read_text(encoding='utf-8'))
        calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and getattr(n.func, 'attr', '') == 'register'
                 and n.args[1:2] and isinstance(n.args[1], ast.Constant) and n.args[1].value == 'concierge-mail']
        self.assertEqual(len(calls), 1)
        kw = {k.arg: k.value for k in calls[0].keywords}
        self.assertIsInstance(kw.get('page_actions'), ast.Name)
        self.assertEqual(kw['page_actions'].id, 'PAGE_ACTIONS')
        self.assertIsInstance(kw.get('agent_actions'), ast.Call)  # agent_rules(): reviewed allowlist + the manifest's schemas
        self.assertEqual(kw['agent_actions'].func.id, 'agent_rules')
        self.assertNotIn('outward_actions', kw)

    def test_relayctl_accepts_the_policy(self):
        relayctl = hubctl.relayctl
        with patch.object(relayctl, 'ssh', return_value='') as ssh, patch.object(relayctl, 'credentials_dropin'), \
                patch.object(relayctl, 'restart_running', return_value=[]):
            relayctl.register(None, 'concierge-mail', hubctl.HANDLER, page_actions=hubctl.PAGE_ACTIONS)
        got = json.loads(ssh.call_args_list[0].args[2])
        self.assertEqual(got['pageActions'], list(hubctl.PAGE_ACTIONS))
        self.assertEqual((got['agentActions'], got['outwardActions']), ({}, {}))

    def test_agent_actions_are_reads_and_a_draft_never_send(self):
        rules = hubctl.agent_rules()
        self.assertEqual(set(rules), set(hubctl.AGENT_ACTIONS))
        for banned in ('compose_send', 'compose_unsend', 'compose_resolve', 'compose_discard', 'compose_upload', 'compose_detach',
                       'compose_open', 'compose_gmail_drafts', 'compose_outbox', 'mark', 'link', 'unlink', 'attachment', 'images'):
            self.assertNotIn(banned, rules)
            self.assertNotIn(banned, {r['action'] for r in rules.values()})
        # every target is a real handler method; the alias is reachable by no page action
        known = set(relay.READ_ACTIONS) | set(compose.ACTIONS) | set(relay.AGENT_ALIASES)
        self.assertLessEqual({r['action'] for r in rules.values()}, known)
        self.assertEqual({r['action'] for r in rules.values()} & set(relay.AGENT_ALIASES), {'agent_compose_save'})
        self.assertFalse(set(relay.AGENT_ALIASES) & set(hubctl.PAGE_ACTIONS))
        manifest = json.loads((HERE.parent / 'module.json').read_text(encoding='utf-8'))
        for rule in rules.values():
            self.assertEqual(rule['version'], manifest['version'])


class AgentDraftTests(unittest.TestCase):
    def setUp(self):
        from test_compose import ComposeTests
        self.t = ComposeTests('test_reply_all_builds_threaded_draft_with_signature_and_quote')
        self.t.setUp()
        self.addCleanup(self.t.tearDown)
        self.api = relay.MailApi(self.t.store, 'me@example.org', composer=self.t.c, env='env-test')

    def call(self, action, args):
        return self.api.handle({'action': action, 'args': args})

    def test_draft_is_saved_with_flat_arguments_and_never_sent(self):
        start = self.call('compose_start', {'kind': 'reply', 'of': 'a1'})
        out = self.call('agent_compose_save', {'key': start['key'], 'kind': 'reply', 'of': 'a1', 'to': 'alice@example.org',
                                               'subject': 'Re: Pump offer', 'text': 'Checked: OK'})
        self.assertEqual(out['draft'], 'd1')
        self.assertEqual(self.t.write.sent, [])
        self.assertIn('d1', self.t.write.drafts)
        self.assertEqual(self.call('compose_drafts', {})['drafts'][0]['key'], start['key'])

    def test_existing_draft_needs_its_revision(self):
        start = self.call('compose_start', {'kind': 'new'})
        first = self.call('agent_compose_save', {'key': start['key'], 'to': 'x@example.org', 'text': 'one'})
        with self.assertRaises(ValueError):
            self.call('agent_compose_save', {'key': start['key'], 'text': 'two'})  # blind overwrite
        with self.assertRaises(ValueError):
            self.call('agent_compose_save', {'key': start['key'], 'text': 'two', 'rev': 'stale'})
        out = self.call('agent_compose_save', {'key': start['key'], 'text': 'two', 'rev': first['revision']})
        self.assertEqual(out['draft'], first['draft'])
        self.assertEqual(self.t.write.sent, [])

    def test_tainted_message_is_refused(self):
        self.t.store.db.execute("UPDATE messages SET tainted=1 WHERE id=(SELECT message_id FROM gmail_messages WHERE gmail_id='a1')")
        start = self.call('compose_start', {'kind': 'reply', 'of': 'a1'})
        with self.assertRaises(ValueError):
            self.call('agent_compose_save', {'key': start['key'], 'kind': 'reply', 'of': 'a1', 'text': 'x'})
        self.assertEqual(self.t.write.drafts, {})

    def test_alias_unknown_without_a_composer_and_send_not_an_alias(self):
        self.api.composer = None
        with self.assertRaises(ValueError):
            self.call('agent_compose_save', {'key': 'a' * 32})
        self.assertNotIn('compose_send', relay.AGENT_ALIASES)


if __name__ == '__main__':
    unittest.main()
