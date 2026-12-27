# SPDX-License-Identifier: AGPL-3.0-or-later
"""Synthetic metadata and fake processes only; no Docker or native claims."""
import json
import subprocess
import unittest
from unittest.mock import Mock, patch
import harness as h
import policy as p
from test_harness import CID, Clock, session


def entries(mapping):
    return [k + '=' + v for k, v in mapping.items()]


class EnvironmentTests(unittest.TestCase):
    def test_exact_environment_and_order(self):
        for expected in (p.IMAGE_ENV, p.PROBE_ENV):
            p.verify_environment(entries(expected), expected)
            p.verify_environment(list(reversed(entries(expected))), expected)

    def test_every_missing_extra_changed_and_duplicate_value(self):
        for expected in (p.IMAGE_ENV, p.PROBE_ENV):
            good = entries(expected)
            for i, item in enumerate(good):
                for bad in (good[:i] + good[i+1:], good + [item],
                            good[:i] + [item + '-changed'] + good[i+1:],
                            good[:i] + [good[(i+1) % len(good)]] + good[i+1:]):
                    with self.subTest(item=item.split('=')[0]), self.assertRaises(p.Refused):
                        p.verify_environment(bad, expected)
            for bad in (None, {}, tuple(good), good + ['EXTRA=1'],
                        [None] + good[1:], ['HOME'] + good[1:],
                        ['=empty'] + good[1:], [good[0] + '\x00'] + good[1:]):
                with self.assertRaises(p.Refused): p.verify_environment(bad, expected)

    def test_loader_python_and_provider_injection(self):
        names = ('LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT', 'GLIBC_TUNABLES',
                 'PYTHONPATH', 'PYTHONHOME', 'PYTHONSTARTUP', 'PYTHONINSPECT',
                 'PYTHONWARNINGS', 'PYTHONUSERBASE', 'PYTHONBREAKPOINT',
                 'HF_TOKEN', 'HF_ENDPOINT', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY')
        for expected in (p.IMAGE_ENV, p.PROBE_ENV):
            for name in names:
                for value in ('', '/fake/injection'):
                    with self.subTest(name=name), self.assertRaises(p.Refused):
                        p.verify_environment(entries(expected) + [name + '=' + value], expected)
                    with self.subTest(name=name), self.assertRaises(p.Refused):
                        p.verify_environment(entries(expected)[1:] + [name + '=' + value], expected)

    def test_normalization_is_explicit_not_host_inheritance(self):
        with patch.dict(h.os.environ, {'HOME': '/foreign', 'LD_PRELOAD': '/fake', 'HF_TOKEN': 'fake'}, clear=True):
            args = p.create_args('c2-7-test', 'own', '/tmp/probe')
        env = [a[len('--env='):] for a in args if a.startswith('--env=')]
        p.verify_environment(env, p.PROBE_ENV)
        self.assertIn('--hostname=c2-7-stt-probe', args)
        self.assertIn(p.IMAGE, args)
        self.assertEqual(p.PROBE_ENV['HOME'], '/tmp/home')
        self.assertEqual(p.PROBE_ENV['PATH'], '/usr/local/bin:/usr/bin:/bin')
        for key in ('HF_HUB_OFFLINE', 'HF_HUB_DISABLE_TELEMETRY', 'TRANSFORMERS_OFFLINE',
                    'PYTHONDONTWRITEBYTECODE', 'PYTHONNOUSERSITE'):
            self.assertEqual(p.PROBE_ENV[key], '1')
        for key in ('OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'NUMEXPR_NUM_THREADS'):
            self.assertEqual(p.PROBE_ENV[key], '2')
        for key, value in {'HF_HOME': '/tmp/cache', 'HF_HUB_CACHE': '/tmp/cache/hub',
                           'XDG_CACHE_HOME': '/tmp/cache', 'TRANSFORMERS_CACHE': '/tmp/cache/transformers'}.items():
            self.assertEqual(p.PROBE_ENV[key], value)

    def test_inherited_image_values_are_not_effective_probe_values(self):
        for key in ('PATH', 'HOME'):
            bad = p.PROBE_ENV | {key: p.IMAGE_ENV[key]}
            with self.assertRaises(p.Refused): p.verify_environment(entries(bad), p.PROBE_ENV)

    def test_preflight_actual_adapter_refuses_before_create(self):
        good = entries(p.IMAGE_ENV)
        for env in (good, None, good + ['LD_PRELOAD=/fake'], good[:-1], good + [good[0]]):
            a = h.Docker('own', '/tmp/probe')
            a.capacity = Mock()
            image = {'Id': 'sha256:' + 'b'*64, 'RepoDigests': [p.IMAGE], 'Config': {'Env': env}}
            info = {'CgroupVersion': '2', 'SecurityOptions': ['name=apparmor', 'name=seccomp,profile=builtin']}
            volume = {'Name': p.MODEL_VOLUME, 'Driver': 'local', 'Scope': 'local', 'Options': None,
                      'Mountpoint': str(p.MODEL_ROOT.parent)}
            a.command = Mock(side_effect=[json.dumps([image]), json.dumps(info), json.dumps([volume])])
            with patch.object(h.sys, 'platform', 'linux'), patch.object(h.os, 'geteuid', return_value=0, create=True), patch.object(h.Path, 'read_text', return_value='cpu memory pids'), patch.object(h, 'contained_repository'):
                if env == good:
                    a.preflight()
                    self.assertIsNotNone(a.image_id)
                else:
                    with self.assertRaises(p.Refused): a.preflight()
                    self.assertIsNone(a.image_id)
                    self.assertEqual(a.command.call_count, 1)
            self.assertEqual(a.create_state, 'never_created')

    def test_preflight_refuses_foreign_volume(self):
        good = {'Name': p.MODEL_VOLUME, 'Driver': 'local', 'Scope': 'local', 'Options': None,
                'Mountpoint': str(p.MODEL_ROOT.parent)}
        for change in ({'Driver': 'nfs'}, {'Mountpoint': '/other'}, {'Options': {'type': 'nfs'}},
                       {'Name': 'other'}, {'Scope': 'global'}):
            a = h.Docker('own', '/tmp/probe')
            a.capacity = Mock()
            image = {'Id': 'sha256:' + 'b'*64, 'RepoDigests': [p.IMAGE], 'Config': {'Env': entries(p.IMAGE_ENV)}}
            info = {'CgroupVersion': '2', 'SecurityOptions': ['name=apparmor', 'name=seccomp,profile=builtin']}
            a.command = Mock(side_effect=[json.dumps([image]), json.dumps(info), json.dumps([good | change])])
            with patch.object(h.sys, 'platform', 'linux'), patch.object(h.os, 'geteuid', return_value=0, create=True), patch.object(h.Path, 'read_text', return_value='cpu memory pids'), patch.object(h, 'contained_repository'):
                with self.assertRaises(p.Refused, msg=str(change)): a.preflight()

    def test_effective_env_refusal_precedes_start_and_release(self):
        # Actual verify_config rejects Env before inspecting other config fields;
        # full valid/mutated security fixture is covered by test_harness.
        for env in (None, entries(p.IMAGE_ENV), entries(p.PROBE_ENV) + ['PYTHONPATH=/fake'],
                    entries(p.PROBE_ENV)[:-1]):
            s, fake, _ = session()
            actual = h.Docker('own', '/tmp/probe')
            actual.inspect = lambda cid: {'Config': {'Env': env}}
            fake.verify_config = actual.verify_config
            out = s.run()
            self.assertTrue(out['blocked'])
            self.assertNotIn('start', fake.calls)
            self.assertNotIn('release', fake.calls)
            self.assertIsNone(out['attempts'][0]['result'])


class PipeTests(unittest.TestCase):
    def test_pipe_close_time_is_still_charged(self):
        clock = Clock()
        proc = Mock()
        proc.poll.return_value = 0
        proc.returncode = 0
        proc.stdout.close.side_effect = lambda: clock.sleep(.500001)
        with patch.object(h.subprocess, 'Popen', return_value=proc), patch.object(h.os, 'set_blocking'), patch.object(h.os, 'read', return_value=b''), patch.object(h.select, 'select', return_value=([proc.stdout], [], [])):
            with self.assertRaises(p.Refused): h.bounded_command(['fake'], .5, clock)
        proc.stdout.close.assert_called_once()

    def test_wait_error_overrides_success_but_still_closes(self):
        clock = Clock()
        proc = Mock()
        proc.poll.return_value = 0
        proc.returncode = 0
        proc.wait.side_effect = OSError('fake reap error after EOF')
        with patch.object(h.subprocess, 'Popen', return_value=proc), patch.object(h.os, 'set_blocking'), patch.object(h.os, 'read', return_value=b''), patch.object(h.select, 'select', return_value=([proc.stdout], [], [])):
            with self.assertRaises(OSError): h.bounded_command(['fake'], .5, clock)
        proc.stdout.close.assert_called_once()
        proc.kill.assert_not_called()

    def test_cleanup_errors_always_close_and_never_succeed(self):
        for outcome in ('kill', 'wait', 'poll', 'unreaped', 'late'):
            clock = Clock()
            proc = Mock()
            proc.poll.return_value = None
            if outcome == 'kill': proc.kill.side_effect = OSError('fake kill error')
            if outcome == 'poll': proc.poll.side_effect = OSError('fake poll error')
            def wait(timeout):
                if outcome == 'wait': raise OSError('fake wait error')
                clock.sleep(timeout + (1e-6 if outcome == 'late' else 0))
                if outcome == 'unreaped': raise subprocess.TimeoutExpired('fake', timeout)
                proc.poll.return_value = -9
            proc.wait.side_effect = wait
            def silent(*args):
                clock.sleep(args[-1])
                return [], [], []
            with patch.object(h.subprocess, 'Popen', return_value=proc), patch.object(h.os, 'set_blocking'), patch.object(h.select, 'select', silent):
                with self.assertRaises((p.Refused, OSError)):
                    h.bounded_command(['fake'], .5, clock)
            proc.stdout.close.assert_called_once()
            if outcome in ('kill', 'wait', 'poll', 'unreaped'):
                self.assertIsNone(proc.poll.return_value)


if __name__ == '__main__':
    with patch.object(h.subprocess, 'Popen', side_effect=AssertionError('real process forbidden')):
        unittest.main()
