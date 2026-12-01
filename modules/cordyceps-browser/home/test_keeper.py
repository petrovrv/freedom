# SPDX-License-Identifier: AGPL-3.0-or-later
import copy, json, sqlite3, unittest
from keeper import Keeper
SOURCE='a'*32; PAGE='b'*32; VERSION='rendered-text-sha256:'+'c'*64; NOW='2026-12-01T12:00:00.0000000+00:00'
CHAT='aiwb://test/co/chat/CHAT-20261201000000-TEST'
def event(n,kind='discover',version=None,target=None):return dict(Id=f'{n:032x}',Seq=n,Page=PAGE,Kind=kind,At=NOW,Version=version,Characters=12 if kind=='read' else None,Target=target)
def batch(events,links=None):return dict(source=SOURCE,cards=[dict(Id=PAGE,Discovered=NOW)],events=events,links=links or [])
class Tests(unittest.TestCase):
 def setUp(self):self.k=Keeper(':memory:','test')
 def tearDown(self):self.k.db.close()
 def test_retry_and_conflict(self):
  b=batch([event(1)]);self.assertEqual(self.k.ingest(b)['since'],1);self.k.ingest(b)
  b['events'][0]['At']='2026-12-01T12:00:01Z'
  with self.assertRaisesRegex(ValueError,'event_conflict'):self.k.ingest(b)
  self.assertEqual(self.k.source({'source':SOURCE})['since'],1)
 def test_gap_rolls_back(self):
  with self.assertRaisesRegex(ValueError,'sequence_gap'):self.k.ingest(batch([event(2)]))
  self.assertEqual(self.k.db.execute('select count(*) from pages').fetchone()[0],0)
 def test_unknown_text_fields_rejected(self):
  b=batch([event(1)]);b['cards'][0]['Url']='https://example.test/?token=synthetic'
  with self.assertRaises(ValueError):self.k.ingest(b)
 def test_links_and_versions(self):
  link=dict(Id='lnk_'+'0'*26,From=PAGE,To=CHAT,Version=VERSION,Seq=3,At=NOW)
  self.k.ingest(batch([event(1),event(2,'read',VERSION),event(3,'use',VERSION,CHAT)],[link]))
  view=self.k.links({'addr':CHAT})['links'][0]
  self.assertEqual(view['state'],'proposed');self.assertEqual(self.k.get({'addr':view['from']})['versions'],[VERSION])
  self.assertEqual(self.k.changes({'since':0,'limit':2})['next'],2)
  self.assertTrue(self.k.changes({'since':0,'limit':2})['more'])
 def test_missing_use_link_rolls_back(self):
  with self.assertRaisesRegex(ValueError,'use_without_link'):self.k.ingest(batch([event(1),event(2,'read',VERSION),event(3,'use',VERSION,CHAT)]))
  self.assertEqual(self.k.source({'source':SOURCE})['since'],0)
 def test_repeated_use_reuses_prior_link(self):
  link=dict(Id='lnk_'+'0'*26,From=PAGE,To=CHAT,Version=VERSION,Seq=3,At=NOW)
  self.k.ingest(batch([event(1),event(2,'read',VERSION),event(3,'use',VERSION,CHAT)],[link]))
  self.assertEqual(self.k.ingest(batch([event(4,'use',VERSION,CHAT)]))['since'],4)
  self.assertEqual(len(self.k.links({'addr':CHAT})['links']),1)
 def test_foreign_object(self):
  self.k.ingest(batch([event(1)]))
  with self.assertRaisesRegex(ValueError,'not_found'):self.k.get({'addr':'aiwb://other/cordyceps-browser/page/'+PAGE})
 def test_foreign_chat(self):
  with self.assertRaises(ValueError):self.k.ingest(batch([event(1,'use',VERSION,CHAT.replace('/test/','/other/').replace('://test/','://other/'))]))
 def test_source_cannot_steal_identity(self):
  self.k.ingest(batch([event(1)]));b=batch([event(2)]);b['source']='f'*32
  with self.assertRaisesRegex(ValueError,'page_conflict'):self.k.ingest(b)
 def test_unknown_version_no_use(self):
  with self.assertRaisesRegex(ValueError,'unknown_version'):self.k.ingest(batch([event(1,'use',VERSION,CHAT)]))
 def test_no_private_locator_in_output(self):
  self.k.ingest(batch([event(1)]));out=self.k.get({'addr':self.k.address(PAGE)})
  self.assertNotIn('url',json.dumps(out).lower());self.assertEqual(out['level'],4)
 def test_search_bounds(self):
  self.k.ingest(batch([event(1)]));self.assertEqual(len(self.k.search({'query':PAGE[:8]})['cards']),1)
  self.assertEqual(self.k.search({'query':'https://example.test/'})['cards'],[])
if __name__=='__main__':unittest.main()
