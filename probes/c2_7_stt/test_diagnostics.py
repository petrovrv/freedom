# SPDX-License-Identifier: AGPL-3.0-or-later
"""Refusals record stage, exception class, exit code and bounded stderr."""
import sys
import time
import unittest
import harness
import policy


class DiagnosticsTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == 'linux', 'Linux-only CLI helper')
    def test_failing_cli_reports_stderr_and_code_up_to_4k(self):
        script = ["/bin/sh", "-c", "yes xxxxxxxxx | head -c 6000 >&2; exit 3"]
        with self.assertRaises(policy.Refused):
            harness.bounded_command(script, time.monotonic() + 2)
        d = harness.LAST_COMMAND_DIAGNOSTIC
        self.assertEqual(d['returncode'], 3)
        self.assertEqual(len(d['stderr']), 4096)

    def test_session_failure_names_stage_and_adapter_diag(self):
        class A:
            deadline = None
            diag = None
            def boom(self):
                self.diag = {'command': 'start', 'error': 'Refused', 'returncode': 125, 'stderr': 'permission denied'}
                raise policy.Refused('contract_refused')
        s = harness.Session(A(), lambda: True)
        with self.assertRaises(policy.Refused):
            s.call('boom', until=time.monotonic() + 5)
        self.assertEqual(s.failure['stage'], 'boom')
        self.assertEqual(s.failure['adapter']['stderr'], 'permission denied')

    @unittest.skipUnless(sys.platform == 'linux', 'Linux-only CLI helper')
    def test_stale_diagnostic_cleared_when_next_command_fails_early(self):
        harness.LAST_COMMAND_DIAGNOSTIC.update(returncode=9, stderr='old')
        with self.assertRaises(policy.Refused):
            harness.bounded_command(['/bin/true'], time.monotonic())
        self.assertNotIn('stderr', harness.LAST_COMMAND_DIAGNOSTIC)


if __name__ == '__main__':
    unittest.main()
