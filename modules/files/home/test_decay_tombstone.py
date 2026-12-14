import tempfile
import unittest
from unittest.mock import patch
import link_decay as d
from cardstore import CardStore

class TombstoneTest(unittest.TestCase):
    def test_independent_later_evidence_and_permanent_human_decisions(self):
        module = __import__('keeper').MODULE
        t = d.epoch('2026-01-01T12:00:00Z')
        chat = 'aiwb://alice/co/chat/CHAT-20260101000000-AB12'
        rule = module + '.catalog-bind.agent.v1'
        with tempfile.TemporaryDirectory() as root:
            store = CardStore(root, 'alice', module, 'file' if module == 'files' else 'page')
            try:
                obj = store.addr('test-object')
                with store.tx(), patch('cardstore.now_utc', return_value=d.stamp(t)):
                    lid, _ = store.put_link(chat+'/msg/1', obj, module+'.mentions', 'mentions', 'module:'+module, rule)
                row = lambda: dict(store.db.execute('SELECT * FROM links WHERE id=?',(lid,)).fetchone())
                d.sweep(store.db,t+90*86400,store._next_seq)
                d.sweep(store.db,t+455*86400,store._next_seq)
                self.assertEqual((row()['deleted'],row()['decay_deleted']),(1,1))
                now=t+456*86400
                def mention(seq, r=rule, at=None):
                    with patch('cardstore.time.time',return_value=now):
                        store.link_mention(obj,chat+'/msg/'+str(seq),r,d.stamp(now if at is None else at))
                mention(1)  # source replay
                mention(2,at=t)  # delayed old evidence
                mention(2,r='other.rule')
                self.assertTrue(row()['deleted'])
                self.assertEqual(store.db.execute('SELECT COUNT(*) FROM link_decay_events').fetchone()[0],0)
                mention(2)
                self.assertEqual((row()['state'],row()['deleted'],row()['decay_deleted']),('proposed',0,0))
                self.assertGreaterEqual(row()['w'],.3)
                before=row();mention(2);self.assertEqual(row(),before)
                store.db.commit()
                store.link_decide(lid,'rejected')
                events=list(store.db.execute('SELECT * FROM link_decay_events'))
                mention(3)
                self.assertEqual((row()['state'],row()['w']),('rejected',0))
                self.assertEqual(list(store.db.execute('SELECT * FROM link_decay_events')),events)
                store.db.execute("UPDATE links SET state='proposed',deleted=1,decay_deleted=0 WHERE id=?",(lid,))
                mention(4)
                self.assertTrue(row()['deleted'])
                before=row();d.migrate(store.db);d.migrate(store.db);self.assertEqual(row(),before)
            finally:
                store.db.close()
