# SPDX-License-Identifier: AGPL-3.0-or-later
"""Fake adapter evidence only: these tests never instantiate live Docker."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import harness
import policy


CID = 'a' * 64


class Clock:
    def __init__(self):
        self.t = 0

    def __call__(self):
        return self.t

    def sleep(self, seconds):
        self.t += seconds


class Fake:
    def __init__(self, clock, fault=None, phases=None):
        self.clock, self.fault = clock, fault
        self.phases = phases or ['ready', 'load', 'decode', 'done']
        self.calls = []
        self.number = 0
        self.index = 0
        self.dead = False
        self.session = None

    def call(self, operation):
        self.calls.append(operation)
        self.clock.sleep(.01)
        if self.fault == operation:
            raise policy.Refused('contract_refused')

    def preflight(self): self.call('preflight')
    def capacity(self): self.call('capacity')

    def create(self, number):
        self.call('create')
        self.number = number
        self.index = 0
        self.dead = False
        return CID

    def recover_created(self):
        self.call('recover')
        return None

    def verify_config(self, cid): self.call('config')
    def start(self, cid): self.call('start')
    def group(self, cid): self.call('group')
    def release(self, cid): self.call('release')

    def status(self, cid):
        self.call('status')
        phase = self.phases[min(self.index, len(self.phases) - 1)]
        self.index += 1
        return phase, ({'load_s': .1, 'decode_s': .1, 'segments': 0, 'words_present': False}
                       if phase == 'done' else None)

    def usage(self, cid):
        self.call('usage')
        return {'peak_memory_bytes': 123, 'oom': False}

    def kill(self, cid, sig):
        assert cid == CID
        assert not self.session.valid
        self.call(sig)
        if sig == 'KILL' or self.fault != 'ignore_term':
            self.dead = True

    def stopped_empty(self, cid):
        assert cid == CID
        self.call('proof')
        return self.dead and self.fault != 'uncertain'

    def remove(self, cid):
        assert cid == CID and self.dead
        self.call('remove')


def session(fault=None, phases=None, alive=None):
    clock = Clock()
    adapter = Fake(clock, fault, phases)
    engine = harness.Session(adapter, alive or (lambda: True), clock, clock.sleep)
    adapter.session = engine
    return engine, adapter, clock


class HarnessTests(unittest.TestCase):
    def test_default_and_import_never_dispatch(self):
        with patch.object(harness, 'Docker', side_effect=AssertionError), patch.object(harness, 'detached', side_effect=AssertionError):
            with contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(harness.main([]), 0)
            self.assertFalse(json.loads(output.getvalue())['execution_authorized'])

    def test_gate_requires_exact_approval_and_quiet_window(self):
        for args in (['--execute'], ['--execute', '--approval', policy.APPROVAL],
                     ['--execute', '--quiet-window-confirmed', '--approval', 'yes']):
            with patch.object(harness, 'detached', side_effect=AssertionError), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(harness.main(args), 2)

    def test_arbitrary_audio_and_bounds_flags_rejected(self):
        for flag in ('--audio', '--model', '--image', '--attempts', '--timeout', '--network'):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                harness.main([flag, 'anything'])

    def test_preflight_failure_never_creates(self):
        engine, a, _ = session('preflight')
        with self.assertRaises(policy.Refused): engine.run()
        self.assertEqual(a.calls, ['preflight'])

    def test_config_failure_never_starts(self):
        engine, a, _ = session('config')
        out = engine.run()
        self.assertNotIn('start', a.calls)
        self.assertTrue(out['blocked'])

    def test_group_failure_never_releases_model(self):
        engine, a, _ = session('group')
        engine.run()
        self.assertNotIn('release', a.calls)

    def test_success_then_load_cancel_two_sequential(self):
        engine, a, _ = session()
        out = engine.run()['attempts']
        self.assertEqual([x['exit'] for x in out], ['completed', 'cancelled'])
        self.assertEqual(out[1]['cancel_phase'], 'load')
        self.assertIsNone(out[1]['result'])
        creates = [i for i, x in enumerate(a.calls) if x == 'create']
        self.assertEqual(len(creates), 2)
        self.assertIn('remove', a.calls[creates[0]:creates[1]])

    def test_decode_cancellation_reported_only_when_observed(self):
        engine, _, _ = session(phases=['ready', 'decode', 'done'])
        self.assertEqual(engine.run()['attempts'][1]['cancel_phase'], 'decode')

    def test_missed_cancel_window_is_not_decode_cancel(self):
        engine, _, _ = session(phases=['ready', 'done'])
        result = engine.run()['attempts'][1]
        self.assertEqual(result['exit'], 'cancel_window_missed')
        self.assertEqual(result['cancel_phase'], 'none')

    def test_timeout_invalidates_and_stops_before_retry(self):
        engine, a, _ = session(phases=['ready', 'load'])
        out = engine.run()['attempts']
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]['exit'], 'timeout')
        self.assertLessEqual(out[0]['elapsed_s'], 90)
        self.assertIsNone(out[0]['result'])

    def test_ssh_loss_eof_equivalent_cancels(self):
        engine, a, _ = session()
        engine.alive = lambda: 'release' not in a.calls
        out = engine.run()['attempts'][0]
        self.assertEqual(out['exit'], 'cancelled')
        self.assertTrue(out['cleanup'])

    def test_term_ignored_kill_and_proof(self):
        engine, a, _ = session('ignore_term')
        result = engine.run()
        self.assertIn('KILL', a.calls)
        self.assertTrue(all(x['cleanup'] for x in result['attempts']))
        self.assertLess(result['attempts'][0]['termination_s'], 5)

    def test_uncertain_proof_never_removes_or_retries(self):
        engine, a, _ = session('uncertain')
        out = engine.run()
        self.assertTrue(out['blocked'])
        self.assertEqual(a.calls.count('create'), 1)
        self.assertNotIn('remove', a.calls)
        self.assertIsNone(out['attempts'][0]['result'])

    def test_cleanup_api_failure_blocks(self):
        engine, a, _ = session('remove')
        self.assertTrue(engine.run()['blocked'])
        self.assertEqual(a.calls.count('create'), 1)

    def test_creation_uncertainty_never_starts(self):
        engine, a, _ = session('create')
        out = engine.run()
        self.assertTrue(out['blocked'])
        self.assertNotIn('start', a.calls)
        self.assertIn('recover', a.calls)

    def test_session_budget_admission(self):
        engine, a, clock = session()
        engine.until = 95
        self.assertEqual(engine.run()['attempts'], [])
        self.assertNotIn('create', a.calls)

    def test_capacity_loss_aborts(self):
        engine, a, _ = session('capacity')
        engine.run()
        self.assertNotIn('create', a.calls)

    def test_metrics_refuse_text_nan_negative_extra(self):
        valid = {'load_s': 1, 'decode_s': 1, 'segments': 0, 'words_present': False}
        for update in ({'text': 'decoded'}, {'load_s': float('nan')}, {'segments': -1}, {'segments': True}, {'decode_s': 91}):
            with self.assertRaises(policy.Refused): policy.numeric_result(valid | update)

    def test_fixed_resource_command(self):
        args = policy.create_args('c2-7-test', 'token', '/tmp/probe')
        for flag in ('--pull=never', '--network=none', '--cpus=2', '--memory=3g', '--memory-swap=3g',
                     '--no-healthcheck', '--pids-limit=64', '--read-only', '--cap-drop=ALL', '--log-driver=none',
                     '--user=65534:1000', '--security-opt=no-new-privileges', '--shm-size=1m'):
            self.assertIn(flag, args)
        self.assertIn(policy.IMAGE, args)
        self.assertNotIn('--privileged', args)

    def test_fixture_is_exact_zero_pcm(self):
        self.assertEqual(len(policy.PCM), 64000)
        self.assertEqual(set(policy.PCM), {0})

    def test_actual_cgroup_values_required(self):
        values = {'memory.max': str(policy.RAM), 'memory.swap.max': '0', 'pids.max': '64', 'cpu.max': '200000 100000'}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for key, value in values.items(): (root / key).write_text(value)
            policy.cgroup_limits(root)
            for key, bad in [('memory.max', 'max'), ('memory.swap.max', '1'), ('pids.max', '65'), ('cpu.max', 'max 100000'), ('cpu.max', '300000 100000')]:
                (root / key).write_text(bad)
                with self.assertRaises((policy.Refused, ValueError)): policy.cgroup_limits(root)
                (root / key).write_text(values[key])

    def test_capacity_thresholds(self):
        policy.host_capacity(8 * 1024**3, 3.99)
        for ram, load in [(8 * 1024**3 - 1, 0), (8 * 1024**3, 4), (8 * 1024**3, float('nan'))]:
            with self.assertRaises(policy.Refused): policy.host_capacity(ram, load)

    def test_symlink_escape(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve() / 'repository'
            root.mkdir()
            outside = root.parent / 'outside'
            outside.write_text('fixture')
            try: (root / 'escape').symlink_to(outside)
            except OSError as exc: self.skipTest('OS does not permit test symlink: ' + str(exc.winerror))
            with self.assertRaises(policy.Refused): policy.contained_repository(root)

    def test_escape_resolution_without_symlink_privilege(self):
        # Exercise the containment decision on a simulated link resolving to a
        # real outside file; does not claim Windows/Linux symlink syscall proof.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve() / 'repository'
            root.mkdir()
            link = root / 'link'
            link.write_text('stand-in')
            outside = root.parent / 'outside'
            outside.write_text('fixture')
            original = Path.resolve
            def resolved(path, *args, **kwargs):
                return outside if path == link else original(path, *args, **kwargs)
            with patch.object(Path, 'resolve', resolved), self.assertRaises(policy.Refused):
                policy.contained_repository(root)

    def test_result_generation_rejects_late_success(self):
        engine, a, _ = session(phases=['ready', 'done'])
        status = a.status
        def late(cid):
            phase, result = status(cid)
            if phase == 'done': engine.generation += 1
            return phase, result
        a.status = late
        result = engine.run()['attempts'][0]
        self.assertEqual(result['exit'], 'refused')
        self.assertIsNone(result['result'])

    def test_success_racing_client_loss_not_published(self):
        engine, a, _ = session(phases=['ready', 'done'])
        engine.alive = lambda: a.index < 2
        result = engine.run()['attempts'][0]
        self.assertIsNone(result['result'])
        self.assertTrue(result['cleanup'])

    def test_cleanup_proof_failure_uses_kill_and_no_retry(self):
        engine, a, _ = session('proof')
        result = engine.run()
        self.assertIn('KILL', a.calls)
        self.assertEqual(a.calls.count('create'), 1)
        self.assertTrue(result['blocked'])
        self.assertLessEqual(result['attempts'][0]['termination_s'], 5.01)

    def test_recover_created_requires_name_and_label(self):
        adapter = harness.Docker('own', '/tmp/probe')
        adapter.name = 'c2-7-own-1'
        for name, token in [('/foreign', 'own'), ('/c2-7-own-1', 'foreign')]:
            adapter.command = lambda *args: json.dumps([{'Id': CID, 'Name': name,
                'Config': {'Labels': {policy.LABEL: token}}}])
            with self.assertRaises(policy.Refused): adapter.recover_created()
            self.assertFalse(adapter.ids)

    def test_removed_requires_positive_daemon_absence(self):
        adapter = harness.Docker('own', '/tmp/probe')
        adapter.ids.add(CID)
        adapter.stopped_empty = lambda cid: True
        for remaining in (CID,):
            adapter.command = lambda *args: remaining if args[0] == 'ps' else ''
            with self.assertRaises(policy.Refused): adapter.remove(CID)
            self.assertIn(CID, adapter.ids)

    def test_no_group_after_uncertain_start_is_not_death_proof(self):
        adapter = harness.Docker('own', '/tmp/probe')
        adapter.inspect = lambda cid: {'State': {'Running': False, 'Pid': 0, 'Status': 'exited'}}
        self.assertFalse(adapter.stopped_empty(CID))
        adapter.inspect = lambda cid: {'State': {'Running': False, 'Pid': 0, 'Status': 'created'}}
        self.assertTrue(adapter.stopped_empty(CID))

    def test_nonempty_cgroup_refuses_stopped_container(self):
        adapter = harness.Docker('own', '/tmp/probe')
        adapter.inspect = lambda cid: {'State': {'Running': False, 'Pid': 0, 'Status': 'exited'}}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            adapter.groups[CID] = root
            (root / 'cgroup.procs').write_text('123')
            (root / 'cgroup.events').write_text('populated 1\nfrozen 0')
            self.assertFalse(adapter.stopped_empty(CID))
            (root / 'cgroup.procs').write_text('')
            self.assertFalse(adapter.stopped_empty(CID))
            (root / 'cgroup.events').write_text('populated 0\nfrozen 0')
            self.assertTrue(adapter.stopped_empty(CID))

    def test_container_config_security_mutations_refused(self):
        adapter = harness.Docker('own', '/tmp/probe')
        adapter.image_id = 'sha256:' + 'b' * 64
        h = dict(Mounts=[
                     {'Type': 'volume', 'Source': policy.MODEL_VOLUME, 'Target': '/model', 'ReadOnly': True,
                      'VolumeOptions': {'Subpath': policy.REPOSITORY}},
                     {'Type': 'bind', 'Source': '/tmp/probe', 'Target': '/probe', 'ReadOnly': True,
                      'BindOptions': {'Propagation': 'rprivate', 'ReadOnlyForceRecursive': True}}],
                 NetworkMode='none', IpcMode='private', PidMode='', CgroupnsMode='private',
                 ReadonlyRootfs=True, Privileged=False, CapDrop=['ALL'], SecurityOpt=['no-new-privileges'],
                 Memory=policy.RAM, MemorySwap=policy.RAM, NanoCpus=2000000000, CpuShares=128,
                 PidsLimit=64, RestartPolicy={'Name': 'no'}, LogConfig={'Type': 'none'}, ShmSize=1024**2,
                 Tmpfs={'/tmp': 'rw,noexec,nosuid,nodev,size=63m,mode=1777'},
                 Ulimits=[{'Name': 'core', 'Soft': 0, 'Hard': 0}])
        v = {'Image': adapter.image_id, 'Config': {'Image': policy.IMAGE, 'User': '65534:1000',
             'Entrypoint': [policy.PYTHON], 'Cmd': ['-B', '/probe/worker.py'],
             'Healthcheck': {'Test': ['NONE']}, 'WorkingDir': '/tmp',
             'Env': [k + '=' + v for k, v in policy.PROBE_ENV.items()]},
             'AppArmorProfile': 'docker-default', 'HostConfig': h,
             'Mounts': [{'Destination': '/model', 'Name': policy.MODEL_VOLUME, 'Type': 'volume',
                         'Source': str(policy.MODEL_ROOT.parent), 'Driver': 'local', 'RW': False,
                         'Propagation': ''},
                        {'Destination': '/probe', 'Source': '/tmp/probe', 'Type': 'bind', 'RW': False,
                         'Propagation': 'rprivate'}]}
        adapter.inspect = lambda cid: v
        adapter.verify_config(CID)
        for key, value in [('NetworkMode', 'host'), ('Privileged', True), ('MemorySwap', -1),
                           ('NanoCpus', 0), ('PidsLimit', 65), ('ReadonlyRootfs', False),
                           ('SecurityOpt', ['seccomp=unconfined']), ('CapAdd', ['SYS_ADMIN']),
                           ('ShmSize', 64*1024**2), ('GroupAdd', ['1000']), ('Devices', ['device']), ('PortBindings', {'80': 80})]:
            previous = h.copy()
            h[key] = value
            with self.assertRaises(policy.Refused, msg=key): adapter.verify_config(CID)
            h.clear()
            h.update(previous)
        for key, bad in [('Healthcheck', {'Test': ['CMD', 'foreign']}), ('WorkingDir', '/foreign')]:
            original = v['Config'][key]
            v['Config'][key] = bad
            with self.assertRaises(policy.Refused): adapter.verify_config(CID)
            v['Config'][key] = original
        def broken(label, mutate):
            saved = json.loads(json.dumps([v['Mounts'], h['Mounts']]))
            mutate()
            with self.assertRaises(policy.Refused, msg=label): adapter.verify_config(CID)
            v['Mounts'], h['Mounts'] = saved
        v['AppArmorProfile'] = ''
        adapter.verify_config(CID)  # not started: Docker has not applied the profile yet
        v['State'] = {'Running': True}
        with self.assertRaises(policy.Refused, msg='running without apparmor'): adapter.verify_config(CID)
        v['AppArmorProfile'] = 'docker-default'
        adapter.verify_config(CID)
        v['AppArmorProfile'] = 'unconfined'
        with self.assertRaises(policy.Refused, msg='unconfined'): adapter.verify_config(CID)
        v['AppArmorProfile'] = 'docker-default'
        del v['State']
        broken('model rw', lambda: v['Mounts'][0].update(RW=True))
        broken('model bind', lambda: v['Mounts'][0].update(Type='bind', Propagation='rslave'))
        broken('model wrong volume', lambda: v['Mounts'][0].update(Name='other'))
        broken('probe rw', lambda: v['Mounts'][1].update(RW=True))
        broken('probe propagation', lambda: v['Mounts'][1].update(Propagation='rslave'))
        broken('no subpath', lambda: h['Mounts'][0].pop('VolumeOptions'))
        broken('wrong subpath', lambda: h['Mounts'][0].update(VolumeOptions={'Subpath': 'x'}))
        broken('cfg rw', lambda: h['Mounts'][0].update(ReadOnly=False))
        broken('foreign source', lambda: v['Mounts'][0].update(Source='/foreign/model'))
        broken('foreign driver', lambda: v['Mounts'][0].update(Driver='foreign-driver'))
        broken('no driver', lambda: v['Mounts'][0].pop('Driver'))
        broken('probe not force recursive', lambda: h['Mounts'][1]['BindOptions'].update(ReadOnlyForceRecursive=False))
        broken('probe no bind options', lambda: h['Mounts'][1].pop('BindOptions'))
        broken('probe cfg rw', lambda: h['Mounts'][1].update(ReadOnly=False))
        broken('probe cfg propagation', lambda: h['Mounts'][1]['BindOptions'].update(Propagation='rslave'))
        broken('extra bind', lambda: h.update(Binds=['/:/host']))

    def test_live_command_not_called_by_worker_import(self):
        import importlib.util
        import sys
        spec = importlib.util.spec_from_file_location('c2_7_worker_test', Path(__file__).with_name('worker.py'))
        module = importlib.util.module_from_spec(spec)
        with patch.object(harness.subprocess, 'Popen', side_effect=AssertionError):
            spec.loader.exec_module(module)
        self.assertNotIn('faster_whisper', sys.modules)

    def test_ownership_check_rejects_foreign_id_label(self):
        adapter = harness.Docker('own', '/tmp/probe')
        adapter.command = lambda *args: json.dumps([{'Id': CID, 'Config': {'Labels': {policy.LABEL: 'foreign'}}}])
        with self.assertRaises(policy.Refused): adapter.inspect(CID)
        with self.assertRaises(policy.Refused): adapter.kill(CID, 'KILL')
        with self.assertRaises(policy.Refused): adapter.inspect('speaches')


if __name__ == '__main__':
    unittest.main()
