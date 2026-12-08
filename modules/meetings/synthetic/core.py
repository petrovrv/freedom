# SPDX-License-Identifier: AGPL-3.0-or-later
"""Linearized synthetic admission. All public operations share the store's lock.
The harness is trusted; Context is not authentication for a future integration.
"""
from dataclasses import dataclass
from enum import Enum
from functools import wraps
from uuid import uuid4

from .fixtures import FakeSTT, Frame, Person, Ticket


@dataclass(frozen=True, repr=False)
class Context:
    environment: str
    shared: bool = False


@dataclass(frozen=True, repr=False)
class Scope:
    notice: int
    purpose: str
    mode: str
    transcript_deadline: int
    minutes_deadline: int

    def valid(self):
        return (type(self.notice) is int and self.notice > 0
                and self.purpose == 'synthetic-evaluation' and self.mode == 'fake-only'
                and type(self.transcript_deadline) is int and self.transcript_deadline > 0
                and type(self.minutes_deadline) is int and self.minutes_deadline > 0)


@dataclass(frozen=True, repr=False)
class Binding:
    meeting: str
    replacement_epoch: str
    roster_revision: int
    roster: tuple
    scope: Scope


class Evidence(Enum):
    INDIVIDUAL_FIXTURE = 'individual-fixture-response'


@dataclass(frozen=True, repr=False)
class Consent:
    person: Person
    version: int
    binding: Binding
    evidence: Evidence


def guarded(method):
    @wraps(method)
    def call(self, *args, **kwargs):
        with self._store.lock:
            try:
                return method(self, *args, **kwargs)
            except Exception:
                # No exception text, arguments, callbacks or content in outward results.
                self._close()
                self._store.cleanup_failed = True
                return False
    return call


