# SPDX-License-Identifier: AGPL-3.0-or-later
"""Deterministically deliver fake asynchronous terminal events; no sleeps/workers."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from synthetic.core import Consent, Context, Core, Evidence, Scope
from synthetic.fixtures import FakeClock, Frame, Person, Ticket
from synthetic.store import MockStore

CTX = Context('anna')
SCOPE = Scope(1, 'synthetic-evaluation', 'fake-only', 10, 20)


class AsyncTests(unittest.TestCase):
    def setUp(self):
        self.store = MockStore()
        self.addCleanup(self.store.close)
        self.clock = FakeClock()
        self.core = Core('anna', self.clock, self.store, SCOPE)
        self.ready()

    def ready(self):
        self.assertTrue(self.core.enable(CTX))
        self.assertTrue(self.core.set_roster(CTX, (Person.HOST, Person.GUEST)))
        for person in (Person.HOST, Person.GUEST):
            self.assertTrue(self.core.consent(CTX, Consent(
                person, self.core._versions.get(person, 0) + 1,
                self.core.binding(CTX), Evidence.INDIVIDUAL_FIXTURE)))
        self.assertTrue(self.core.start(CTX, self.core.generation(CTX)))

    def submit(self, frame=Frame.GREETING):
        self.assertTrue(self.core.enqueue(CTX, self.core.generation(CTX), frame))
        ticket = self.core.dispatch(CTX)
        self.assertIsNotNone(ticket)
        return ticket

    def test_cancelled_work_still_occupies_capacity(self):
        tickets = [self.submit() for _ in range(Core.MAX_PENDING)]
        self.core.pause(CTX)
        self.ready()
        # Behaviorally fails on S1: cancelling was treated as already acknowledged.
        self.assertFalse(self.core.enqueue(CTX, self.core.generation(CTX), Frame.GREETING))
        self.assertEqual(self.core._stt.pending, {})
        self.assertEqual(self.core._stt.outstanding, Core.MAX_PENDING)
        for ticket in reversed(tickets):
            self.assertTrue(self.core.ack_cancel(CTX, ticket))
            self.assertFalse(self.core.ack_cancel(CTX, ticket))
        self.assertEqual(self.core.status(), 'synthetic-closed')
        self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))
        self.ready()
        self.assertTrue(self.core.complete(CTX, self.submit()))

    def test_replacement_does_not_reset_worker_budget(self):
        tickets = [self.submit() for _ in range(Core.MAX_PENDING)]
        old = self.core
        for _ in range(12):
            self.core = Core('anna', self.clock, self.store, SCOPE)
        self.ready()
        self.assertFalse(self.core.enqueue(CTX, self.core.generation(CTX), Frame.GREETING))
        for ticket in tickets:
            self.assertFalse(old.complete(CTX, ticket))
            self.assertFalse(old.ack_cancel(CTX, ticket))
            self.assertFalse(self.core.complete(CTX, ticket))
        self.assertEqual(self.core._stt.outstanding, 0)
        self.assertEqual(self.core.read(CTX), ())
        self.ready()
        self.assertTrue(self.core.complete(CTX, self.submit()))

    def test_out_of_order_success_and_duplicate_terminal_events(self):
        tickets = [self.submit(frame) for frame in (Frame.GREETING, Frame.UNATTRIBUTED, Frame.INJECTION)]
        for ticket in reversed(tickets):
            self.assertFalse(self.core.ack_cancel(CTX, ticket))
            self.assertTrue(self.core.complete(CTX, ticket))
            self.assertFalse(self.core.complete(CTX, ticket))
            self.assertFalse(self.core.fail(CTX, ticket))
        self.assertEqual(self.core.published, 3)
        self.assertEqual(len(self.core.read(CTX)), 6)
        self.assertEqual(self.core.status(), 'synthetic-running')

    def test_failure_closes_siblings_but_late_failure_cannot_close_new_work(self):
        first, late, failed, last = [self.submit() for _ in range(4)]
        self.assertTrue(self.core.complete(CTX, last))
        self.assertTrue(self.core.fail(CTX, failed))
        self.assertEqual(self.core.status(), 'synthetic-closed')
        self.assertEqual(self.core._stt.pending, {})
        self.ready()
        current = self.submit()
        self.assertFalse(self.core.fail(CTX, first))
        self.assertFalse(self.core.complete(CTX, late))
        self.assertFalse(self.core.fail(CTX, failed))
        self.assertFalse(self.core.complete(CTX, last))
        self.assertEqual(self.core.status(), 'synthetic-running')
        self.assertTrue(self.core.complete(CTX, current))
        self.assertEqual(self.core.published, 2)

    def test_withdrawal_late_events_and_backup_never_resurrect(self):
        self.assertTrue(self.core.complete(CTX, self.submit()))
        backup = self.store.backup()
        tickets = [self.submit() for _ in range(3)]
        self.assertTrue(self.core.withdraw(CTX, Person.GUEST))
        self.assertFalse(self.core.complete(CTX, tickets[2]))
        self.assertFalse(self.core.fail(CTX, tickets[0]))
        self.assertTrue(self.core.ack_cancel(CTX, tickets[1]))
        self.assertTrue(self.core.cleanup(CTX))
        self.assertTrue(self.store.restore(backup, self.clock.now))
        self.assertEqual(self.core.read(CTX), ())
        self.assertEqual(self.store.cache, {})
        for table in ('artifacts', 'projections'):
            self.assertEqual(self.store._db.execute('SELECT count(*) FROM ' + table).fetchone()[0], 0)
        self.assertEqual(self.core._stt.outstanding, 0)
        self.assertFalse(self.core.live_admission)

    def test_untrusted_or_unknown_events_cannot_release_capacity(self):
        ticket = self.submit()
        self.core.pause(CTX)
        for ctx in (Context('boris'), Context('anna', True), {}):
            for name in ('complete', 'fail', 'ack_cancel'):
                self.assertFalse(getattr(self.core, name)(ctx, ticket))
        for fake in (Ticket(ticket.generation, ticket.serial + 1), 'audio.wav', b'RIFF', None):
            for name in ('complete', 'fail', 'ack_cancel'):
                self.assertFalse(getattr(self.core, name)(CTX, fake))
        self.assertEqual(self.core._stt.outstanding, 1)
        self.assertTrue(self.core.ack_cancel(CTX, ticket))

    def test_expiry_completion_cancels_siblings_without_publication(self):
        first, second = self.submit(), self.submit()
        self.clock.advance(10)
        self.assertFalse(self.core.complete(CTX, first))
        self.assertEqual(self.core.status(), 'synthetic-closed')
        self.assertEqual(self.core._stt.pending, {})
        self.assertTrue(self.core.ack_cancel(CTX, second))
        self.assertEqual(self.core.read(CTX), ())

    def test_mixed_queue_and_worker_capacity_and_no_ack_auto_resume(self):
        ticket = self.submit()
        for _ in range(Core.MAX_PENDING - 1):
            self.assertTrue(self.core.enqueue(CTX, self.core.generation(CTX), Frame.GREETING))
        self.assertFalse(self.core.enqueue(CTX, self.core.generation(CTX), Frame.GREETING))
        self.assertEqual(self.core._queue, [])
        self.assertEqual(self.core._stt.outstanding, 1)
        self.assertTrue(self.core.ack_cancel(CTX, ticket))
        self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))
        self.assertEqual(self.core.status(), 'synthetic-closed')


if __name__ == '__main__':
    unittest.main()
