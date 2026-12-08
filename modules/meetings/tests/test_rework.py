# SPDX-License-Identifier: AGPL-3.0-or-later
"""Behavioral regressions for stable-occurrence replacement and withdrawal."""
from dataclasses import replace
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from synthetic.calendar import Event, FakeCalendar
from synthetic.core import Consent, Context, Core, Evidence, Scope
from synthetic.fixtures import FakeClock, Frame, Person
from synthetic.store import MockStore

CTX = Context('anna')
SCOPE = Scope(1, 'synthetic-evaluation', 'fake-only', 10, 20)
ROSTER = (Person.HOST, Person.GUEST)


class ReworkTests(unittest.TestCase):
    def setUp(self):
        self.store = MockStore()
        self.addCleanup(self.store.close)
        self.clock = FakeClock()
        self.event = Event('anna', 'aiwb://anna/calendar/event/' + '0' * 26,
                           'a' * 22 + '_20261201', '2026-12-01', '2026-12-01', 1, recurring=True)
        self.calendar = FakeCalendar((self.event,))
        self.link = self.calendar.resolve(CTX, self.event.ref, 1)
        self.core = self.new_core()

    def new_core(self, link=None):
        return Core('anna', self.clock, self.store, SCOPE, link or self.link)

    def responses(self, core, people=ROSTER):
        records = tuple(Consent(p, core._versions.get(p, 0) + 1, core.binding(CTX),
                                Evidence.INDIVIDUAL_FIXTURE) for p in people)
        for record in records:
            self.assertTrue(core.consent(CTX, record))
        return records

    def ready(self, core):
        self.assertTrue(core.enable(CTX))
        self.assertTrue(core.set_roster(CTX, ROSTER))
        records = self.responses(core)
        self.assertTrue(core.start(CTX, core.generation(CTX)))
        return records

    def pending(self, core):
        self.assertTrue(core.enqueue(CTX, core.generation(CTX), Frame.UNATTRIBUTED))
        ticket = core.dispatch(CTX)
        self.assertIsNotNone(ticket)
        return ticket

    def material(self):
        self.ready(self.core)
        self.assertTrue(self.core.complete(CTX, self.pending(self.core)))
        self.assertEqual({r[0] for r in self.core.read(CTX)}, {'transcript', 'minutes'})
        return self.store.backup(), self.pending(self.core)

    def erased(self, core, backup, ticket):
        self.assertFalse(core._running)
        self.assertEqual(core._queue, [])
        self.assertEqual(core._stt.pending, {})
        self.assertFalse(core.start(CTX, core.generation(CTX)))
        self.assertFalse(core.enqueue(CTX, core.generation(CTX), Frame.GREETING))
        self.assertFalse(core.complete(CTX, ticket))
        self.assertTrue(self.store.revoked(self.link.meeting))
        self.assertTrue(self.store.restore(backup, self.clock.now))
        self.assertEqual(core.read(CTX), ())
        for table in ('artifacts', 'projections'):
            self.assertEqual(self.store._db.execute('SELECT count(*) FROM ' + table).fetchone()[0], 0)
        self.assertEqual(self.store.cache, {})

    def test_same_occurrence_replacements_reject_all_old_responses_and_callbacks(self):
        records = list(self.ready(self.core))
        old_workers = []
        for _ in range(3):
            old = self.core
            old_generation = old.generation(CTX)
            ticket = self.pending(old)
            old_workers.append((old, ticket))
            self.assertTrue(old.set_roster(CTX, (Person.HOST,)))
            self.assertTrue(old.set_roster(CTX, ROSTER))
            self.assertFalse(old.consent(CTX, records[-1]))
            self.core = self.new_core()
            self.assertTrue(self.core.enable(CTX))
            self.assertTrue(self.core.set_roster(CTX, ROSTER))
            self.assertEqual(self.core.binding(CTX).meeting, self.link.meeting)
            for record in records:
                self.assertFalse(self.core.consent(CTX, record), 'old individual response replayed')
            self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))
            records.extend(self.responses(self.core))
            self.assertFalse(self.core.start(CTX, old_generation))
            self.assertTrue(self.core.start(CTX, self.core.generation(CTX)))
            for worker, stale in old_workers:
                self.assertFalse(worker.complete(CTX, stale))
                self.assertEqual(worker._stt.pending, {})
                self.assertFalse(self.core.complete(CTX, stale))
            self.assertTrue(self.core.complete(CTX, self.pending(self.core)))

    def test_departed_guest_can_withdraw_retained_material(self):
        backup, ticket = self.material()
        self.assertTrue(self.core.set_roster(CTX, (Person.HOST,)))
        self.assertTrue(self.core.withdraw(CTX, Person.GUEST))
        self.erased(self.core, backup, ticket)

    def test_unknown_roster_host_can_withdraw_retained_material(self):
        backup, ticket = self.material()
        self.assertTrue(self.core.set_roster(CTX, None))
        self.assertTrue(self.core.withdraw(CTX, Person.HOST))
        self.erased(self.core, backup, ticket)

    def test_historical_withdrawal_survives_multiple_replacements(self):
        backup, ticket = self.material()
        old = self.core
        self.assertTrue(old.set_roster(CTX, (Person.HOST,)))
        self.core = self.new_core()
        self.core = self.new_core()
        # Replacement starts disabled, without a current roster or new responses.
        self.assertFalse(old.withdraw(CTX, Person.GUEST))
        self.assertTrue(self.core.withdraw(CTX, Person.GUEST))
        self.assertFalse(old.complete(CTX, ticket))
        self.erased(self.core, backup, ticket)

    def test_historical_withdrawal_rejects_foreign_shared_and_unrelated(self):
        backup, ticket = self.material()
        self.core.set_roster(CTX, None)
        self.core = self.new_core()
        for ctx in (Context('boris'), Context('anna', True), {'environment': 'anna'}):
            self.assertFalse(self.core.withdraw(ctx, Person.GUEST))
        self.assertFalse(self.core.withdraw(CTX, Person.LISTENER))
        self.assertFalse(self.core.withdraw(CTX, 'fixture-guest'))
        self.assertFalse(self.store.revoked(self.link.meeting))
        self.assertEqual(len(self.core.read(CTX)), 2)
        self.assertTrue(self.core.withdraw(CTX, Person.GUEST))
        self.erased(self.core, backup, ticket)

    def test_participation_without_consent_can_withdraw_but_other_occurrence_cannot(self):
        self.assertTrue(self.core.set_roster(CTX, (Person.HOST, Person.LISTENER)))
        self.assertTrue(self.core.set_roster(CTX, None))
        self.core = self.new_core()
        self.assertTrue(self.core.withdraw(CTX, Person.LISTENER))
        other = replace(self.event, ref='a' * 22 + '_20261202', original_start='2026-12-02')
        self.calendar.events = (self.event, other)
        link = self.calendar.resolve(CTX, other.ref, 1)
        other_core = self.new_core(link)
        self.assertFalse(other_core.withdraw(CTX, Person.LISTENER))
        self.ready(other_core)
        self.assertTrue(other_core.complete(CTX, self.pending(other_core)))
        self.assertTrue(other_core.delete(CTX))
        self.assertEqual(other_core.read(CTX), ())

    def test_replacement_retains_terminal_restriction_and_retry_history(self):
        for failure in ('none', 'purge', 'journal'):
            with self.subTest(failure=failure):
                # Each scenario needs a separate stable occurrence and store.
                self.store = MockStore()
                self.addCleanup(self.store.close)
                self.core = self.new_core()
                records = self.ready(self.core)
                self.assertTrue(self.core.complete(CTX, self.pending(self.core)))
                backup, ticket = self.store.backup(), self.pending(self.core)
                if failure == 'purge':
                    self.store.fail_purge = True
                if failure == 'journal':
                    self.store._db.execute("CREATE TRIGGER reject_revoke BEFORE INSERT ON revoked BEGIN SELECT RAISE(FAIL, 'fixture_failure'); END")
                self.assertEqual(self.core.withdraw(CTX, Person.GUEST), failure == 'none')
                old = self.core
                self.core = self.new_core()
                self.assertTrue(self.core.enable(CTX))
                self.assertTrue(self.core.set_roster(CTX, ROSTER))
                for record in records:
                    self.assertFalse(self.core.consent(CTX, record))
                self.responses(self.core)
                self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))
                self.assertEqual(self.core.read(CTX), ())
                if failure != 'none':
                    self.assertFalse(self.store.restore(backup, 0))
                self.core.set_roster(CTX, None)
                self.core = self.new_core()
                if failure == 'journal':
                    self.store._db.execute('DROP TRIGGER reject_revoke')
                self.store.fail_purge = False
                self.assertTrue(self.core.withdraw(CTX, Person.GUEST))
                self.assertFalse(old.complete(CTX, ticket))
                self.erased(self.core, backup, ticket)


if __name__ == '__main__':
    unittest.main()
