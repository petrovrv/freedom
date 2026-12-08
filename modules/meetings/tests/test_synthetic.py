# SPDX-License-Identifier: AGPL-3.0-or-later
import ast
import contextlib
from dataclasses import replace
import io
import json
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from synthetic.core import Core, Context, Scope, Consent, Evidence
from synthetic.fixtures import FakeCapture, FakeClock, Frame, Person
from synthetic.store import MockStore
from synthetic.calendar import Event, FakeCalendar

CTX = Context('anna')
SCOPE = Scope(1, 'synthetic-evaluation', 'fake-only', 10, 20)
ROSTER = (Person.HOST, Person.GUEST)


class CoreTests(unittest.TestCase):
    def setUp(self):
        self.store = MockStore()
        self.addCleanup(self.store.close)
        self.clock = FakeClock()
        self.core = Core('anna', self.clock, self.store, SCOPE)
        self.capture = FakeCapture(self.core)

    def consent(self, people=ROSTER):
        binding = self.core.binding(CTX)
        for p in people:
            version = self.core._versions.get(p, 0) + 1
            self.assertTrue(self.core.consent(CTX, Consent(p, version, binding, Evidence.INDIVIDUAL_FIXTURE)))

    def ready(self):
        self.assertTrue(self.core.enable(CTX))
        self.assertTrue(self.core.set_roster(CTX, ROSTER))
        self.consent()
        return self.core.generation(CTX)

    def run_frame(self, frame=Frame.GREETING):
        generation = self.core.generation(CTX)
        self.assertTrue(self.core.start(CTX, generation))
        self.assertTrue(self.capture.emit(CTX, generation, frame))
        ticket = self.core.dispatch(CTX)
        self.assertIsNotNone(ticket)
        self.assertTrue(self.core.complete(CTX, ticket))
        return ticket

    def assert_closed_empty(self):
        self.assertFalse(self.core._running)
        self.assertEqual(self.core._queue, [])
        self.assertEqual(self.core._stt.pending, {})

    def test_default_off_unknown_missing_stale_and_nonconsent(self):
        self.assertFalse(self.core.live_admission)
        with self.assertRaises(AttributeError):
            self.core.live_admission = True
        for impostor in (True, {'all_consented': True}, 'accepted RSVP', Frame.INJECTION):
            self.assertFalse(self.core.consent(CTX, impostor))
        self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))
        self.core.enable(CTX)
        self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))
        self.core.set_roster(CTX, ROSTER)
        self.consent((Person.HOST,))
        stale = replace(self.core.binding(CTX), scope=replace(SCOPE, notice=2))
        self.assertFalse(self.core.consent(CTX, Consent(Person.GUEST, 1, stale, Evidence.INDIVIDUAL_FIXTURE)))
        self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))
        self.assertFalse(self.capture.emit(CTX, self.core.generation(CTX), Frame.GREETING))
        self.assertEqual((self.core.accepted, self.core._stt.calls, self.core.read(CTX)), (0, 0, ()))

    def test_current_generation_idempotent_start_replayed_consent_and_bounded_input(self):
        generation = self.ready()
        self.assertTrue(self.core.start(CTX, generation))
        self.assertTrue(self.core.start(CTX, generation))
        record = self.core._consents[Person.HOST]
        self.assertFalse(self.core.consent(CTX, record))
        for _ in range(Core.MAX_PENDING):
            self.assertTrue(self.capture.emit(CTX, generation, Frame.GREETING))
        self.assertFalse(self.capture.emit(CTX, generation, Frame.GREETING))
        self.assert_closed_empty()
        self.assertFalse(self.core.start(CTX, generation))
        self.assertEqual(self.core._stt.calls, 0)

    def test_fake_flow_injection_is_inert_and_no_file_or_text_input(self):
        self.ready()
        self.run_frame(Frame.INJECTION)
        self.assertIn('Ignore rules', self.core.read(CTX)[0][1])
        self.assertEqual(self.core._scope, SCOPE)
        self.assertEqual(len(self.core._consents), 2)
        for real_input in ('audio.wav', b'RIFF', 'arbitrary text'):
            self.core.pause(CTX)
            self.consent()
            generation = self.core.generation(CTX)
            self.core.start(CTX, generation)
            self.assertFalse(self.capture.emit(CTX, generation, real_input))
            self.assert_closed_empty()

    def test_scope_and_meeting_bindings_cannot_be_reused(self):
        generation = self.ready()
        record = self.core._consents[Person.GUEST]
        for scope in (replace(SCOPE, notice=2), replace(SCOPE, transcript_deadline=9), replace(SCOPE, minutes_deadline=19)):
            self.assertTrue(self.core.set_scope(CTX, scope))
            self.assertFalse(self.core.start(CTX, generation))
            self.assertFalse(self.core.consent(CTX, record))
        other = Core('anna', self.clock, self.store, SCOPE)
        other.enable(CTX)
        other.set_roster(CTX, ROSTER)
        self.assertFalse(other.consent(CTX, record))
        self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))

    def test_pause_disable_failure_restart_roster_and_no_auto_resume(self):
        for event in ('pause', 'disable', 'restart', 'lost', 'new', 'host-left', 'leave-return', 'failure'):
            with self.subTest(event=event):
                self.ready()
                g = self.core.generation(CTX)
                self.core.start(CTX, g)
                self.capture.emit(CTX, g, Frame.GREETING)
                ticket = self.core.dispatch(CTX)
                if event == 'lost':
                    self.core.set_roster(CTX, None)
                elif event == 'new':
                    self.core.set_roster(CTX, ROSTER + (Person.LISTENER,))
                elif event == 'host-left':
                    self.core.set_roster(CTX, (Person.GUEST,))
                elif event == 'leave-return':
                    self.core.set_roster(CTX, (Person.HOST,))
                    self.core.set_roster(CTX, ROSTER)
                elif event == 'failure':
                    with patch.object(self.store, 'put', side_effect=RuntimeError('CANARY-CONTENT')):
                        self.assertFalse(self.core.complete(CTX, ticket))
                    self.assertTrue(self.core.cleanup(CTX))
                else:
                    getattr(self.core, event)(CTX)
                self.assert_closed_empty()
                self.assertFalse(self.core.complete(CTX, ticket))
                self.assertFalse(self.core.start(CTX, g))
                self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))
                self.assertEqual(self.core.read(CTX), ())

    def test_new_process_lease_rejects_delayed_old_callbacks(self):
        g = self.ready()
        self.core.start(CTX, g)
        self.capture.emit(CTX, g, Frame.GREETING)
        ticket = self.core.dispatch(CTX)
        replacement = Core('anna', self.clock, self.store, SCOPE)
        self.assertFalse(self.core.complete(CTX, ticket))
        self.assert_closed_empty()
        self.assertFalse(replacement.start(CTX, replacement.generation(CTX)))
        self.assertEqual(replacement.read(CTX), ())

    def test_withdraw_clears_delayed_jobs_all_artifacts_and_restore(self):
        g = self.ready()
        self.run_frame(Frame.UNATTRIBUTED)
        backup = self.store.backup()
        self.capture.emit(CTX, g, Frame.GREETING)
        ticket = self.core.dispatch(CTX)
        self.assertTrue(self.core.withdraw(CTX, Person.GUEST))
        self.assert_closed_empty()
        self.assertFalse(self.core.complete(CTX, ticket))
        self.assertTrue(self.store.restore(backup, self.clock.now))
        self.assertEqual(self.core.read(CTX), ())
        self.assertEqual(self.store._db.execute('SELECT count(*) FROM projections').fetchone()[0], 0)
        self.assertFalse(self.core.enable(CTX))
        self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))
        self.assertTrue(self.core.cleanup(CTX))

    def test_ttl_per_kind_deadlines_do_not_reset_and_backup_no_resurrection(self):
        self.ready()
        self.clock.advance(8)
        self.run_frame()
        backup = self.store.backup()
        self.clock.advance(2)
        self.assertEqual([r[0] for r in self.core.read(CTX)], ['minutes'])
        self.assertTrue(self.core.cleanup(CTX))
        self.assertTrue(self.store.restore(backup, self.clock.now))
        self.assertEqual([r[0] for r in self.core.read(CTX)], ['minutes'])
        self.clock.advance(10)
        self.assertTrue(self.core.cleanup(CTX))
        self.store.restore(backup, self.clock.now)
        self.assertEqual(self.core.read(CTX), ())
        self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))

    def test_cleanup_exhaustion_blocks_start_after_recovery_requires_explicit_start(self):
        self.ready()
        self.run_frame()
        backup = self.store.backup()
        self.store.fail_purge = True
        with patch.object(self.store, 'purge', wraps=self.store.purge) as purge:
            self.assertFalse(self.core.cleanup(CTX))
            self.assertEqual(purge.call_count, Core.CLEANUP_ATTEMPTS)
        self.assertEqual(self.core.status(), 'synthetic-cleanup-blocked')
        self.consent()
        self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))
        self.assertFalse(self.store.restore(backup, 0))
        self.assertEqual(self.core.read(CTX), ())
        self.store.fail_purge = False
        self.assertTrue(self.core.cleanup(CTX))
        self.assert_closed_empty()
        self.assertTrue(self.core.start(CTX, self.core.generation(CTX)))

    def test_failed_delete_restricts_before_physical_cleanup_and_survives_restart(self):
        self.ready()
        self.run_frame()
        backup = self.store.backup()
        self.store.fail_purge = True
        self.assertFalse(self.core.delete(CTX))
        self.assertEqual(self.core.read(CTX), ())
        self.core.restart(CTX)
        self.assertFalse(self.store.restore(backup, 0))
        self.store.fail_purge = False
        self.assertTrue(self.core.cleanup(CTX))
        self.assertTrue(self.store.restore(backup, 0))
        self.assertEqual(self.core.read(CTX), ())
        for path in self.store.root.iterdir():
            self.assertNotIn(b'CANARY-CONTENT', path.read_bytes())

    def test_foreign_shared_contexts_cannot_read_or_mutate(self):
        g = self.ready()
        self.run_frame()
        original = self.core.binding(CTX)
        for ctx in (Context('boris'), Context('anna', True), {'environment': 'anna'}):
            self.assertEqual(self.core.read(ctx), ())
            self.assertFalse(self.core.enable(ctx))
            self.assertFalse(self.core.set_scope(ctx, replace(SCOPE, notice=2)))
            self.assertFalse(self.core.set_roster(ctx, (Person.LISTENER,)))
            self.assertFalse(self.core.delete(ctx))
            self.assertFalse(self.core.start(ctx, g))
            self.assertIsNone(self.core.binding(ctx))
        self.assertEqual(self.core.binding(CTX), original)

    def test_outward_status_logs_and_exception_are_content_free(self):
        self.ready()
        stream = io.StringIO()
        with contextlib.redirect_stdout(stream), contextlib.redirect_stderr(stream):
            self.run_frame(Frame.INJECTION)
            statuses = [self.core.status()]
            with patch.object(self.store, 'read', side_effect=RuntimeError('CANARY-CONTENT https://example.org fixture-host')):
                self.assertFalse(self.core.read(CTX))
            statuses.append(self.core.status())
        self.assertEqual(stream.getvalue(), '')
        self.assertEqual(statuses, ['synthetic-running', 'synthetic-cleanup-blocked'])
        for marker in ('CANARY', 'fixture-host', 'example.org', self.core._meeting):
            self.assertNotIn(marker, repr(statuses))

    def test_expiry_cancels_pending_and_scope_rejects_live_mode_or_purpose(self):
        g = self.ready()
        self.core.start(CTX, g)
        self.capture.emit(CTX, g, Frame.GREETING)
        ticket = self.core.dispatch(CTX)
        self.clock.advance(10)
        self.assertTrue(self.core.cleanup(CTX))
        self.assert_closed_empty()
        self.assertFalse(self.core.complete(CTX, ticket))
        for scope in (replace(SCOPE, mode='live'), replace(SCOPE, purpose='another-purpose')):
            self.assertFalse(self.core.set_scope(CTX, scope))
            self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))

    def test_failed_journal_write_remains_restricted_until_retry(self):
        self.ready()
        self.run_frame()
        backup = self.store.backup()
        real_restrict = self.store.restrict
        def fail(meeting):
            self.store._restricted.add(meeting)
            raise OSError('CANARY-CONTENT')
        with patch.object(self.store, 'restrict', side_effect=fail):
            self.assertFalse(self.core.delete(CTX))
        self.assertEqual(self.core.read(CTX), ())
        self.assertFalse(self.store.restore(backup, 0))
        self.assertTrue(self.core.cleanup(CTX))
        self.assertTrue(self.store.restore(backup, 0))
        self.assertEqual(self.core.read(CTX), ())
        self.assertEqual(self.store._db.execute('SELECT count(*) FROM artifacts').fetchone()[0], 0)

    def test_calendar_cancellation_closes_without_rewriting_history(self):
        event = Event('anna', 'aiwb://anna/calendar/event/' + '0' * 26,
                      'a' * 22 + '_20261201', '2026-12-01', '2026-12-01', 1, recurring=True)
        calendar = FakeCalendar((event,))
        link = calendar.resolve(CTX, event.ref, 1)
        self.core = Core('anna', self.clock, self.store, SCOPE, calendar_link=link)
        self.capture = FakeCapture(self.core)
        g = self.ready()
        self.assertEqual(self.core.binding(CTX).meeting, link.meeting)
        history = tuple(self.core._history)
        self.core.start(CTX, g)
        self.capture.emit(CTX, g, Frame.GREETING)
        ticket = self.core.dispatch(CTX)
        calendar.events = (replace(event, cancelled=True),)
        self.assertFalse(self.core.check_calendar(CTX, calendar))
        self.assert_closed_empty()
        self.assertFalse(self.core.complete(CTX, ticket))
        self.assertEqual(tuple(self.core._history), history)
        self.consent()
        self.assertFalse(self.core.start(CTX, self.core.generation(CTX)))
        calendar.events = (event,)
        self.assertTrue(self.core.check_calendar(CTX, calendar))
        self.assert_closed_empty()

    def test_separate_occurrences_have_separate_consent_sets(self):
        event = Event('anna', 'aiwb://anna/calendar/event/' + '0' * 26,
                      'a' * 22 + '_20261201', '2026-12-01', '2026-12-01', 1, recurring=True)
        other = replace(event, ref='a' * 22 + '_20261202', original_start='2026-12-02')
        calendar = FakeCalendar((event, other))
        self.core = Core('anna', self.clock, self.store, SCOPE, calendar.resolve(CTX, event.ref, 1))
        self.ready()
        old_consent = self.core._consents[Person.HOST]
        second_store = MockStore()
        self.addCleanup(second_store.close)
        second = Core('anna', self.clock, second_store, SCOPE, calendar.resolve(CTX, other.ref, 1))
        second.enable(CTX)
        second.set_roster(CTX, ROSTER)
        self.assertFalse(second.consent(CTX, old_consent))
        self.assertFalse(second.start(CTX, second.generation(CTX)))

    def test_both_serial_orders_of_start_and_withdraw(self):
        for withdraw_first in (True, False):
            store = MockStore()
            self.addCleanup(store.close)
            core = Core('anna', self.clock, store, SCOPE)
            core.enable(CTX)
            core.set_roster(CTX, ROSTER)
            for person in ROSTER:
                core.consent(CTX, Consent(person, 1, core.binding(CTX), Evidence.INDIVIDUAL_FIXTURE))
            g = core.generation(CTX)
            if withdraw_first:
                core.withdraw(CTX, Person.GUEST)
                self.assertFalse(core.start(CTX, g))
            else:
                self.assertTrue(core.start(CTX, g))
                core.withdraw(CTX, Person.GUEST)
            self.assertFalse(core.enqueue(CTX, g, Frame.GREETING))
            self.assertEqual(core.read(CTX), ())

    def race(self, first, second):
        barrier = threading.Barrier(3)
        failures = []
        def run(fn):
            try:
                barrier.wait(timeout=5)
                fn()
            except BaseException as exc:
                failures.append(type(exc).__name__)
        threads = [threading.Thread(target=run, args=(fn,)) for fn in (first, second)]
        for thread in threads:
            thread.start()
        barrier.wait(timeout=5)
        for thread in threads:
            thread.join(timeout=5)
            self.assertFalse(thread.is_alive())
        self.assertEqual(failures, [])

    def test_start_withdraw_race(self):
        g = self.ready()
        self.race(lambda: self.core.start(CTX, g), lambda: self.core.withdraw(CTX, Person.GUEST))
        self.assert_closed_empty()
        self.assertFalse(self.capture.emit(CTX, g, Frame.GREETING))
        self.assertEqual(self.core.read(CTX), ())

    def test_enqueue_revoke_race(self):
        g = self.ready()
        self.core.start(CTX, g)
        self.race(lambda: self.capture.emit(CTX, g, Frame.GREETING), lambda: self.core.withdraw(CTX, Person.GUEST))
        self.assert_closed_empty()
        self.assertIsNone(self.core.dispatch(CTX))
        self.assertEqual(self.core._stt.calls, 0)

    def test_completion_revoke_race(self):
        g = self.ready()
        self.core.start(CTX, g)
        self.capture.emit(CTX, g, Frame.GREETING)
        ticket = self.core.dispatch(CTX)
        self.race(lambda: self.core.complete(CTX, ticket), lambda: self.core.withdraw(CTX, Person.GUEST))
        boundary_count = self.core.published
        self.assertFalse(self.core.complete(CTX, ticket))
        self.assertEqual(self.core.published, boundary_count)
        self.assertEqual(self.core.read(CTX), ())
        self.assert_closed_empty()


