"""F16c.4 port of co-agent/link-decay.php; UTC clocks, no reinforcement on reads.

Distributed identically with files and web because keepers install independently.
"""
import datetime as dt
import math

def stamp(now):
    return dt.datetime.fromtimestamp(now, dt.timezone.utc).isoformat()

def epoch(value):
    return dt.datetime.fromisoformat(value.replace('Z', '+00:00')).replace(tzinfo=dt.timezone.utc).timestamp()

def values(row, now):
    r = dict(row)
    p = max(0., min(1., r.get('p0') if r.get('p0') is not None else r.get('w', .55)))
    s = max(7., min(365., r.get('stability') or (14 if p >= .8 else 7)))
    retention = (1 + 19/81 * max(0, now-epoch(r.get('last_event_at') or r['at']))/86400/s)**-.5
    w = 1. if r['state']=='confirmed' else 0. if r['state']=='rejected' else p*retention
    return p, s, retention, w

def migrate(db):
    columns = {r[1] for r in db.execute('PRAGMA table_info(links)')}
    for name, kind in {'decay_deleted':'INTEGER NOT NULL DEFAULT 0','decay_deleted_at':'TEXT','p0':'REAL','stability':'REAL','last_event_at':'TEXT','hidden_since':'TEXT',
                       'legacy_usage_unknown':'INTEGER NOT NULL DEFAULT 0','budget_hidden':'INTEGER NOT NULL DEFAULT 0','human_followed':'INTEGER NOT NULL DEFAULT 0'}.items():
        if name not in columns:
            db.execute(f'ALTER TABLE links ADD COLUMN {name} {kind}')
    db.execute('UPDATE links SET p0=MAX(.55,MIN(1,w)),stability=CASE WHEN w>=.8 THEN 14 ELSE 7 END,last_event_at=at,legacy_usage_unknown=1 WHERE p0 IS NULL')
    db.execute('CREATE TABLE IF NOT EXISTS link_decay_events(link_id TEXT,kind TEXT,day TEXT,evidence TEXT,PRIMARY KEY(link_id,kind,day))')
    db.execute('CREATE TABLE IF NOT EXISTS link_decay_evidence(link_id TEXT,evidence TEXT,PRIMARY KEY(link_id,evidence))')

def event(db, link_id, kind, now, evidence=None):
    if kind not in ('human_follow','co_mention'): return False
    row = db.execute("SELECT * FROM links WHERE id=? AND state='proposed' AND deleted=0", (link_id,)).fetchone()
    if not row: return False
    day = stamp(now)[:10]
    if kind=='co_mention':
        if not evidence or db.execute('SELECT 1 FROM link_decay_evidence WHERE link_id=? AND evidence=?',(link_id,evidence)).fetchone(): return False
        db.execute('INSERT INTO link_decay_evidence VALUES (?,?)',(link_id,evidence))
    if db.execute('SELECT 1 FROM link_decay_events WHERE link_id=? AND kind=? AND day=?',(link_id,kind,day)).fetchone(): return False
    p,s,r,w=values(row,now)
    s=min(365.,s*(1+(1.5 if kind=='human_follow' else .8)*math.exp(2*(1-r))))
    db.execute('INSERT INTO link_decay_events VALUES (?,?,?,?)',(link_id,kind,day,evidence))
    db.execute('UPDATE links SET p0=?,stability=?,last_event_at=?,w=?,hidden_since=NULL,budget_hidden=0,human_followed=MAX(human_followed,?) WHERE id=?',
               (p,s,stamp(now),p,int(kind=='human_follow'),link_id))
    return True

def sweep(db, now, next_seq):
    rows=[dict(r) for r in db.execute("SELECT * FROM links WHERE state='proposed' AND deleted=0")]
    rows.sort(key=lambda r:(-values(r,now)[3],r['id']))
    counts={}
    for r in rows:
        w=values(r,now)[3]
        a,b=r['from_addr'],r['to_addr']
        budget=int(w>=.3 and (counts.get(a,0)>=15 or counts.get(b,0)>=15))
        hidden=(r['hidden_since'] or stamp(now)) if w<.3 or budget else None
        dead=bool(hidden and not r['human_followed'] and not r['legacy_usage_unknown'] and now-epoch(hidden)>=365*86400)
        if not hidden:
            counts[a]=counts.get(a,0)+1; counts[b]=counts.get(b,0)+1
        db.execute('UPDATE links SET w=?,hidden_since=?,budget_hidden=?,deleted=?,decay_deleted=?,decay_deleted_at=?,rev=rev+?,change_seq=? WHERE id=?',
                   (w,hidden,budget,int(dead),int(dead),stamp(now) if dead else None,int(dead),next_seq() if dead else r['change_seq'],r['id']))
