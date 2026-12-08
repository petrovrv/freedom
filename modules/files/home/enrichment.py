# SPDX-License-Identifier: AGPL-3.0-or-later
"""Home-only enrichment. No producer/model is configured by a module installation.

Internal offer/run API is for an explicitly authorized local integration, NOT a relay
permission. Queue persists metadata only; supplied text lives in bounded memory and
must be explicitly supplied again after restart. No file/browser/network reads.
Same file in files and web; separate environment-bound stores.
"""
import contextlib
import os
import hashlib
import json
import multiprocessing
import secrets
import time
from cardstore import Refused, canonical, current_keys, now_utc, secret_reason, token

SCHEMA = '''
CREATE INDEX IF NOT EXISTS enrichment_event_priority ON events(object_id,version_key,type);
CREATE TABLE IF NOT EXISTS enrichment_jobs(
 id TEXT PRIMARY KEY, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
 version_key TEXT, effective_version_key TEXT, version_json TEXT,
 coverage TEXT NOT NULL, fragment_json TEXT, procedure TEXT NOT NULL, source TEXT NOT NULL,
 source_event TEXT NOT NULL, input_sha TEXT NOT NULL, input_bytes INTEGER NOT NULL,
 priority INTEGER NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
 claim TEXT, deadline REAL, error TEXT, created REAL NOT NULL);
CREATE INDEX IF NOT EXISTS enrichment_pending ON enrichment_jobs(state,priority,created,id);
CREATE INDEX IF NOT EXISTS enrichment_deadline ON enrichment_jobs(state,deadline);
CREATE INDEX IF NOT EXISTS enrichment_object ON enrichment_jobs(object_id,created);
CREATE TABLE IF NOT EXISTS generated_descriptions(
 job_id TEXT PRIMARY KEY REFERENCES enrichment_jobs(id) ON DELETE CASCADE,
 text TEXT NOT NULL, model TEXT, executor TEXT NOT NULL, at TEXT NOT NULL);
'''
MAX_JOBS, MAX_OBJECT_JOBS, MAX_ATTEMPTS = 1000, 100, 3
MAX_INPUT, MAX_CACHE, MAX_OUTPUT, MAX_OUTPUT_TOTAL = 16384, 524288, 16384, 1048576
MAX_SECONDS = 5.0


def _generate(send, fn, text):
    # Trusted local callable, not code selected by input. Output is bounded JSON, not pickle.
    try:
        with open(os.devnull, 'w') as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            out = fn(text)
        if not isinstance(out, str) or not out or len(out) > 4000 or len(out.encode('utf-8')) > MAX_OUTPUT:
            send.send_bytes(b'{"error":"bad_output"}')
        else:
            send.send_bytes(json.dumps({'text': out}).encode('utf-8'))
    except BaseException:
        send.send_bytes(b'{"error":"executor_error"}')
    finally:
        send.close()


class LocalExecutor:
    """Explicit in-process configuration only. No default/model adapter or CLI loader.
    Child lifetime is bounded; this is a computation boundary, NOT an OS security sandbox.
    Callable must not spawn descendants or perform external side effects.
    """
    def __init__(self, procedure, name, fn, model=None):
        self.procedure, self.name, self.fn = token(procedure), token(name), fn
        self.model = token(model) if model is not None else None

    def generate(self, text, seconds):
        ctx = multiprocessing.get_context('spawn')
        recv, send = ctx.Pipe(duplex=False)
        p = ctx.Process(target=_generate, args=(send, self.fn, text), daemon=True)
        start = time.monotonic()
        try:
            p.start(); send.close()
            left = seconds - (time.monotonic() - start)
            if left <= 0 or not recv.poll(left):
                return {'error': 'timeout'}
            value = json.loads(recv.recv_bytes(MAX_OUTPUT * 7))
            return value if time.monotonic() - start < seconds else {'error': 'timeout'}
        except Exception:
            return {'error': 'executor_error'}
        finally:
            send.close(); recv.close()
            if p.pid:
                if p.is_alive(): p.terminate()
                p.join(.25)
                if p.is_alive(): p.kill(); p.join(.25)
            if not p.is_alive(): p.close()


