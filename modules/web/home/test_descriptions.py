"""Synthetic person-description contract; no models, source IO or live relay."""
import copy
import json
from pathlib import Path
from unittest.mock import patch
from test_keeper import Base, ev, keeper, cardstore, T0, T1

class Descriptions(Base):
    def source(self,n=1,old=False):
        if self.k.store.module=='files':
            return ev(n,'read',{'drive':{'account':'a'*12,'provider_id':'DOC'}},version={'revision':'one' if old else 'two','modified_utc':T0 if old else T1})
        return ev(n,'read',version={'sha256':('a' if old else 'b')*64,'fetched_utc':T0 if old else T1,'repr':'text'},observed_utc=T0 if old else T1)

    def args(self,r,rev=0,n=1,**kw):
        return dict(addr=r['addr'],request_id='%032x'%n,expected_rev=rev,text='A <b>plain text</b> note',version_key=r.get('version_key') or '',coverage='fragment',fragment='{"pages":[3,4]}',language='ru',topics='["notes"]',**kw)

    def save(self,a):return self.k.handle({'action':'annotate','args':a})

    def test_version_history_late_old_and_observe_does_not_replace_person(self):
        old=self.one(self.source(old=True));a=self.args(old);self.assertEqual(self.save(a)['rev'],1)
        fresh=self.one(self.source(2));b=self.args(fresh,1,2);b['text']='New version note';self.save(b)
        late=self.args(old,2,3);late['text']='Correction of old material';self.save(late)
        self.one(self.source(3,old=True))
        card=self.card(fresh);rows=card['descriptions']['items']
        self.assertEqual([r['freshness'] for r in rows],['stale','current','stale'])
        self.assertEqual(rows[1]['text'],'New version note')
        self.assertEqual(rows[0]['version_key'],old['version_key'])
        self.assertEqual(rows[0]['version']['version_key'],old['version_key'])
        self.assertEqual(rows[0]['fragment'],{'pages':[3,4]})
        self.assertEqual(rows[0]['author'],'person:alice');self.assertEqual(rows[0]['source'],'user')
        self.assertFalse(card['enrichment']['enabled'])

    def test_retry_conflict_no_original_io_and_links_unchanged(self):
        source=self.source();source.update(type='use',message='aiwb://alice/co/chat/CHAT-20261201000000-AB12/msg/7')
        r=self.one(source);before=self.k.store.status();a=self.args(r)
        familiarity=self.card(r)['familiarity']
        self.assertEqual(before['links'],1)
        snapshots={t:[tuple(row) for row in self.k.store.db.execute('SELECT * FROM '+t)] for t in ('events','versions','links')}
        with patch.object(Path,'read_bytes',side_effect=AssertionError('original IO')),patch.object(Path,'write_bytes',side_effect=AssertionError('original IO')):
            self.save(a)
        self.assertTrue(self.save(a)['dup'])
        changed=dict(a,text='different')
        with self.assertRaisesRegex(cardstore.Refused,'description_conflict'):self.save(changed)
        with self.assertRaisesRegex(cardstore.Refused,'description_conflict'):self.save(self.args(r,0,2))
        after=self.k.store.status()
        for k in ('objects','events','links'):self.assertEqual(after[k],before[k])
        for t,rows in snapshots.items():self.assertEqual([tuple(row) for row in self.k.store.db.execute('SELECT * FROM '+t)],rows,t)
        self.assertEqual(self.card(r)['familiarity'],familiarity)

    def test_unknown_not_current_foreign_and_claimed_author_refused(self):
        r=self.one(self.source());a=self.args(r);a['version_key']='';self.save(a)
        row=self.card(r)['descriptions']['items'][0]
        self.assertEqual(row['freshness'],'unknown');self.assertIsNone(row['version'])
        for changes in ({'addr':r['addr'].replace('/alice/','/other/')},{'version_key':'missing'},{'author':'model'},{'source':'agent'},{'env':'other'}):
            with self.assertRaises(cardstore.Refused):self.save(dict(self.args(r,1,2),**changes))
        self.assertEqual(self.card(r)['description_rev'],1)
        self.assertNotIn('annotate',keeper.AGENT_ACTIONS)
        self.assertNotIn('description_history',keeper.AGENT_ACTIONS)
        self.assertIn('annotate',keeper.PAGE_ACTIONS)
        manifest=json.loads((Path(keeper.__file__).parent.parent/'module.json').read_text())
        self.assertNotIn('annotate',[a['op'] for a in manifest['provides']['actions']])

    def test_secret_failure_no_event_rollback_and_no_persistence(self):
        r=self.one(self.source());secret='sk-SyntheticSecretForDescription12345'
        for field,value in [('text',secret),('topics',json.dumps([secret])),('fragment',json.dumps({'selector':secret}))]:
            a=self.args(r);a[field]=value
            with self.assertRaisesRegex(cardstore.Refused,'refused_secret'):self.save(a)
        self.assertEqual(self.card(r)['description_rev'],0)
        self.assertEqual(self.count('events'),1)
        self.assertNotIn(secret.encode(),(self.root/'cards.sqlite3').read_bytes())

    def test_clear_and_forget_keep_existing_deletion_contract(self):
        r=self.one(self.source());self.save(self.args(r));a=self.args(r,1,2);a['text']='';self.save(a)
        rows=self.card(r)['descriptions']['items'];self.assertTrue(rows[0]['withdrawn']);self.assertFalse(rows[1]['withdrawn'])
        self.k.store.forget(r['addr']);self.assertEqual(self.count('descriptions'),0)
        with self.assertRaisesRegex(cardstore.Refused,'not_found'):self.save(self.args(r,2,3))

    def test_bounded_history_migration_and_proven_promotion(self):
        r=self.one(self.source());self.k.store.db.execute('DROP TABLE descriptions')
        # Reopening an old store adds the new table without changing observations.
        other=keeper.Keeper(self.root,'alice')
        try:
            self.assertEqual(other.obj_get({'addr':r['addr']})['description_rev'],0)
            self.assertEqual(other.store.status()['events'],1)
        finally:other.close()
        for i in range(12):self.save(self.args(r,i,i+1))
        page=self.card(r)['descriptions'];self.assertEqual(len(page['items']),10);self.assertTrue(page['more'])
        self.assertEqual(len(self.k.description_history({'addr':r['addr'],'before':page['next']})['items']),2)
        snapshot=page['items'][0]['version'];key=r['version_key'];new='promoted-fixture'
        with self.k.store.tx():
            self.k.store.rekey_version(self.k.store.parse_addr(r['addr']),key,new)
            self.k.store.refresh_current(self.k.store.parse_addr(r['addr']))
        row=self.card(r)['descriptions']['items'][0]
        self.assertEqual(row['version_key'],key);self.assertEqual(row['version'],snapshot)
        self.assertEqual(row['effective_version_key'],new);self.assertEqual(row['freshness'],'current')

    def test_truncated_source_cannot_claim_whole_coverage(self):
        event=self.source();event['version']['truncated']=True
        r=self.one(event);a=self.args(r);a.update(coverage='whole',fragment='null')
        with self.assertRaisesRegex(cardstore.Refused,'bad_request'):self.save(a)
        self.assertEqual(self.card(r)['description_rev'],0)
        a.update(coverage='fragment',fragment='{"chars":[0,80]}');self.save(a)
        row=self.card(r)['descriptions']['items'][0]
        self.assertEqual(row['coverage'],'fragment');self.assertEqual(row['version']['truncated'],1)
