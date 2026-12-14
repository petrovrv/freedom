import sqlite3
import unittest
from pathlib import Path
import link_decay as d
import json
import tempfile
from unittest import mock

class DecayTest(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(':memory:')
        self.db.row_factory=sqlite3.Row
        self.db.execute('CREATE TABLE links(id TEXT PRIMARY KEY,from_addr TEXT,to_addr TEXT,state TEXT,at TEXT,w REAL,deleted INTEGER,rev INTEGER,change_seq INTEGER)')
        self.db.execute("INSERT INTO links VALUES ('a','from','to','proposed','2026-01-01T00:00:00Z',.55,0,1,1)")
        d.migrate(self.db)
        self.db.execute('UPDATE links SET legacy_usage_unknown=0')  # a post-migration proposal
        self.now=d.epoch('2026-01-01T00:00:00Z')
    def row(self): return self.db.execute('SELECT * FROM links').fetchone()
    def test_curve_threshold_and_confirmed(self):
        self.assertAlmostEqual(d.values(self.row(),self.now+7*86400)[2],.9)
        self.assertLess(d.values(self.row(),self.now+90*86400)[3],.3)
        self.db.execute("UPDATE links SET state='confirmed'")
        self.assertEqual(d.values(self.row(),self.now+9999*86400)[3],1.)
    def test_events_daily_evidence_and_agent(self):
        self.assertTrue(d.event(self.db,'a','human_follow',self.now))
        self.assertFalse(d.event(self.db,'a','human_follow',self.now+60))
        self.assertTrue(d.event(self.db,'a','co_mention',self.now,'m1'))
        self.assertFalse(d.event(self.db,'a','co_mention',self.now+86400,'m1'))
        before=dict(self.row())
        self.assertFalse(d.event(self.db,'a','agent_use',self.now+90*86400))
        self.assertEqual(before,dict(self.row()))
        d.migrate(self.db); d.migrate(self.db)
        self.assertEqual(before,dict(self.row()))
    def test_hidden_deletion_and_budget(self):
        d.sweep(self.db,self.now+90*86400,lambda:2)
        self.assertIsNotNone(self.row()['hidden_since'])
        d.sweep(self.db,self.now+454*86400,lambda:2)
        self.assertFalse(self.row()['deleted'])
        d.sweep(self.db,self.now+455*86400,lambda:2)
        self.assertTrue(self.row()['deleted'])
        for i in range(20):
            self.db.execute('INSERT INTO links(id,from_addr,to_addr,state,at,w,deleted,rev,change_seq) VALUES (?,?,?,\'proposed\',?,.55,0,1,?)',
                (str(i),'shared',str(i),d.stamp(self.now),i+10))
        d.migrate(self.db);d.sweep(self.db,self.now,lambda:100)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM links WHERE deleted=0 AND budget_hidden=0').fetchone()[0],15)
    def test_identical_distributed_port(self):
        web=Path(__file__).resolve().parents[2]/'web'/'home'
        self.assertEqual(Path(d.__file__).read_bytes(),(web/'link_decay.py').read_bytes())
        self.assertEqual(Path(__file__).with_name('cardstore.py').read_text(encoding='utf-8'),(web/'cardstore.py').read_text(encoding='utf-8'))

class KeeperEventsTest(unittest.TestCase):
    def test_production_page_follow_and_catalog_evidence(self):
        import keeper
        chat='aiwb://alice/co/chat/CHAT-20261201000000-AB12'
        with tempfile.TemporaryDirectory() as root:
            k=keeper.Keeper(root,'alice')
            try:
                e={'contract':1,'event_id':'1'*32,'type':'use','observed_utc':'2026-12-01T10:00:00Z',
                   'tool':'test','tool_version':'1','object':{'drive':{'account':'a'*12,'provider_id':'F1'},'name':'Budget2026.xlsx'},'chat':chat}
                result=k.store.observe([e],k.files.process,'agent')['results'][0]
                self.assertTrue(result['ok'],result)
                lid=result['link']
                row=lambda:dict(k.store.db.execute('SELECT * FROM links WHERE id=?',(lid,)).fetchone())
                self.assertEqual(row()['stability'],7)
                # Agent use again is not a human event, regardless of claimed actor.
                k.store.observe([{**e,'event_id':'2'*32,'actor':'person:alice'}],k.files.process,'agent')
                self.assertFalse(row()['human_followed'])
                self.assertEqual(row()['stability'],7)
                self.assertNotIn('link_follow',keeper.AGENT_ACTIONS)
                self.assertIn('link_follow',keeper.PAGE_ACTIONS)
                req={'op':'call','action':'link_follow','args':{'id':lid}}
                response=keeper.handle_line(k,True,json.dumps(req).encode())
                self.assertTrue(response['ok'],response)
                self.assertTrue(row()['human_followed'])
                self.assertGreater(row()['stability'],7)
                item={'ev_id':'E1','msg_addr':chat+'/msg/9','kind':'file','name':'Budget2026.xlsx'}
                before=row()['stability']
                bound=k.files.catalog_bind([item],'agent')['results'][0]
                self.assertTrue(bound['ok'],bound)
                self.assertGreater(row()['stability'],before)
                before=row()['stability']
                k.files.catalog_bind([{**item,'ev_id':'E2'}],'agent')
                self.assertEqual(row()['stability'],before)
                # Even after hiding for over a year, the real page-followed row stays.
                now=__import__('time').time()
                k.store.db.execute('UPDATE links SET hidden_since=?,last_event_at=?,stability=7 WHERE id=?',
                                   (d.stamp(now-400*86400),d.stamp(now-500*86400),lid))
                d.sweep(k.store.db,now,k.store._next_seq)
                self.assertFalse(row()['deleted'])
            finally: k.close()

if __name__=='__main__': unittest.main()