class Enrichment:
    def __init__(self, store, policy):
        self.s, self.db, self.policy = store, store.db, policy
        self.inputs = {}  # never serialized; restart requires explicit resupply
        self.db.executescript(SCHEMA)
        self.db.execute("INSERT OR IGNORE INTO meta(k,v) VALUES('enrichment_paused','1')")

    def paused(self):
        return self.db.execute("SELECT v FROM meta WHERE k='enrichment_paused'").fetchone()[0] == '1'

    def pause(self, args):
        if set(args) != {'paused'} or type(args['paused']) is not bool: raise Refused('bad_request')
        with self.s.tx():
            self.db.execute("UPDATE meta SET v=? WHERE k='enrichment_paused'", ('1' if args['paused'] else '0',))
            if args['paused']:
                # Use one lease boundary under the writer lock. Expiry spends the
                # attempt and still requires explicit retry; only live claims refund.
                now = time.time()
                self.db.execute("UPDATE enrichment_jobs SET state='error',claim=NULL,deadline=NULL,error='lease_expired' WHERE state='running' AND deadline<=?", (now,))
                self.db.execute("UPDATE enrichment_jobs SET state='pending',attempts=MAX(attempts-1,0),claim=NULL,deadline=NULL,error=NULL WHERE state='running' AND deadline>?", (now,))
                self.prune_inputs()
        return {'paused': args['paused']}

    def guard(self, oid):
        if not self.db.execute('SELECT 1 FROM objects WHERE id=?', (oid,)).fetchone(): raise Refused('not_found')
        self.policy.guard({'object': {'addr': self.s.addr(oid)}})

    @staticmethod
    def terminal(row):
        # A running last attempt still needs its input until completion/revocation.
        return row['state'] in ('done','discarded') or (row['state'] != 'running' and row['attempts'] >= MAX_ATTEMPTS)

    def prune_inputs(self):
        for key in list(self.inputs):
            row=self.db.execute('SELECT object_id,state,attempts,input_sha FROM enrichment_jobs WHERE id=?',(key,)).fetchone()
            try:
                if not row or self.terminal(row): raise Refused('not_found')
                if hashlib.sha256(self.inputs[key].encode('utf-8')).hexdigest() != row['input_sha']: raise Refused('input_conflict')
                self.guard(row['object_id'])
            except Refused: self.inputs.pop(key,None)

    def offer(self, **args):
        self.prune_inputs()
        try: return self._offer(**args)
        except Refused as exc:
            with self.s.tx():
                self.db.execute("INSERT INTO meta(k,v) VALUES('enrichment_refusals','1') ON CONFLICT(k) DO UPDATE SET v=CAST(v AS INTEGER)+1")
                if exc.code in ('input_capacity','input_too_large','history_full'):
                    self.db.execute("INSERT INTO meta(k,v) VALUES('enrichment_overflow','1') ON CONFLICT(k) DO UPDATE SET v=CAST(v AS INTEGER)+1")
            raise

    def _offer(self, *, addr, event_id, procedure, coverage, fragment, text, source='extracted'):
        """Internal authorized input boundary. Event is version evidence, NOT permission.
        No endpoint calls this. Future producer must check its own permission before supplying text.
        """
        oid = self.s.parse_addr(addr); procedure = token(procedure)
        if source not in ('extracted', 'metadata') or coverage not in ('whole','fragment','unknown'): raise Refused('bad_request')
        fragment = self.s._fragment(fragment) if coverage == 'fragment' else fragment
        if coverage != 'fragment' and fragment is not None: raise Refused('bad_request')
        if not isinstance(text, str) or not text: return {'state': 'unavailable', 'error': 'input_unavailable'}
        if len(text)>MAX_INPUT: raise Refused('input_too_large')
        size = len(text.encode('utf-8'))
        if size > MAX_INPUT: raise Refused('input_too_large')
        if secret_reason(canonical([text, procedure])): raise Refused('refused_secret')
        digest = hashlib.sha256(text.encode('utf-8')).hexdigest()
        with self.s.tx():
            self.guard(oid)
            ev = self.db.execute('SELECT * FROM events WHERE event_id=? AND object_id=?', (event_id,oid)).fetchone()
            if not ev: raise Refused('not_found')
            version = ev['version_key']
            v = self.db.execute('SELECT * FROM versions WHERE object_id=? AND version_key=?', (oid,version)).fetchone()
            if version and not v: raise Refused('not_found')
            if v and v['truncated'] and coverage != 'fragment': raise Refused('partial_source')
            if coverage == 'whole' and (ev['fragment_json'] or (v and v['truncated']) or ev['type']=='discover'):
                raise Refused('partial_source')
            if ev['fragment_json'] and (coverage != 'fragment' or canonical(fragment) != ev['fragment_json']):
                raise Refused('partial_source')
            types = [r[0] for r in self.db.execute("SELECT type FROM events WHERE object_id=? AND version_key IS ? AND type IN ('read','use','write','discover')", (oid,version))]
            priority = 0 if 'use' in types else 1 if 'read' in types else 2 if len(types)>1 else 3
            if set(types) <= {'discover'}: return {'state':'skipped','error':'incidental_discover'}
            key = hashlib.sha256(canonical([oid,version,coverage,fragment,procedure]).encode()).hexdigest()
            row = self.db.execute('SELECT * FROM enrichment_jobs WHERE id=?',(key,)).fetchone()
            if row and (row['input_sha'] != digest or row['source'] != source):
                if row['state'] not in ('pending','error') or self.terminal(row): raise Refused('input_conflict')
            if row and self.terminal(row): return {'id':key,'state':row['state'],'dup':True}
            cache_bytes = sum(len(v.encode('utf-8')) for k,v in self.inputs.items() if k != key)
            if cache_bytes + size > MAX_CACHE: raise Refused('input_capacity')
            if not row:
                if self.db.execute('SELECT COUNT(*) FROM enrichment_jobs').fetchone()[0]>=MAX_JOBS or self.db.execute('SELECT COUNT(*) FROM enrichment_jobs WHERE object_id=?',(oid,)).fetchone()[0]>=MAX_OBJECT_JOBS:
                    raise Refused('history_full')
                self.db.execute('INSERT INTO enrichment_jobs(id,object_id,version_key,effective_version_key,version_json,coverage,fragment_json,procedure,source,source_event,input_sha,input_bytes,priority,state,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                    (key,oid,version,version,canonical(dict(v)) if v else None,coverage,canonical(fragment) if fragment else None,procedure,source,event_id,digest,size,priority,'pending',time.time()))
            else:
                self.db.execute('UPDATE enrichment_jobs SET priority=MIN(priority,?),input_sha=?,input_bytes=?,source=?,source_event=? WHERE id=?',(priority,digest,size,source,event_id if row['state'] in ('pending','error') else row['source_event'],key))
        self.inputs[key] = text
        return {'id':key,'state':row['state'] if row else 'pending','dup':bool(row)}

    def retry(self, args):
        if set(args) != {'id'} or not isinstance(args['id'],str): raise Refused('bad_request')
        with self.s.tx():
            r=self.db.execute('SELECT * FROM enrichment_jobs WHERE id=?',(args['id'],)).fetchone()
            if not r: raise Refused('not_found')
            self.guard(r['object_id'])
            if r['state']=='pending': return {'state':'pending'}
            expired=r['state']=='running' and r['deadline']<=time.time()
            if (r['state'] not in ('error','blocked') and not expired) or r['attempts']>=MAX_ATTEMPTS: raise Refused('retry_refused')
            self.db.execute("UPDATE enrichment_jobs SET state='pending',claim=NULL,error=NULL WHERE id=?",(r['id'],))
        return {'state':'pending'}

    def priority(self, oid, version):
        use, read, count = self.db.execute("SELECT MAX(type='use'),MAX(type='read'),COUNT(*) FROM events WHERE object_id=? AND version_key IS ? AND type IN ('read','use','write','discover')",(oid,version)).fetchone()
        return 0 if use else 1 if read else 2 if count>1 else 3

    def claim(self, procedure, seconds):
        if not 0 < seconds <= MAX_SECONDS: raise Refused('bad_request')
        with self.s.tx():
            if self.paused(): return None
            expired=self.db.execute("SELECT id FROM enrichment_jobs WHERE state='running' AND deadline<=? LIMIT 10",(time.time(),)).fetchall()
            for r in expired:
                self.db.execute("UPDATE enrichment_jobs SET state='error',error='lease_expired',claim=NULL WHERE id=?",(r['id'],))
            self.prune_inputs()
            rows=self.db.execute("SELECT * FROM enrichment_jobs WHERE state='pending' AND procedure=? ORDER BY priority,created,id LIMIT 1000",(procedure,)).fetchall()
            # Reconsider later use/read evidence, without enqueueing on observe.
            ranks={}
            for r in rows:
                pair=(r['object_id'],r['effective_version_key'])
                if pair not in ranks:ranks[pair]=self.priority(*pair)
            rows=sorted(rows,key=lambda r:(ranks[(r['object_id'],r['effective_version_key'])],r['created'],r['id']))
            for r in rows:
                try: self.guard(r['object_id'])
                except Refused:
                    self.db.execute("UPDATE enrichment_jobs SET state='blocked',error='excluded' WHERE id=?",(r['id'],));self.inputs.pop(r['id'],None);continue
                if r['id'] not in self.inputs or r['attempts']>=MAX_ATTEMPTS: continue
                claim=secrets.token_hex(16)
                self.db.execute("UPDATE enrichment_jobs SET state='running',attempts=attempts+1,claim=?,deadline=? WHERE id=?",(claim,time.time()+seconds,r['id']))
                return dict(r,claim=claim)
        return None

    def complete(self, job, result, executor):
        # CAS under the same writer lock as exclusions/forget. Late or revoked claims cannot commit.
        with self.s.tx():
            r=self.db.execute('SELECT * FROM enrichment_jobs WHERE id=?',(job['id'],)).fetchone()
            if not r or r['state']!='running' or r['claim']!=job['claim']: return {'state':'discarded'}
            if executor.procedure != r['procedure']:
                self.db.execute("UPDATE enrichment_jobs SET state='discarded',error='procedure_mismatch',claim=NULL,deadline=NULL WHERE id=?",(r['id'],))
                self.inputs.pop(r['id'],None)
                return {'state':'discarded'}
            error = 'timeout' if r['deadline']<=time.time() else 'paused' if self.paused() else None
            try: self.guard(r['object_id'])
            except Refused: error='excluded'
            text=result.get('text') if isinstance(result,dict) else None
            if not error:
                error=result.get('error') if isinstance(result,dict) else 'bad_output'
                if error not in (None,'timeout','bad_output','executor_error'): error='executor_error'
            if not error and (not isinstance(text,str) or not text or len(text)>4000 or len(text.encode())>MAX_OUTPUT): error='bad_output'
            if not error and secret_reason(text): error='refused_secret'
            if not error and self.db.execute('SELECT COALESCE(SUM(length(CAST(text AS BLOB))),0) FROM generated_descriptions').fetchone()[0]+len(text.encode())>MAX_OUTPUT_TOTAL: error='output_capacity'
            if error:
                if error=='output_capacity':
                    self.db.execute("INSERT INTO meta(k,v) VALUES('enrichment_overflow','1') ON CONFLICT(k) DO UPDATE SET v=CAST(v AS INTEGER)+1")
                self.db.execute("UPDATE enrichment_jobs SET state=?,error=?,claim=NULL WHERE id=?",('blocked' if error=='excluded' else 'error',error,r['id']))
                if error=='excluded' or r['attempts']>=MAX_ATTEMPTS: self.inputs.pop(r['id'],None)
                return {'state':'error','error':error}
            self.db.execute('INSERT INTO generated_descriptions VALUES(?,?,?,?,?)',(r['id'],text,executor.model,executor.name,now_utc()))
            self.db.execute("UPDATE enrichment_jobs SET state='done',error=NULL,claim=NULL WHERE id=?",(r['id'],))
            self.db.execute('UPDATE objects SET rev=rev+1 WHERE id=?',(r['object_id'],))
        self.inputs.pop(job['id'],None)
        return {'state':'done','id':job['id']}

    def run_once(self, executor=None, seconds=MAX_SECONDS):
        if executor is None: return {'state':'unavailable','error':'executor_unconfigured'}
        if not isinstance(executor,LocalExecutor): raise Refused('bad_request')
        if self.paused(): return {'state':'paused'}
        started=time.monotonic()
        job=self.claim(executor.procedure,seconds)
        if not job: return {'state':'idle'}
        remaining=seconds-(time.monotonic()-started)
        try: result=executor.generate(self.inputs[job['id']],remaining) if remaining>0 else {'error':'timeout'}
        except Exception: result={'error':'executor_error'}
        return self.complete(job,result,executor)

    def status(self, args=None):
        self.prune_inputs()
        counters={r[0]:int(r[1]) for r in self.db.execute("SELECT k,v FROM meta WHERE k IN ('enrichment_refusals','enrichment_overflow')")}
        counts={k:0 for k in ('pending','running','done','error','blocked','discarded')}
        counts.update({r[0]:r[1] for r in self.db.execute('SELECT state,COUNT(*) FROM enrichment_jobs GROUP BY state')})
        oldest=self.db.execute("SELECT MIN(created) FROM enrichment_jobs WHERE state IN ('pending','running','error','blocked')").fetchone()[0]
        return {'paused':self.paused(),'executor':'unconfigured','producer':'unconfigured','counts':counts,
                'oldest_age_seconds':max(0,int(time.time()-oldest)) if oldest is not None else None,
                'input_mode':'explicit_memory_only','refusals':counters.get('enrichment_refusals',0),'overflow':counters.get('enrichment_overflow',0),
                'cache_bytes':sum(len(v.encode()) for v in self.inputs.values()),
                'output_bytes':self.db.execute('SELECT COALESCE(SUM(length(CAST(text AS BLOB))),0) FROM generated_descriptions').fetchone()[0],
                'errors':{r[0]:r[1] for r in self.db.execute('SELECT error,COUNT(*) FROM enrichment_jobs WHERE error IS NOT NULL GROUP BY error')},
                'limits':{'jobs':MAX_JOBS,'input_bytes':MAX_INPUT,'cache_bytes':MAX_CACHE,'output_bytes':MAX_OUTPUT,'attempts':MAX_ATTEMPTS,'seconds':MAX_SECONDS}}

    def card(self, oid):
        self.prune_inputs()
        cur=current_keys(self.s.versions(oid)); items=[]
        for r in self.db.execute('SELECT j.*,g.text,g.model,g.executor,g.at FROM enrichment_jobs j JOIN generated_descriptions g ON g.job_id=j.id WHERE object_id=? ORDER BY created DESC,id LIMIT 10',(oid,)):
            items.append({k:r[k] for k in ('id','text','model','executor','at','source','source_event','procedure','coverage','version_key')})
            items[-1].update(language='',topics=[],version=json.loads(r['version_json'] or 'null'),fragment=json.loads(r['fragment_json'] or 'null'),
                freshness='unknown' if not r['effective_version_key'] or not cur else 'stale' if r['effective_version_key'] not in cur else 'ambiguous' if len(cur)>1 else 'current')
        jobs=[]
        for r in self.db.execute('SELECT id,state,error,attempts,deadline FROM enrichment_jobs WHERE object_id=? ORDER BY created DESC,id LIMIT 10',(oid,)):
            j=dict(r);j.pop('deadline');j['retryable']=r['attempts']<MAX_ATTEMPTS and (r['state'] in ('error','blocked') or (r['state']=='running' and r['deadline']<=time.time()))
            if r['state']=='pending' and r['id'] not in self.inputs:j['error']='input_unavailable'
            jobs.append(j)
        return dict(self.status(),enabled=False,generated=items,jobs=jobs)
