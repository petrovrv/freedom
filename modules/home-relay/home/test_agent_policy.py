"""10b-3: what the real registrations of Calendar and Mail let an agent do at the worker (real crypto, mocked handler)."""
import hashlib
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'hub'))
import relayctl
import relayd
from relay_client import RelayClient, RelayError

MODULES = HERE.parents[1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def registered(module, handler, **policies):
    with patch.object(relayctl, 'ssh', return_value='') as ssh, patch.object(relayctl, 'credentials_dropin'), \
            patch.object(relayctl, 'restart_running', return_value=[]):
        relayctl.register(None, module, handler, **policies)
    return json.loads(ssh.call_args_list[0].args[2])


class AgentPolicyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        calctl = load('cal_agent_policy', MODULES / 'calendar' / 'home' / 'hub' / 'calctl.py')
        hubctl = load('mail_agent_policy', MODULES / 'concierge-mail' / 'home' / 'hub' / 'hubctl.py')
        with patch.object(calctl, 'ssh', return_value=''), patch.object(calctl, '_tar', return_value=b''), \
                patch.object(calctl, 'people', return_value=[]), patch.object(relayctl, 'register', return_value=[]) as reg:
            calctl.deploy(None)
        calendar_policies = reg.call_args.kwargs
        cls.specs = {
            'calendar': registered('calendar', calctl.HANDLER, **calendar_policies),
            'concierge-mail': registered('concierge-mail', hubctl.HANDLER, page_actions=hubctl.PAGE_ACTIONS,
                                         agent_actions=hubctl.agent_rules())}
        cls.versions = {m: json.loads((MODULES / m / 'module.json').read_text(encoding='utf-8'))['version'] for m in cls.specs}

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.keys = relayd.Keys(Path(self.temp.name) / 'key.pem')

    def handler(self, module):
        spec = self.specs[module]
        h = relayd.Handler(module, ['/bin/true'], {}, spec['agentActions'], spec['outwardActions'], spec['pageActions'])
        h.call = Mock(return_value={'ok': True, 'result': {'echo': 'private'}})
        return h

    def run_agent(self, module, action, args, *, env='env-a', dispatch_env='env-a', schema=None, version=None, dispatch_action=None):
        """The agent's sealed call as the site would forward it; returns (handler mock, error or None)."""
        h = self.handler(module)
        version = version or self.versions[module]
        client = RelayClient(env, module, self.keys.public)
        req = client.seal(action, args, app_version=version)
        schema = schema or {'type': 'object', 'properties': {}, 'required': [], 'additionalProperties': False}
        req['dispatch'] = {'kind': 'app-action-v1', 'actor': 'agent', 'env': dispatch_env, 'module': module, 'jobId': 'JOB-test',
                           'action': dispatch_action or action, 'version': version, 'outward': False, 'schema': schema,
                           'envelopeHash': hashlib.sha256('\n'.join(req[k] for k in ('id', 'pk', 'iv', 'ct')).encode()).hexdigest()}
        try:
            out = client.open(req['id'], relayd.answer(self.keys, {module: h}, env, req))
        except RelayError as exc:
            return h, str(exc)
        return h, (None, out)

    def schema_of(self, module, action):
        return self.specs[module]['agentActions'][action]['args']

    def test_calendar_agent_reads_only(self):
        self.assertEqual(set(self.specs['calendar']['agentActions']), {'overview', 'range', 'event', 'upcoming', 'edit_event', 'obj_get', 'obj_resolve', 'obj_links', 'obj_changes'})
        self.assertEqual(set(self.specs['calendar']['outwardActions']), {'event_change'})
        h, res = self.run_agent('calendar', 'upcoming', {}, schema=self.schema_of('calendar', 'upcoming'))
        self.assertEqual(res[1], {'echo': 'private'})
        h.call.assert_called_once_with({'action': 'upcoming', 'args': {}})

    def test_calendar_writes_need_approval(self):
        schema = self.specs['calendar']['outwardActions']['event_change']['args']
        for action in ('event_change', 'agent_event_change'):
            h, error = self.run_agent('calendar', action, {
                'operation': 'delete', 'calendar_id': 'example', 'send_updates': 'none'}, schema=schema)
            self.assertIsInstance(error, str)
            h.call.assert_not_called()

    def test_page_only_actions_are_not_agent_actions(self):
        # calendar_set is in pageActions (the person's page), never in agentActions: forging a schema does not help
        self.assertIn('calendar_set', self.specs['calendar']['pageActions'])
        loose = {'type': 'object', 'properties': {'id': {'type': 'string'}, 'show': {'type': 'boolean'}},
                 'required': ['id'], 'additionalProperties': False}
        h, err = self.run_agent('calendar', 'calendar_set', {'id': 'x', 'show': False}, schema=loose)
        self.assertIsInstance(err, str)
        h.call.assert_not_called()

    def test_mail_send_and_other_writes_refused(self):
        rules = self.specs['concierge-mail']['agentActions']
        loose = {'type': 'object', 'properties': {'key': {'type': 'string'}, 'thread': {'type': 'string'}, 'mark': {'type': 'string'}},
                 'required': [], 'additionalProperties': False}
        for action in ('compose_send', 'compose_unsend', 'compose_resolve', 'compose_discard', 'compose_upload', 'compose_detach',
                       'compose_open', 'compose_gmail_drafts', 'compose_outbox', 'mark', 'link', 'unlink', 'attachment', 'images',
                       'agent_compose_save', 'shell'):
            with self.subTest(action=action):
                self.assertNotIn(action, rules)
                h, err = self.run_agent('concierge-mail', action, {}, schema=loose)
                self.assertIsInstance(err, str)
                h.call.assert_not_called()
        self.assertEqual(self.specs['concierge-mail']['outwardActions'], {})

    def test_mail_draft_goes_through_the_alias_with_flat_args(self):
        rule = self.specs['concierge-mail']['agentActions']['compose_save']
        self.assertEqual(rule['action'], 'agent_compose_save')
        schema = self.schema_of('concierge-mail', 'compose_save')
        h, res = self.run_agent('concierge-mail', 'compose_save', {'key': 'a' * 32, 'to': 'x@example.org', 'text': 'Hi'}, schema=schema)
        self.assertEqual(res[1], {'echo': 'private'})
        h.call.assert_called_once_with({'action': 'agent_compose_save', 'args': {'key': 'a' * 32, 'to': 'x@example.org', 'text': 'Hi'}})
        # the page's nested shape is not an argument of the agent action
        h, err = self.run_agent('concierge-mail', 'compose_save', {'key': 'a' * 32, 'fields': 'x'}, schema=schema)
        self.assertIsInstance(err, str)
        h.call.assert_not_called()

    def test_mail_reads_and_drafts_listed_exactly(self):
        self.assertEqual(set(self.specs['concierge-mail']['agentActions']),
                         {'overview', 'list', 'search', 'thread', 'chats', 'chat_threads', 'obj_links',
                          'compose_start', 'compose_save', 'compose_drafts'})
        h, res = self.run_agent('concierge-mail', 'search', {'q': 'pump'}, schema=self.schema_of('concierge-mail', 'search'))
        self.assertEqual(res[1], {'echo': 'private'})

    def test_other_environment_is_refused(self):
        h, err = self.run_agent('calendar', 'upcoming', {}, env='env-a', dispatch_env='env-b',
                                schema=self.schema_of('calendar', 'upcoming'))
        self.assertIsInstance(err, str)
        h.call.assert_not_called()

    def test_version_of_the_registration_must_match(self):
        h, err = self.run_agent('calendar', 'upcoming', {}, version='9.9.9', schema=self.schema_of('calendar', 'upcoming'))
        self.assertIsInstance(err, str)
        h.call.assert_not_called()

    def test_refusal_reasons(self):
        # the same checks without the transport, to see why each is refused
        def dispatch(module, action, args, env='env-a', dispatch_env='env-a', version=None, schema=None):
            version = version or self.versions[module]
            req = {'id': 'i', 'pk': 'p', 'iv': 'v', 'ct': 'c'}
            req['dispatch'] = {'kind': 'app-action-v1', 'actor': 'agent', 'env': dispatch_env, 'module': module, 'jobId': 'JOB-t',
                               'action': action, 'version': version, 'outward': False,
                               'schema': schema or {'type': 'object', 'properties': {}, 'required': [], 'additionalProperties': False},
                               'envelopeHash': hashlib.sha256(b'i\np\nv\nc').hexdigest()}
            return relayd.app_dispatch(self.handler(module), env, module, req, {'action': action, 'args': args, '_app': {'version': version}})
        with self.assertRaisesRegex(ValueError, 'app_action_not_enabled'):
            dispatch('calendar', 'calendar_set', {})
        with self.assertRaisesRegex(ValueError, 'app_action_not_enabled'):
            dispatch('concierge-mail', 'compose_send', {})
        with self.assertRaisesRegex(ValueError, 'bad_app_dispatch'):
            dispatch('calendar', 'upcoming', {}, dispatch_env='env-b')
        with self.assertRaisesRegex(ValueError, 'app_version_mismatch'):
            dispatch('calendar', 'upcoming', {}, version='9.9.9')
        with self.assertRaisesRegex(ValueError, 'app_args_invalid'):
            dispatch('concierge-mail', 'compose_save', {'key': 'k', 'fields': 'x'}, schema=self.schema_of('concierge-mail', 'compose_save'))
        ok = dispatch('calendar', 'upcoming', {})
        self.assertEqual(ok, {'action': 'upcoming', 'args': {}})

    def test_registration_rules_equal_the_manifest(self):
        for module, spec in self.specs.items():
            manifest = json.loads((MODULES / module / 'module.json').read_text(encoding='utf-8'))
            declared = {a['op']: a for a in manifest['provides']['actions']}
            for op, rule in spec['agentActions'].items():
                self.assertFalse(declared[op]['outward'])
                self.assertEqual(declared[op]['via'], 'home-relay')
                self.assertEqual(rule['version'], manifest['version'])
                self.assertEqual(rule['args']['properties'], declared[op]['args']['properties'])


if __name__ == '__main__':
    unittest.main()
