# SPDX-License-Identifier: AGPL-3.0-or-later
"""Refusals record stage, exception class, exit code and reason class (no raw stderr)."""
import json
import os
import tempfile
import sys
import time
import unittest
import harness
import policy


class DiagnosticsTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == 'linux', 'Linux-only CLI helper')
    def test_failing_cli_reports_code_and_reason_never_raw_stderr(self):
        script = ["/bin/sh", "-c", "echo 'Error response from daemon: invalid mount config /private/example/credentials SYNTHETIC_SECRET' >&2; exit 3"]
        with self.assertRaises(policy.Refused):
            harness.bounded_command(script, time.monotonic() + 2)
        d = harness.LAST_COMMAND_DIAGNOSTIC
        self.assertEqual(d['returncode'], 3)
        self.assertEqual(d['reason'], 'invalid_mount')
        self.assertNotIn('stderr', d)
        self.assertNotIn('SYNTHETIC_SECRET', json.dumps(d))
        self.assertNotIn('/private', json.dumps(d))

    @unittest.skipUnless(sys.platform == 'linux', 'Linux-only CLI helper')
    def test_noisy_stderr_is_bounded_in_memory_and_does_not_block(self):
        before = set(os.listdir(tempfile.gettempdir()))
        script = ["/bin/sh", "-c", "yes 'permission denied xxxxxxxx' | head -c 3000000 >&2; echo ok"]
        out = harness.bounded_command(script, time.monotonic() + 3)
        self.assertEqual(out.strip(), 'ok')
        self.assertEqual(harness.LAST_COMMAND_DIAGNOSTIC['reason'], 'permission_denied')
        self.assertEqual(set(os.listdir(tempfile.gettempdir())) - before, set())

    def test_classifier_closed_set(self):
        cases = {'permission denied': 'permission_denied', 'No such container: x': 'no_such_object',
                 'OCI runtime create failed': 'oci_runtime', 'unknown flag --x': 'invalid_argument',
                 'something odd /secret/path': 'other', '': 'empty'}
        allowed = {r for r, _ in harness.STDERR_REASONS} | {'other', 'empty'}
        for text, reason in cases.items():
            self.assertEqual(harness.classify_stderr(text), reason)
            self.assertIn(harness.classify_stderr(text), allowed)

    def test_command_error_diag_has_no_raw_text(self):
        a = harness.Docker('t', '/tmp/x')
        a.deadline = time.monotonic() + 5
        def fail(*args, **kw):
            harness.LAST_COMMAND_DIAGNOSTIC.update(returncode=1, reason='other')
            raise policy.Refused('contract_refused')
        orig = harness.bounded_command
        harness.bounded_command = fail
        try:
            with self.assertRaises(policy.Refused):
                a.command('start', 'abc')
        finally:
            harness.bounded_command = orig
        self.assertEqual(a.diag, {'command': 'start', 'error': 'Refused', 'returncode': 1, 'reason': 'other'})

    def test_stale_diagnostic_cleared_when_next_command_fails_early(self):
        harness.LAST_COMMAND_DIAGNOSTIC.update(returncode=9, reason='old')
        with self.assertRaises(policy.Refused):
            harness.bounded_command(['/bin/true'], time.monotonic())
        self.assertEqual(harness.LAST_COMMAND_DIAGNOSTIC, {})


if __name__ == '__main__':
    unittest.main()
