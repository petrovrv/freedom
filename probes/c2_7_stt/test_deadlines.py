# SPDX-License-Identifier: AGPL-3.0-or-later
"""Real adapter composition over fake CLI transport; no child process launches."""
import json
import subprocess
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
import harness
import policy
from test_harness import CID, Clock, session


class Transport:
    def __init__(self, clock, dead_at=None, failure=None):
        self.clock, self.dead_at, self.failure = clock, dead_at, failure
        self.events = []
        self.killed = False

    def __call__(self, argv, deadline, clock):
        args = argv[4:]
        self.events.append((clock(), args, deadline))
        # Model the actual bounded_command .4s work + .1s reap reservation.
        available = min(.4, deadline - .1 - clock())
        policy.require(available > 0)
        if self.failure == args[0] or available < .399:
            clock.sleep(available + .1)
            raise policy.Refused()
        clock.sleep(.399)
        if args[:2] == ['kill', '--signal=KILL']:
            self.killed = True
        if args[0] == 'create':
            return CID
        if args[0] == 'inspect':
            dead = self.killed if self.dead_at is None else clock() >= self.dead_at
            return json.dumps([{'Id': CID, 'Name': '/c2-7-own-1',
                'Config': {'Labels': {policy.LABEL: 'own'}},
                'State': {'Running': not dead, 'Pid': 0 if dead else 7,
                          'Status': 'created' if dead else 'running'}}])
        return ''


