# SPDX-License-Identifier: AGPL-3.0-or-later
"""Synthetic home enrichment; no live executors, source reads or transport."""
import contextlib
import io
import concurrent.futures
import json
import threading
import time
from unittest.mock import patch
from enrichment_test_worker import ReadyContext, synth, fails, slow
from test_keeper import Base, keeper, cardstore
import test_descriptions as manual
import enrichment as en

class EnrichmentTests(Base):
    source=manual.Descriptions.source
    def setUp(self):
        super().setUp();self.q=self.k.enrichment
        self.ex=en.LocalExecutor('summary.v1','synthetic',synth)
    def offer(self,n=1,**kw):
        event=self.source(n);event.update(kw.pop('event',{}));r=self.one(event)
        args=dict(addr=r['addr'],event_id=event['event_id'],procedure='summary.v1',coverage='fragment',fragment={'pages':[3,4]},text='Synthetic input material for description')
        args.update(kw);return r,self.q.offer(**args),args
    def start(self):self.q.pause({'paused':False})

    def test_default_off_and_no_admission_surface(self):
        manifest = json.loads((self.root.__class__(keeper.__file__).parent.parent / 'module.json').read_text(encoding='utf-8'))
        self.assertIs(manifest['defaults']['enabled'], False)
        status = self.q.status()
        self.assertIs(status['paused'], True)
        self.assertEqual(status['producer'], 'unconfigured')
        self.assertEqual(status['executor'], 'unconfigured')
        self.assertNotIn('policy_check', keeper.AGENT_ACTIONS)
        self.assertNotIn('policy_check_agent', keeper.RELAY_HANDLERS)
        self.assertFalse(hasattr(self.k, 'policy_check_agent'))
        self.offer()
        with patch.object(self.ex, 'generate', side_effect=AssertionError('default must not execute')):
            self.assertEqual(self.q.run_once(self.ex)['state'], 'paused')
            self.assertEqual(self.q.run_once()['error'], 'executor_unconfigured')
        self.assertEqual(self.count('generated_descriptions'), 0)

    def test_running_and_terminal_resupply_keeps_source_event(self):
        r, job, args = self.offer()
        event = self.source(200)
        self.one(event)
        self.start()
        claim = self.q.claim('summary.v1', 5)
        self.q.offer(**dict(args, event_id=event['event_id']))
        self.q.complete(claim, {'text': 'Original input description'}, self.ex)
        self.q.offer(**dict(args, event_id=event['event_id']))
        self.assertEqual(self.card(r)['enrichment']['generated'][0]['source_event'], args['event_id'])

    def test_replacement_displays_accepted_source_event(self):
        for state in ('pending', 'error'):
            with self.subTest(state=state):
                r, job, args = self.offer(procedure='replacement.' + state)
                self.start()
                if state == 'error':
                    claimed = self.q.claim(args['procedure'], 5)
                    self.q.complete(claimed, {'error': 'executor_error'}, en.LocalExecutor(args['procedure'], 'synthetic', synth))
                event = self.source(100 if state == 'pending' else 101)
                self.one(event)
                replacement = dict(args, event_id=event['event_id'], text='Replacement synthetic material', source='metadata')
                self.q.offer(**replacement)
                if state == 'error':
                    self.q.retry({'id': job['id']})
                claimed = self.q.claim(args['procedure'], 5)
                self.q.complete(claimed, {'text': 'Replacement description'}, en.LocalExecutor(args['procedure'], 'synthetic', synth))
                shown = next(x for x in self.card(r)['enrichment']['generated'] if x['id'] == job['id'])
                self.assertEqual(shown['source_event'], event['event_id'])
                self.assertEqual(shown['source'], 'metadata')

    def test_real_synthetic_executor_effect_separate_person_and_plain_output(self):
        r,j,a=self.offer();self.k.annotate(manual.Descriptions.args(self,r));before=self.card(r)['descriptions']
        self.start()
        ctx = ReadyContext()
        # Queue lease time is virtual; real process boot has its own readiness budget.
        with patch.object(en.multiprocessing, 'get_context', return_value=ctx), patch.object(en.time, 'time', return_value=time.time()):
            self.assertEqual(self.q.run_once(self.ex)['state'],'done')
        c=self.card(r);self.assertEqual(c['descriptions'],before);g=c['enrichment']['generated'][0]
        self.assertIn('<b>Generated</b>',g['text']);self.assertEqual(g['executor'],'synthetic');self.assertIsNone(g['model'])
        self.assertEqual(g['procedure'],'summary.v1');self.assertEqual(g['fragment'],{'pages':[3,4]})
        self.assertEqual(g['version']['version_key'],r['version_key']);self.assertEqual(g['source'],'extracted')
        self.assertEqual(self.q.offer(**a)['state'],'done');self.assertEqual(self.count('generated_descriptions'),1)
    def test_dedup_version_coverage_procedure_and_input_immutable(self):
        r,j,a=self.offer();self.assertTrue(self.q.offer(**a)['dup'])
        for change in ({'procedure':'summary.v2'},{'fragment':{'pages':[5,6]}},{'coverage':'unknown','fragment':None}):self.q.offer(**dict(a,**change))
        old=self.source(2,old=True);rr=self.one(old);self.q.offer(**dict(a,event_id=old['event_id']))
        self.assertEqual(self.count('enrichment_jobs'),5)
        self.start();self.q.claim('summary.v1',5)
        with self.assertRaisesRegex(cardstore.Refused,'input_conflict'):self.q.offer(**dict(a,text='Different material'))
    def test_empty_paused_unconfigured_no_executor_calls(self):
        self.start()
        with patch.object(self.ex,'generate',side_effect=AssertionError('unexpected executor')):
            self.assertEqual(self.q.run_once(self.ex)['state'],'idle')
            self.offer();self.assertEqual(self.q.run_once()['error'],'executor_unconfigured')
            self.q.pause({'paused':True});self.assertEqual(self.q.run_once(self.ex)['state'],'paused')
        self.assertEqual(self.q.status()['executor'],'unconfigured')
    def test_no_input_and_random_discover_never_generate(self):
        r,j,a=self.offer(text='');self.assertEqual(j['state'],'unavailable');self.assertEqual(self.count('enrichment_jobs'),0)
        r,j,a=self.offer(2,event={'type':'discover','version':self.source(old=True)['version']},coverage='unknown',fragment=None)
        self.assertEqual(j['state'],'skipped');self.assertEqual(self.count('enrichment_jobs'),0)
    def test_priority_use_read_repeated_other(self):
        offers=[]
        for n,typ in enumerate(['write','write','read','use'],1):
            e=self.source(n);e['type']=typ
            # Distinct objects, same environment.
            if self.k.store.module=='files':e['object']['drive']['provider_id']='DOC'+str(n)
            else:e['object']['url']='https://example.org/page'+str(n)
            if typ=='use':e['message']='aiwb://alice/co/chat/CHAT-20261201000000-AB12/msg/7'
            r=self.one(e)
            if n==2:e['event_id']='%032x'%20;self.one(e)
            j=self.q.offer(addr=r['addr'],event_id=e['event_id'],procedure='summary.v1',coverage='unknown',fragment=None,text='Synthetic sample')
            offers.append(j['id'])
        self.start();got=[]
        for i in range(4):
            j=self.q.claim('summary.v1',5);got.append(j['id']);self.q.complete(j,{'text':'description'},self.ex)
        self.assertEqual(got,[offers[3],offers[2],offers[1],offers[0]])
    def test_restart_expired_claim_explicit_retry_resupply(self):
        r,j,a=self.offer();self.start();old=self.q.claim('summary.v1',.01);time.sleep(.02)
        other=keeper.Keeper(self.root,'alice')
        try:
            q=other.enrichment
            with patch.object(self.ex,'generate',side_effect=AssertionError('missing input')):self.assertEqual(q.run_once(self.ex)['state'],'idle')
            self.assertEqual(q.status()['counts']['error'],1)
            q.retry({'id':j['id']});q.offer(**a)
            new=q.claim('summary.v1',5)
            self.assertEqual(q.complete(old,{'text':'late old output'},self.ex)['state'],'discarded')
            self.assertEqual(q.complete(new,{'text':'accepted'},self.ex)['state'],'done')
            self.assertEqual(q.complete(new,{'text':'accepted'},self.ex)['state'],'discarded')
        finally:other.close()
    def test_error_attempt_bound_and_no_observe_rollback(self):
        r,j,a=self.offer();self.start()
        for i in range(3):
            claim=self.q.claim('summary.v1',5);self.q.complete(claim,{'error':'executor_error'},self.ex)
            if i<2:self.q.retry({'id':j['id']})
        with self.assertRaisesRegex(cardstore.Refused,'retry_refused'):self.q.retry({'id':j['id']})
        self.assertEqual(self.count('events'),1);self.assertEqual(self.count('objects'),1);self.assertEqual(self.count('generated_descriptions'),0)
    def test_worker_exception_and_wall_deadline(self):
        ctx = ReadyContext()
        with patch.object(en.multiprocessing, 'get_context', return_value=ctx):
            self.assertEqual(en.LocalExecutor('summary.v1','fake',fails).generate('input',5), {'error':'executor_error'})
        # Exercise all deadline checkpoints without depending on OS scheduling.
        from unittest.mock import MagicMock
        for ticks, available, expected in [([0, 5], True, 'timeout'),
                                            ([0, 1], False, 'timeout'),
                                            ([0, 1, 5], True, 'timeout'),
                                            ([0, 1, 4.999], True, None)]:
            with self.subTest(ticks=ticks, available=available):
                ctx = MagicMock(); recv = MagicMock(); send = MagicMock()
                ctx.Pipe.return_value = (recv, send)
                recv.poll.return_value = available
                recv.recv_bytes.return_value = b'{"text":"ok"}'
                ctx.Process.return_value.is_alive.side_effect = [True, False, False]
                with patch.object(en.multiprocessing, 'get_context', return_value=ctx), patch.object(en.time, 'monotonic', side_effect=ticks):
                    result = self.ex.generate('input', 5)
                self.assertEqual(result, {'error':expected} if expected else {'text':'ok'})
                if len(ticks) == 2 and ticks[-1] == 5:
                    recv.poll.assert_not_called()
                else:
                    recv.poll.assert_called_once_with(4)
                ctx.Process.return_value.join.assert_called_once()
                ctx.Process.return_value.terminate.assert_called_once()
                ctx.Process.return_value.close.assert_called_once()
    def test_late_old_version_keeps_new_and_user(self):
        r,j,a=self.offer(event={'version':self.source(old=True)['version']});self.start();old=self.q.claim('summary.v1',5)
        new,j2,a2=self.offer(2);self.k.annotate(manual.Descriptions.args(self,new))
        fresh=self.q.claim('summary.v1',5);self.q.complete(fresh,{'text':'new'},self.ex);self.q.complete(old,{'text':'old'},self.ex)
        rows=self.card(new)['enrichment']['generated'];self.assertEqual([(x['text'],x['freshness']) for x in rows],[('new','current'),('old','stale')])
        self.assertEqual(self.card(new)['descriptions']['items'][0]['source'],'user')

    def test_executor_kill_fallback_has_bounded_joins(self):
        from unittest.mock import MagicMock, call
        ctx = MagicMock(); recv = MagicMock(); send = MagicMock()
        ctx.Pipe.return_value = (recv, send)
        recv.poll.return_value = False
        p = ctx.Process.return_value
        p.is_alive.side_effect = [True, True, False]
        with patch.object(en.multiprocessing, 'get_context', return_value=ctx), patch.object(en.time, 'monotonic', side_effect=[0, 1]):
            self.assertEqual(self.ex.generate('input', 5), {'error':'timeout'})
        p.terminate.assert_called_once()
        p.kill.assert_called_once()
        self.assertEqual(p.join.call_args_list, [call(.25), call(.25)])
        p.close.assert_called_once()
    def test_exclusion_before_enqueue_and_commit_forget_no_resurrection(self):
        r,j,a=self.offer();self.start();c=self.q.claim('summary.v1',5)
        self.k.exclusion_set({'kind':'object','addr':r['addr']})
        with self.assertRaisesRegex(cardstore.Refused,'excluded'):self.q.offer(**a)
        self.assertEqual(self.q.complete(c,{'text':'forbidden'},self.ex)['error'],'excluded');self.assertFalse(self.q.inputs)
        self.assertEqual(self.count('generated_descriptions'),0)
        self.k.store.forget(r['addr']);self.assertEqual(self.q.complete(c,{'text':'late'},self.ex)['state'],'discarded')
        self.assertEqual(self.count('enrichment_jobs'),0)
    def test_bounds_no_input_persistence_and_secret_output(self):
        r,j,a=self.offer(text='Unique synthetic document content never written into queue')
        self.assertNotIn(a['text'].encode(),(self.root/'cards.sqlite3').read_bytes())
        with patch.object(en,'MAX_JOBS',1):
            self.assertTrue(self.q.offer(**a)['dup'])
            with self.assertRaisesRegex(cardstore.Refused,'history_full'):self.q.offer(**dict(a,procedure='other.v1'))
        with self.assertRaisesRegex(cardstore.Refused,'input_too_large'):self.q.offer(**dict(a,text='a'*(en.MAX_INPUT+1)))
        with patch.object(en,'MAX_CACHE',1):
            with self.assertRaisesRegex(cardstore.Refused,'input_capacity'):self.q.offer(**dict(a,procedure='other.v1'))
        self.start();c=self.q.claim('summary.v1',5)
        self.assertEqual(self.q.complete(c,{'text':'sk-SyntheticSecretForEnrichment12345'},self.ex)['error'],'refused_secret')
        self.assertEqual(self.count('generated_descriptions'),0);self.assertEqual(self.q.status()['overflow'],3)
    def test_concurrent_claim_single_output(self):
        r,j,a=self.offer();self.start();barrier=threading.Barrier(2)
        def worker(n):
            k=keeper.Keeper(self.root,'alice')
            try:
                k.enrichment.offer(**a);barrier.wait();return k.enrichment.claim('summary.v1',5)
            finally:k.close()
        with concurrent.futures.ThreadPoolExecutor(2) as pool:claims=list(pool.map(worker,range(2)))
        self.assertEqual(sum(c is not None for c in claims),1)
        c=next(c for c in claims if c);self.q.complete(c,{'text':'only once'},self.ex)
        self.assertEqual(self.count('generated_descriptions'),1)
    def test_partial_unknown_foreign_and_page_only(self):
        r,j,a=self.offer(event={'fragment':{'pages':[3,4]}})
        with self.assertRaisesRegex(cardstore.Refused,'partial_source'):self.q.offer(**dict(a,coverage='whole',fragment=None))
        with self.assertRaises(cardstore.Refused):self.q.offer(**dict(a,addr=r['addr'].replace('/alice/','/other/')))
        for action in ('enrichment_status','enrichment_pause','enrichment_retry'):
            self.assertNotIn(action,keeper.AGENT_ACTIONS);self.assertIn(action,keeper.PAGE_ACTIONS)
        self.assertNotIn('offer',keeper.RELAY_HANDLERS);self.assertNotIn('run_once',keeper.RELAY_HANDLERS)
    def test_pause_invalidates_inflight_and_expired_result(self):
        r,j,a=self.offer();self.start();c=self.q.claim('summary.v1',5)
        self.q.pause({'paused':True});self.start();self.q.retry({'id':j['id']})
        self.assertEqual(self.q.complete(c,{'text':'late'},self.ex)['state'],'discarded')
        c=self.q.claim('summary.v1',.01);time.sleep(.02)
        self.assertEqual(self.q.complete(c,{'text':'late'},self.ex)['error'],'timeout')

    def test_unknown_stays_unknown_and_output_bounds(self):
        r,j,a=self.offer(event={'version':None});self.start();c=self.q.claim('summary.v1',5)
        self.assertEqual(self.q.complete(c,{'text':'description'},self.ex)['state'],'done')
        self.assertEqual(self.card(r)['enrichment']['generated'][0]['freshness'],'unknown')
        r,j,a=self.offer(2,procedure='summary.v2');ex=en.LocalExecutor('summary.v2','synthetic',synth)
        c=self.q.claim('summary.v2',5)
        self.assertEqual(self.q.complete(c,{'text':'x'*4001},ex)['error'],'bad_output')
        self.q.retry({'id':j['id']});c=self.q.claim('summary.v2',5)
        with patch.object(en,'MAX_OUTPUT_TOTAL',1):
            self.assertEqual(self.q.complete(c,{'text':'valid'},ex)['error'],'output_capacity')
        self.assertEqual(self.count('generated_descriptions'),1)

    def test_secret_input_and_per_object_capacity(self):
        r,j,a=self.offer()
        with self.assertRaisesRegex(cardstore.Refused,'refused_secret'):
            self.q.offer(**dict(a,text='sk-SyntheticSecretForEnrichment12345'))
        with patch.object(en,'MAX_OBJECT_JOBS',1):
            with self.assertRaisesRegex(cardstore.Refused,'history_full'):self.q.offer(**dict(a,procedure='summary.v2'))
        self.assertNotIn(b'sk-SyntheticSecretForEnrichment12345',(self.root/'cards.sqlite3').read_bytes())

    def test_later_use_reprioritizes_without_creating_jobs(self):
        r,j,a=self.offer()
        other=self.source(2)
        if self.k.store.module=='files':other['object']['drive']['provider_id']='OTHER'
        else:other['object']['url']='https://example.org/other'
        rr=self.one(other)
        second=self.q.offer(**dict(a,addr=rr['addr'],event_id=other['event_id']))
        other.update(type='use',event_id='%032x'%3,message='aiwb://alice/co/chat/CHAT-20261201000000-AB12/msg/7');self.one(other)
        self.assertEqual(self.count('enrichment_jobs'),2);self.start()
        self.assertEqual(self.q.claim('summary.v1',5)['id'],second['id'])

    def test_executor_diagnostics_do_not_enter_relay_stdout(self):
        class Sink:
            def send_bytes(self,data):self.data=data
            def close(self):pass
        def noisy(text):
            print('Synthetic private diagnostic')
            return 'safe description'
        sink=Sink();stdout=io.StringIO()
        with contextlib.redirect_stdout(stdout):en._generate(sink,noisy,'synthetic input')
        self.assertEqual(stdout.getvalue(),'')
        self.assertEqual(json.loads(sink.data),{'text':'safe description'})

    def test_terminal_inputs_release_capacity_and_cannot_be_resupplied(self):
        r,j,a=self.offer();self.start()
        for i in range(en.MAX_ATTEMPTS):
            c=self.q.claim('summary.v1',5)
            self.q.complete(c,{'error':'executor_error'},self.ex)
            if i+1<en.MAX_ATTEMPTS:self.q.retry({'id':j['id']})
        self.assertNotIn(j['id'],self.q.inputs)
        self.q.offer(**a);self.assertNotIn(j['id'],self.q.inputs)
        with patch.object(en,'MAX_CACHE',len(a['text'].encode())):
            self.q.offer(**dict(a,procedure='other.v1'))

    def test_prune_terminal_receipts_from_another_keeper(self):
        r,j,a=self.offer()
        for state,attempts in [('done',1),('error',en.MAX_ATTEMPTS),('discarded',1),('pending',en.MAX_ATTEMPTS)]:
            with self.subTest(state=state):
                self.q.inputs[j['id']]=a['text']
                self.q.db.execute('UPDATE enrichment_jobs SET state=?,attempts=? WHERE id=?',(state,attempts,j['id']))
                self.q.prune_inputs();self.assertNotIn(j['id'],self.q.inputs)

    def test_repeated_pause_returns_claim_without_spending_attempt(self):
        r,j,a=self.offer();self.start()
        for i in range(en.MAX_ATTEMPTS+1):
            c=self.q.claim('summary.v1',5);self.assertIsNotNone(c)
            self.q.pause({'paused':True});self.q.pause({'paused':True})
            row=self.q.db.execute('SELECT * FROM enrichment_jobs WHERE id=?',(j['id'],)).fetchone()
            self.assertEqual(row['attempts'],0);self.assertIsNone(row['deadline'])
            self.assertIsNone(self.q.claim('summary.v1',5));self.start()
            self.assertEqual(self.q.complete(c,{'text':'late'},self.ex)['state'],'discarded')
        c=self.q.claim('summary.v1',5)
        self.assertEqual(self.q.complete(c,{'text':'accepted'},self.ex)['state'],'done')


    def test_pause_lease_boundary_and_explicit_retry(self):
        for n, offset in enumerate((-0.001, 0, 0.001), 301):
            with self.subTest(offset=offset):
                procedure = 'boundary.' + str(n)
                r, j, args = self.offer(n, procedure=procedure)
                self.start()
                with patch.object(en.time, 'time', return_value=1000):
                    old = self.q.claim(procedure, 5)
                with patch.object(en.time, 'time', return_value=1005 + offset):
                    self.q.pause({'paused': True})
                    self.q.pause({'paused': True})
                    row = self.q.db.execute('SELECT * FROM enrichment_jobs WHERE id=?', (j['id'],)).fetchone()
                    expired = offset >= 0
                    self.assertEqual(row['attempts'], int(expired))
                    self.assertEqual(row['state'], 'error' if expired else 'pending')
                    self.assertEqual(row['error'], 'lease_expired' if expired else None)
                    self.assertIsNone(row['claim'])
                    self.assertIsNone(row['deadline'])
                    self.assertEqual(self.q.complete(old, {'text': 'late'}, self.ex)['state'], 'discarded')
                    self.start()
                    if expired:
                        self.assertIsNone(self.q.claim(procedure, 5))
                        self.assertEqual(self.q.retry({'id': j['id']}), {'state': 'pending'})
                    new = self.q.claim(procedure, 5)
                    self.assertIsNotNone(new)
                    executor = en.LocalExecutor(procedure, 'synthetic', synth)
                    self.assertEqual(self.q.complete(new, {'text': 'accepted'}, executor)['state'], 'done')

    def test_expired_pause_cycles_exhaust_without_input_leak(self):
        r, j, args = self.offer(text='Synthetic lease input must remain memory only')
        self.start()
        for attempt in range(1, en.MAX_ATTEMPTS + 1):
            with patch.object(en.time, 'time', return_value=1000 + attempt * 10):
                old = self.q.claim('summary.v1', 5)
                self.assertIsNotNone(old)
            with patch.object(en.time, 'time', return_value=1005 + attempt * 10):
                for _ in range(2):
                    self.q.pause({'paused': True})
                    self.start()
                row = self.q.db.execute('SELECT * FROM enrichment_jobs WHERE id=?', (j['id'],)).fetchone()
                self.assertEqual(row['attempts'], attempt)
                self.assertEqual(row['state'], 'error')
                self.assertEqual(row['error'], 'lease_expired')
                self.assertIsNone(self.q.claim('summary.v1', 5))
                self.assertEqual(self.q.complete(old, {'text': 'late'}, self.ex)['state'], 'discarded')
                if attempt < en.MAX_ATTEMPTS:
                    self.assertIn(j['id'], self.q.inputs)
                    self.q.retry({'id': j['id']})
                else:
                    self.assertNotIn(j['id'], self.q.inputs)
                    with self.assertRaisesRegex(cardstore.Refused, 'retry_refused'):
                        self.q.retry({'id': j['id']})
                    self.q.offer(**args)
                    self.assertNotIn(j['id'], self.q.inputs)
        self.assertEqual(self.count('generated_descriptions'), 0)
        self.assertNotIn(args['text'], '\n'.join(self.q.db.iterdump()))
        for path in self.root.glob('cards.sqlite3*'):
            self.assertNotIn(args['text'].encode(), path.read_bytes())

    def test_valid_pause_refunds_only_current_attempt_after_failures(self):
        r, j, args = self.offer()
        self.start()
        with patch.object(en.time, 'time', return_value=1000):
            for _ in range(en.MAX_ATTEMPTS - 1):
                old = self.q.claim('summary.v1', 5)
                self.q.complete(old, {'error': 'executor_error'}, self.ex)
                self.q.retry({'id': j['id']})
            for _ in range(en.MAX_ATTEMPTS + 1):
                old = self.q.claim('summary.v1', 5)
                self.q.pause({'paused': True})
                self.q.pause({'paused': True})
                row = self.q.db.execute('SELECT * FROM enrichment_jobs WHERE id=?', (j['id'],)).fetchone()
                self.assertEqual(row['attempts'], en.MAX_ATTEMPTS - 1)
                self.assertIn(j['id'], self.q.inputs)
                self.start()
                self.assertEqual(self.q.complete(old, {'text': 'late'}, self.ex)['state'], 'discarded')
            last = self.q.claim('summary.v1', 5)
            self.assertEqual(self.q.complete(last, {'text': 'accepted'}, self.ex)['state'], 'done')

    def test_repeated_discover_never_enqueues(self):
        for n in range(1,5):
            r,j,a=self.offer(n,event={'type':'discover'},coverage='unknown',fragment=None)
            self.assertEqual(j['state'],'skipped')
        self.assertEqual(self.count('enrichment_jobs'),0)

    def test_replace_pending_and_retryable_error_input(self):
        r,j,a=self.offer();self.start()
        for state,text in [('pending','Corrected pending input'),('error','Corrected failed input')]:
            with self.subTest(state=state):
                self.q.offer(**dict(a,text=text,source='metadata'))
                self.assertEqual(self.q.inputs[j['id']],text)
                row=self.q.db.execute('SELECT * FROM enrichment_jobs WHERE id=?',(j['id'],)).fetchone()
                self.assertEqual(row['input_bytes'],len(text.encode()));self.assertEqual(row['source'],'metadata')
                self.q.retry({'id':j['id']});c=self.q.claim('summary.v1',5)
                with self.assertRaisesRegex(cardstore.Refused,'input_conflict'):self.q.offer(**a)
                self.q.complete(c,{'error':'executor_error'},self.ex)

    def test_wrong_procedure_releases_matching_claim_only(self):
        r,j,a=self.offer();self.start();c=self.q.claim('summary.v1',5)
        wrong=en.LocalExecutor('other.v1','synthetic',synth)
        self.assertEqual(self.q.complete(c,{'text':'wrong'},wrong)['state'],'discarded')
        row=self.q.db.execute('SELECT * FROM enrichment_jobs WHERE id=?',(j['id'],)).fetchone()
        self.assertEqual(row['state'],'discarded');self.assertIsNone(row['claim']);self.assertIsNone(row['deadline'])
        self.assertNotIn(j['id'],self.q.inputs);self.assertEqual(self.count('generated_descriptions'),0)

    def test_executor_closes_joined_process(self):
        from unittest.mock import MagicMock
        ctx=MagicMock();recv=MagicMock();send=MagicMock();p=ctx.Process.return_value
        ctx.Pipe.return_value=(recv,send);recv.recv_bytes.return_value=b'{"text":"ok"}'
        p.is_alive.return_value=False
        with patch.object(en.multiprocessing,'get_context',return_value=ctx):
            self.assertEqual(self.ex.generate('input',5),{'text':'ok'})
        p.join.assert_called_once();p.close.assert_called_once()

    def test_replaced_input_invalidates_other_keeper_cache(self):
        r,j,a=self.offer();self.start()
        other=keeper.Keeper(self.root,'alice')
        try:
            other.enrichment.offer(**dict(a,text='Corrected shared input'))
            self.assertIsNone(self.q.claim('summary.v1',5))
            c=other.enrichment.claim('summary.v1',5);self.assertIsNotNone(c)
            self.assertEqual(other.enrichment.inputs[j['id']],'Corrected shared input')
        finally:other.close()