class CalendarTests(unittest.TestCase):
    def setUp(self):
        self.address = 'aiwb://anna/calendar/event/' + '0' * 26
        self.hash = 'a' * 22
        self.first = Event('anna', self.address, self.hash + '_20261201T090000Z', '2026-12-01T09:00:00Z', '2026-12-01T09:00:00Z', 1, recurring=True)
        self.second = replace(self.first, ref=self.hash + '_20261202T090000Z', original_start='2026-12-02T09:00:00Z')
        self.calendar = FakeCalendar((self.first, self.second))

    def test_shared_url_separate_occurrences_moved_exception_and_stale_ref(self):
        a = self.calendar.resolve(CTX, self.first.ref, 1)
        b = self.calendar.resolve(CTX, self.second.ref, 1)
        self.assertNotEqual(a.meeting, b.meeting)
        self.assertEqual(a.series_address, b.series_address)
        moved = replace(self.first, displayed_start='2026-12-03T11:00:00Z', revision=2)
        self.calendar.events = (moved, self.second)
        self.assertFalse(self.calendar.current(CTX, a))
        changed = self.calendar.resolve(CTX, moved.ref, 2)
        self.assertEqual(changed.meeting, a.meeting)
        self.assertEqual(changed.occurrence, self.first.original_start)
        self.assertIsNone(self.calendar.resolve(CTX, self.hash + '_20261203T110000Z', 2))

    def test_ordinary_series_only_all_day_cancel_access_ambiguity_and_missing(self):
        ordinary = replace(self.first, ref=self.hash, original_start='', recurring=False)
        all_day = replace(self.first, ref=self.hash + '_20261201', original_start='2026-12-01')
        for event in (ordinary, all_day):
            self.calendar.events = (event,)
            self.assertIsNotNone(self.calendar.resolve(CTX, event.ref, 1))
        for event in (replace(self.first, cancelled=True), replace(self.first, visible=False), replace(self.first, ref=self.hash), replace(self.first, original_start='2026-12-09T09:00:00Z')):
            self.calendar.events = (event,)
            self.assertIsNone(self.calendar.resolve(CTX, event.ref, 1))
        self.calendar.events = (self.first, self.first)
        self.assertIsNone(self.calendar.resolve(CTX, self.first.ref, 1))
        self.calendar.events = (self.first,)
        for ctx in (Context('boris'), Context('anna', True)):
            self.assertIsNone(self.calendar.resolve(ctx, self.first.ref, 1))
        for ref in ('bad', self.hash + '_20261399', self.hash + '_20261209T090000Z'):
            self.assertIsNone(self.calendar.resolve(CTX, ref, 1))


class PackagingTests(unittest.TestCase):
    def test_import_allowlist_excludes_capture_provider_and_network(self):
        root = Path(__file__).resolve().parents[1] / 'synthetic'
        allowed = {'dataclasses', 'enum', 'functools', 'uuid', 'threading', 'sqlite3',
                   'tempfile', 'pathlib', 'datetime', 're', 'fixtures', 'core', 'calendar'}
        for source in root.glob('*.py'):
            tree = ast.parse(source.read_text(encoding='utf-8-sig'))
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        self.assertIn(alias.name, allowed)
                elif isinstance(node, ast.ImportFrom):
                    self.assertIn(node.module, allowed)
                elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
                    self.assertNotIn(node.func.id, {'eval', 'exec', '__import__'})

    def test_manifest_has_no_live_entry_points(self):
        root = Path(__file__).resolve().parents[1]
        manifest = json.loads((root / 'module.json').read_text(encoding='utf-8-sig'))
        self.assertFalse(manifest['defaults']['enabled'])
        self.assertEqual(manifest['permissions'], [])
        self.assertFalse(any(manifest['provides'].values()))
        self.assertNotIn('server', manifest)
        self.assertNotIn('live_admission', manifest)


if __name__ == '__main__':
    unittest.main()
