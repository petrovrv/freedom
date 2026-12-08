# SPDX-License-Identifier: AGPL-3.0-or-later
"""Read-only calendar fixture resolver, not a calendar integration.
Series address and original occurrence are separate; refs alone prove nothing.
"""
from dataclasses import dataclass
from datetime import date, datetime
import re
from uuid import uuid4


@dataclass(frozen=True, repr=False)
class Event:
    environment: str
    series_address: str
    ref: str
    original_start: str  # empty only for a non-recurring event
    displayed_start: str
    revision: int
    recurring: bool = False
    cancelled: bool = False
    visible: bool = True
    url: str = 'https://example.org/shared-call'


@dataclass(frozen=True, repr=False)
class Link:
    meeting: str
    environment: str
    series_address: str
    occurrence: str
    ref: str
    revision: int


def selector(ref):
    m = re.fullmatch(r'([A-Za-z0-9_-]{22})(?:_(\d{8}(?:T\d{6}Z)?))?', ref)
    if not m:
        return None
    value = m.group(2) or ''
    try:
        if len(value) == 8:
            return date(int(value[:4]), int(value[4:6]), int(value[6:])).isoformat()
        if value:
            return datetime.strptime(value, '%Y%m%dT%H%M%SZ').strftime('%Y-%m-%dT%H:%M:%SZ')
    except ValueError:
        return None
    return ''


class FakeCalendar:
    def __init__(self, events):
        self.events = tuple(events)
        self._identities = {}

    def resolve(self, context, ref, revision):
        # Do not expose a caller's ref, event text or link in errors.
        from .core import Context
        if type(context) is not Context or context.shared is not False or type(ref) is not str:
            return None
        occurrence = selector(ref)
        if occurrence is None:
            return None
        matches = [e for e in self.events if e.environment == context.environment and e.ref == ref]
        if len(matches) != 1:
            return None
        e = matches[0]
        if not e.visible or e.cancelled or e.revision != revision:
            return None
        if not re.fullmatch(r'aiwb://' + re.escape(context.environment) + r'/calendar/event/[0-9A-HJKMNP-TV-Z]{26}', e.series_address):
            return None
        if (e.recurring and (not occurrence or occurrence != e.original_start)) or (not e.recurring and occurrence):
            return None
        key = (context.environment, e.series_address, occurrence)
        meeting = self._identities.setdefault(key, uuid4().hex)
        return Link(meeting, context.environment, e.series_address, occurrence, ref, revision)

    def current(self, context, link):
        if type(link) is not Link:
            return False
        current = self.resolve(context, link.ref, link.revision)
        return current == link