class Core:
    MAX_PENDING = FakeSTT.MAX_PENDING
    CLEANUP_ATTEMPTS = 3

    def __init__(self, environment, clock, store, scope, calendar_link=None):
        if environment not in ('anna', 'boris') or type(scope) is not Scope or not scope.valid():
            raise ValueError('invalid_fixture')
        self._environment, self._clock, self._store = environment, clock, store
        from .calendar import Link
        if calendar_link is not None and (type(calendar_link) is not Link or calendar_link.environment != environment):
            raise ValueError('invalid_fixture')
        self._calendar_link = calendar_link
        self._calendar_current = True
        self._meeting = calendar_link.meeting if calendar_link else uuid4().hex
        self._scope = scope
        self._roster = None
        self._revision = 0
        self._consents = {}
        self._versions = {}
        self._history = []
        self._enabled = False
        self._running = False
        self._generation = uuid4().hex
        self._queue = []
        self._stt = store.stt
        self._serial = 0
        self._deleted = False
        self.accepted = 0
        self.published = 0
        with store.lock:
            # Replacement process closes and clears the previous fake worker too.
            self._lease = store.claim(self)

    @property
    def live_admission(self):
        return False

    def _authorized(self, ctx):
        return (type(ctx) is Context and ctx.environment == self._environment and ctx.shared is False
                and self._lease == self._store.lease)

    def _close(self):
        self._running = False
        self._generation = uuid4().hex
        self._queue.clear()
        self._stt.cancel()
        self._consents.clear()

    def _binding(self):
        # The lease is also a fresh consent epoch; stable occurrence identity stays intact.
        return Binding(self._meeting, self._lease, self._revision, self._roster or (), self._scope)

    def _ready(self):
        binding = self._binding()
        return (self._enabled and self._calendar_current and not self._deleted and not self._store.cleanup_failed
                and not self._store.revoked(self._meeting)
                and self._roster is not None and Person.HOST in self._roster
                and self._clock.now < min(self._scope.transcript_deadline, self._scope.minutes_deadline)
                and all(p in self._consents and self._consents[p].binding == binding for p in self._roster))

    @guarded
    def binding(self, ctx):
        return self._binding() if self._authorized(ctx) else None

    @guarded
    def generation(self, ctx):
        return self._generation if self._authorized(ctx) else None

    @guarded
    def enable(self, ctx):
        if not self._authorized(ctx) or self._deleted:
            return False
        self._close()
        self._enabled = True
        return True

    @guarded
    def set_roster(self, ctx, people):
        if not self._authorized(ctx):
            return False
        # Unknown/lost roster is an explicit closing event, including an empty roster.
        self._close()
        self._revision += 1
        self._roster = None
        if people is None:
            return True
        if type(people) is not tuple or not people or any(type(p) is not Person for p in people) or len(set(people)) != len(people):
            return False
        self._roster = tuple(sorted(people, key=lambda p: p.value))
        self._store.remember_participants(self._environment, self._meeting, self._roster)
        return True

    @guarded
    def set_scope(self, ctx, scope):
        if not self._authorized(ctx):
            return False
        self._close()
        if type(scope) is not Scope or not scope.valid():
            self._enabled = False
            return False
        self._scope = scope
        return True

    @guarded
    def consent(self, ctx, record):
        if not self._authorized(ctx) or self._deleted or type(record) is not Consent:
            return False
        if (type(record.person) is not Person or record.person not in (self._roster or ())
                or record.binding != self._binding() or record.evidence is not Evidence.INDIVIDUAL_FIXTURE
                or type(record.version) is not int or record.version <= self._versions.get(record.person, 0)):
            return False
        # Consent changes also invalidate commands issued by another harness view.
        self._running = False
        self._generation = uuid4().hex
        self._queue.clear()
        self._stt.cancel()
        self._versions[record.person] = record.version
        self._consents[record.person] = record
        self._history.append(record)
        return True

    @guarded
    def check_calendar(self, ctx, calendar):
        from .calendar import FakeCalendar
        if not self._authorized(ctx):
            return False
        if type(calendar) is not FakeCalendar or self._calendar_link is None or not calendar.current(ctx, self._calendar_link):
            self._calendar_current = False
            self._close()
            return False
        self._calendar_current = True
        return True

    @guarded
    def start(self, ctx, generation):
        if not self._authorized(ctx) or generation != self._generation or not self._ready():
            return False
        self._running = True
        return True

    @guarded
    def enqueue(self, ctx, generation, frame):
        if not self._authorized(ctx) or generation != self._generation or not self._running:
            return False
        if not self._ready() or type(frame) is not Frame:
            self._close()
            return False
        if len(self._queue) + self._stt.outstanding >= self.MAX_PENDING:
            self._close()
            return False
        self._queue.append((generation, frame))
        self.accepted += 1
        return True

    @guarded
    def dispatch(self, ctx):
        if not self._authorized(ctx) or not self._running:
            return None
        if not self._ready():
            self._close()
            return None
        if not self._queue:
            return None
        generation, frame = self._queue.pop(0)
        if generation != self._generation:
            return None
        self._serial += 1
        ticket = Ticket(generation, self._serial)
        if not self._stt.submit(ticket, frame):
            self._close()
            return None
        return ticket

    @guarded
    def complete(self, ctx, ticket):
        if not self._authorized(ctx) or type(ticket) is not Ticket:
            return False
        if self._running and not self._ready():
            self._close()
        if not self._running or ticket.generation != self._generation:
            # A late terminal event acknowledges cancellation, never publishes.
            self._stt.ack_cancel(ticket)
            return False
        text = self._stt.take(ticket)
        if text is None:
            return False
        # Completion is inside the same lock as revoke. No externally supplied result.
        ok = self._store.put(self._meeting, 'transcript', text, self._scope.transcript_deadline, self._clock.now)
        ok = ok and self._store.put(self._meeting, 'minutes', 'Synthetic draft; verify manually.', self._scope.minutes_deadline, self._clock.now)
        if ok:
            self.published += 1
        return ok

    @guarded
    def ack_cancel(self, ctx, ticket):
        if not self._authorized(ctx) or type(ticket) is not Ticket:
            return False
        return self._stt.ack_cancel(ticket)

    @guarded
    def fail(self, ctx, ticket):
        # Fixed failure event: never accept provider text, exceptions or payloads.
        if not self._authorized(ctx) or type(ticket) is not Ticket:
            return False
        if self._running and not self._ready():
            self._close()
        if not self._running or ticket.generation != self._generation:
            self._stt.ack_cancel(ticket)
            return False
        if not self._stt.fail(ticket):
            return False
        self._close()
        return True

    @guarded
    def pause(self, ctx):
        if not self._authorized(ctx):
            return False
        self._close()
        return True

    @guarded
    def disable(self, ctx):
        if not self._authorized(ctx):
            return False
        self._close()
        self._enabled = False
        return True

    @guarded
    def restart(self, ctx):
        if not self._authorized(ctx):
            return False
        self._close()
        self._enabled = False
        self._roster = None
        self._revision += 1
        return True

    @guarded
    def withdraw(self, ctx, person):
        if (not self._authorized(ctx) or type(person) is not Person
                or not self._store.participated(self._environment, self._meeting, person)):
            return False
        return self.delete(ctx)

    @guarded
    def delete(self, ctx):
        if not self._authorized(ctx):
            return False
        self._close()
        self._enabled = False
        self._deleted = True
        self._history.clear()
        # Unreliable attribution: entire meeting and all derivatives are restricted.
        self._store.restrict(self._meeting)
        return self.cleanup(ctx)

    @guarded
    def cleanup(self, ctx):
        if not self._authorized(ctx):
            return False
        if self._deleted:
            self._store.restrict(self._meeting)
        if self._running and not self._ready():
            self._close()
        self._store.expire(self._clock.now)
        for _ in range(self.CLEANUP_ATTEMPTS):
            if self._store.purge():
                return True
        self._close()
        return False

    @guarded
    def read(self, ctx):
        if not self._authorized(ctx) or self._deleted:
            return ()
        return self._store.read(self._meeting, self._clock.now)

    @guarded
    def status(self):
        # The ONLY outward-facing representation; no identifiers or content.
        if self._store.cleanup_failed:
            return 'synthetic-cleanup-blocked'
        return 'synthetic-running' if self._running and self._lease == self._store.lease else 'synthetic-closed'