class DeadlineTests(unittest.TestCase):
    def setup_adapter(self, **kw):
        clock = Clock()
        a = harness.Docker('own', '/tmp/probe')
        a.ids.add(CID)
        a.create_state = 'known'
        s = harness.Session(a, lambda: True, clock, clock.sleep)
        return clock, a, s, Transport(clock, **kw)

    def test_actual_composition_399_kill_invoked_within_two(self):
        clock, a, s, transport = self.setup_adapter()
        with patch.object(harness, 'bounded_command', transport):
            ok, elapsed = s.cleanup(CID)
        kill = next(t for t, args, _ in transport.events if args[:2] == ['kill', '--signal=KILL'])
        self.assertAlmostEqual(kill, 1.197)
        self.assertLessEqual(kill, 2)
        self.assertTrue(ok)
        self.assertLessEqual(elapsed, 6.5)
        self.assertEqual(a.create_state, 'absent')
        self.assertTrue(all(t < end for t, _, end in transport.events))

    def test_late_proof_reserves_full_removal_composition(self):
        clock, a, s, transport = self.setup_adapter(dead_at=4.2)
        with patch.object(harness, 'bounded_command', transport):
            ok, elapsed = s.cleanup(CID)
        self.assertTrue(ok)
        self.assertGreater(elapsed, 5)  # Removal is distinct from termination proof.
        self.assertLessEqual(elapsed, 6.5)
        rm = next(t for t, args, _ in transport.events if args[0] == 'rm')
        self.assertLessEqual(rm - .399, 5)  # Initial death proof was earlier still.

    def test_proof_after_deadline_is_not_accepted(self):
        clock, a, s, transport = self.setup_adapter(dead_at=5.01)
        with patch.object(harness, 'bounded_command', transport):
            ok, elapsed = s.cleanup(CID)
        self.assertFalse(ok)
        self.assertTrue(s.blocked)
        self.assertNotIn('rm', [args[0] for _, args, _ in transport.events])
        self.assertLessEqual(elapsed, 5)

    def test_late_successful_proof_is_rejected(self):
        clock, a, s, _ = self.setup_adapter()
        def late(cid):
            clock.sleep(5.01)
            return True
        a.stopped_empty = late
        self.assertFalse(s.safe_proof(CID, 5))

    def test_immediate_proof_errors_do_not_busy_loop_at_reservation_edge(self):
        s, a, clock = session('ignore_term')
        a.stopped_empty = Mock(side_effect=policy.Refused)
        self.assertFalse(s.cleanup(CID)[0])
        self.assertLessEqual(clock(), 5)
        self.assertIn('KILL', a.calls)

    def test_all_create_commands_share_absolute_deadline(self):
        clock, a, s, transport = self.setup_adapter()
        a.ids.clear()
        with patch.object(harness, 'bounded_command', transport):
            self.assertEqual(s.call('create', 1, until=1), CID)
        self.assertEqual([end for _, _, end in transport.events], [1, 1])

    def test_composite_remove_cannot_spend_fresh_budget_per_command(self):
        clock, a, s, transport = self.setup_adapter(dead_at=0)
        with patch.object(harness, 'bounded_command', transport), self.assertRaises(policy.Refused):
            s.call('remove', CID, until=.7)
        self.assertLessEqual(clock(), .7)
        self.assertIn(CID, a.ids)
        self.assertNotIn('ps', [args[0] for _, args, _ in transport.events])

    def test_signal_timeout_and_reap_still_reserve_kill_invocation(self):
        clock, a, s, transport = self.setup_adapter(failure='kill')
        with patch.object(harness, 'bounded_command', transport):
            ok, elapsed = s.cleanup(CID)
        self.assertFalse(ok)
        kill = next(t for t, args, _ in transport.events if args[:2] == ['kill', '--signal=KILL'])
        self.assertLessEqual(kill, 2)
        self.assertLessEqual(elapsed, 5)
        self.assertIn(CID, a.ids)

    def test_create_id_then_inspect_failure_retains_payload(self):
        clock, a, s, transport = self.setup_adapter(failure='inspect')
        a.ids.clear()
        with patch.object(harness, 'bounded_command', transport), self.assertRaises(policy.Refused):
            s.call('create', 1, until=1)
        self.assertIn(CID, a.ids)
        self.assertFalse(harness.cleanup_payload(a, Mock()))

    def test_unknown_create_and_recovery_failure_retain_detached_payload(self):
        clock, a, s, transport = self.setup_adapter(failure='create')
        a.ids.clear()
        a.create_state = 'never_created'
        with patch.object(harness, 'bounded_command', transport), self.assertRaises(policy.Refused):
            s.call('create', 1, until=1)
        self.assertEqual(a.create_state, 'uncertain')
        transport.failure = 'inspect'
        with patch.object(harness, 'bounded_command', transport), self.assertRaises(policy.Refused):
            s.call('recover_created', until=clock() + 1)
        payload = Mock()
        self.assertFalse(harness.cleanup_payload(a, payload))
        self.assertEqual(payload.mock_calls, [])
        self.assertFalse(a.ids)

    def test_create_failure_recovered_for_cleanup_only(self):
        clock, a, s, transport = self.setup_adapter(failure='create')
        a.ids.clear()
        with patch.object(harness, 'bounded_command', transport), self.assertRaises(policy.Refused):
            s.call('create', 1, until=1)
        transport.failure = None
        with patch.object(harness, 'bounded_command', transport):
            self.assertEqual(s.call('recover_created', until=clock() + 1), CID)
            self.assertTrue(s.cleanup(CID)[0])
        self.assertEqual(a.create_state, 'absent')
        self.assertNotIn('start', [args[0] for _, args, _ in transport.events])

    def test_detached_positive_absent_and_never_created_cleanup(self):
        from unittest.mock import MagicMock
        for state in ('never_created', 'absent'):
            a = harness.Docker('own', '/tmp/probe')
            a.create_state = state
            payload = MagicMock()
            payload.exists.return_value = False
            self.assertTrue(harness.cleanup_payload(a, payload))
            payload.rmdir.assert_called_once()
        a.ids.add(CID)
        self.assertFalse(harness.cleanup_payload(a, Mock()))

    def test_attempt_reserves_full_tail_with_actual_cleanup_adapter(self):
        s, fake, clock = session('ignore_term', phases=['ready', 'load'])
        a = harness.Docker('own', '/tmp/probe')
        a.ids.add(CID)
        a.create_state = 'known'
        a.clock = clock
        transport = Transport(clock)
        # Preserve actual Docker command/inspect/kill/proof/remove composition.
        for op in ('kill', 'stopped_empty', 'remove'):
            def composed(*args, op=op):
                a.deadline = fake.deadline
                return getattr(a, op)(*args)
            setattr(fake, op, composed)
        with patch.object(harness, 'bounded_command', transport):
            out = s.run()
        self.assertEqual(out['attempts'][0]['exit'], 'timeout')
        self.assertLessEqual(out['attempts'][0]['elapsed_s'], 90)
        self.assertTrue(out['attempts'][0]['cleanup'])
        kill = next(t for t, args, _ in transport.events if args[:2] == ['kill', '--signal=KILL'])
        self.assertLess(kill, 90)
        self.assertLessEqual(clock(), 300)

    def test_traversal_error_fails_closed(self):
        root = Path(__file__).parent.resolve()
        def denied(*args, **kwargs):
            kwargs['onerror'](PermissionError('optional subtree unreadable'))
            return iter(())
        with patch.object(policy.os, 'walk', denied), self.assertRaises(policy.Refused):
            policy.contained_repository(root)

    def test_transport_timeout_reap_and_no_remaining_budget(self):
        for reap_hangs in (False, True):
            clock = Clock()
            proc = Mock()
            proc.stdout.fileno.return_value = 10
            proc.poll.return_value = None
            def wait(timeout):
                clock.sleep(timeout)
                if reap_hangs:
                    raise subprocess.TimeoutExpired('fake', timeout)
                proc.poll.return_value = -9
            proc.wait.side_effect = wait
            def select(*args):
                clock.sleep(args[-1])
                return [], [], []
            with patch.object(harness.subprocess, 'Popen', return_value=proc), \
                 patch.object(harness.os, 'set_blocking'), \
                 patch.object(harness.select, 'select', select), self.assertRaises(policy.Refused):
                harness.bounded_command(['fake'], .5, clock)
            self.assertLessEqual(clock(), .5)
            proc.kill.assert_called_once()
            proc.stdout.close.assert_called_once()
        with patch.object(harness.subprocess, 'Popen', side_effect=AssertionError), self.assertRaises(policy.Refused):
            harness.bounded_command(['fake'], clock(), clock)

    def test_transport_spawn_time_is_inside_budget(self):
        clock = Clock()
        proc = Mock()
        proc.poll.return_value = 0
        def spawn(*args, **kwargs):
            clock.sleep(.45)
            return proc
        with patch.object(harness.subprocess, 'Popen', spawn), \
             patch.object(harness.os, 'set_blocking'), self.assertRaises(policy.Refused):
            harness.bounded_command(['fake'], .5, clock)
        self.assertEqual(clock(), .45)

    def test_transport_setup_failure_reaps_owned_child(self):
        clock = Clock()
        proc = Mock()
        proc.poll.return_value = None
        def reaped(timeout):
            proc.poll.return_value = -9
        proc.wait.side_effect = reaped
        with patch.object(harness.subprocess, 'Popen', return_value=proc), \
             patch.object(harness.os, 'set_blocking', side_effect=OSError), self.assertRaises(OSError):
            harness.bounded_command(['fake'], .5, clock)
        proc.kill.assert_called_once()
        proc.wait.assert_called_once()
        proc.stdout.close.assert_called_once()


if __name__ == '__main__':
    unittest.main()
