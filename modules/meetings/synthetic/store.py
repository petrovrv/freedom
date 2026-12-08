# SPDX-License-Identifier: AGPL-3.0-or-later
"""Disposable SQLite mock. Not home storage, encryption or physical erase proof."""
import sqlite3
import tempfile
from threading import RLock
from pathlib import Path
from uuid import uuid4

from .fixtures import FakeSTT


class MockStore:
    def __init__(self):
        self._temp = tempfile.TemporaryDirectory(prefix='meetings-synthetic-')
        self.root = Path(self._temp.name)
        self._db = sqlite3.connect(self.root / 'mock.db', check_same_thread=False)
        self._db.executescript('''
            PRAGMA journal_mode=WAL;
            PRAGMA secure_delete=ON;
            CREATE TABLE artifacts(id TEXT PRIMARY KEY, meeting TEXT, kind TEXT, body TEXT, deadline INTEGER);
            CREATE TABLE projections(id TEXT PRIMARY KEY, body TEXT);
            CREATE TABLE deleted(id TEXT PRIMARY KEY);
            CREATE TABLE revoked(meeting TEXT PRIMARY KEY);
        ''')
        self.cache = {}
        self.backups = {}
        self.stt = FakeSTT()
        self.lease = None
        self._owner = None
        self._restricted = set()
        # Minimal harness eligibility, separate from admission and artifact backups.
        self._participants = {}
        self.lock = RLock()
        self.fail_purge = False
        self.cleanup_failed = False

    def claim(self, owner):
        if self._owner is not None:
            self._owner._close()
        self._owner = owner
        self.lease = uuid4().hex
        return self.lease

    def remember_participants(self, environment, meeting, people):
        self._participants.setdefault((environment, meeting), set()).update(people)

    def participated(self, environment, meeting, person):
        return person in self._participants.get((environment, meeting), ())

    def revoked(self, meeting):
        return meeting in self._restricted or bool(self._db.execute('SELECT 1 FROM revoked WHERE meeting=?', (meeting,)).fetchone())

    def put(self, meeting, kind, body, deadline, now):
        if self.revoked(meeting) or deadline <= now or self.cleanup_failed:
            return False
        aid = uuid4().hex
        with self._db:
            self._db.execute('INSERT INTO artifacts VALUES(?,?,?,?,?)', (aid, meeting, kind, body, deadline))
            self._db.execute('INSERT INTO projections VALUES(?,?)', (aid, body))
        self.cache[aid] = body
        return True

    def restrict(self, meeting):
        self._restricted.add(meeting)
        # Tombstone commits before purge; read/restore paths consult it even on failure.
        with self._db:
            self._db.execute('INSERT OR IGNORE INTO revoked VALUES(?)', (meeting,))
        self.cache.clear()

    def expire(self, now):
        with self._db:
            self._db.execute('INSERT OR IGNORE INTO deleted SELECT id FROM artifacts WHERE deadline<=?', (now,))
        self.cache.clear()

    def purge(self):
        if self.fail_purge:
            self.cleanup_failed = True
            return False
        with self._db:
            self._db.executemany('INSERT OR IGNORE INTO revoked VALUES(?)', ((m,) for m in self._restricted))
            self._db.execute('INSERT OR IGNORE INTO deleted SELECT id FROM artifacts WHERE meeting IN (SELECT meeting FROM revoked)')
            self._db.execute('DELETE FROM projections WHERE id IN (SELECT id FROM deleted)')
            self._db.execute('DELETE FROM artifacts WHERE id IN (SELECT id FROM deleted)')
        self.cache.clear()
        self._db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        self._db.execute('VACUUM')
        self._db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        self.cleanup_failed = False
        return True

    def read(self, meeting, now):
        if self.cleanup_failed or self.revoked(meeting):
            return ()
        return tuple(self._db.execute('SELECT kind,body,deadline FROM artifacts WHERE meeting=? AND deadline>? AND id NOT IN (SELECT id FROM deleted)', (meeting, now)))

    def backup(self):
        # Model backup retention by explicit handles, never copy the deletion journal back.
        key = uuid4().hex
        self.backups[key] = tuple(self._db.execute('SELECT * FROM artifacts'))
        return key

    def restore(self, key, now):
        if self.cleanup_failed:
            return False
        with self._db:
            for row in self.backups.get(key, ()):
                aid, meeting, kind, body, deadline = row
                dead = self._db.execute('SELECT 1 FROM deleted WHERE id=?', (aid,)).fetchone()
                if deadline > now and not dead and not self.revoked(meeting):
                    self._db.execute('INSERT OR IGNORE INTO artifacts VALUES(?,?,?,?,?)', row)
                    self._db.execute('INSERT OR IGNORE INTO projections VALUES(?,?)', (aid, body))
        return True

    def close(self):
        if self._owner is not None:
            self._owner._close()
        self.cache.clear()
        self.backups.clear()
        self._participants.clear()
        self.stt.dispose()
        self._db.close()
        self._temp.cleanup()
