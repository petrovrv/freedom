import json,sys,os,unittest
from unittest.mock import patch
sys.path.insert(0,os.path.dirname(os.path.dirname(__file__)))
import apps
ADDR='aiwb://test/cordyceps-browser/page/'+'a'*32
class PrivateBase(unittest.TestCase):
 def setUp(self):
  p=patch.object(apps,'_private_get_declared',return_value=True);p.start();self.addCleanup(p.stop)
class Tests(PrivateBase):
 def test_authorized_private_get(self):
  route={'x':{'module':'cordyceps-browser','keeper':'home','reach':True,'via':'home-relay'}}
  card={'addr':ADDR,'level':4,'fn':'Page'}
  with patch.object(apps,'_call',return_value=(route,None)),patch.object(apps,'app_action',return_value=(json.dumps(card),False)) as action:
   text,err=apps.obj_get({'addr':ADDR})
  self.assertFalse(err);self.assertEqual(json.loads(text),card);self.assertEqual(action.call_args.args[0]['action'],'obj_get')
 def test_unreachable_never_queries_keeper(self):
  with patch.object(apps,'_call',side_effect=[({'x':{'keeper':None,'reach':False}},None),(None,'HTTP 404')]),patch.object(apps,'app_action') as action:
   text,err=apps.obj_get({'addr':ADDR})
  action.assert_not_called();self.assertFalse(err);self.assertIn('no object',text)
 def test_keeper_cannot_substitute_address(self):
  route={'x':{'module':'cordyceps-browser','keeper':'home','reach':True,'via':'home-relay'}}
  with patch.object(apps,'_call',return_value=(route,None)),patch.object(apps,'app_action',return_value=(json.dumps({'addr':ADDR+'x','level':4}),False)):
   _,err=apps.obj_get({'addr':ADDR})
  self.assertTrue(err)
class GraphTests(PrivateBase):
 def test_base_version_neighbor_and_second_hop(self):
  chat='aiwb://test/co/chat/CHAT-20261201000000-TEST';third='aiwb://test/co/project/synthetic'
  route={'x':{'module':'cordyceps-browser','keeper':'home','reach':True,'via':'home-relay'}}
  def call(op,args):
   if op=='app_list':return {'apps':[{'app':'cordyceps-browser','actions':[{'op':'obj_links','via':'home-relay','outward':False}]}]},None
   if args['addr']==ADDR:return route,None
   if op=='obj_job_get':return {'addr':args['addr'],'level':4,'fn':'Synthetic card'},None
   return {'card':{'addr':chat,'level':4},'links':[{'other':{'addr':third}}],'more':False},None
  def action(args):
   data={'addr':ADDR,'level':4,'fn':'Page'} if args['action']=='obj_get' else {'links':[{'from':ADDR+'@v1','to':chat,'type':'cordyceps-browser.used-in'}],'more':False}
   return json.dumps(data),False
  with patch.object(apps,'_call',side_effect=call),patch.object(apps,'app_action',side_effect=action),patch.object(apps,'_relay_action',side_effect=lambda app,act,params,**kw: action({'action':act})):
   text,err=apps.obj_about({'addr':ADDR,'depth':2})
  self.assertFalse(err);answer=json.loads(text)
  self.assertEqual(answer['links'][0]['other']['addr'],chat)
  self.assertEqual(answer['next'][0]['links'][0]['other']['addr'],third)
class CompatibilityTests(unittest.TestCase):
 def test_old_keeper_keeps_route_without_obj_get(self):
  addr='aiwb://test/concierge-mail/thread/synthetic'
  route={'x':{'module':'concierge-mail','keeper':'home','reach':True,'via':'home-relay'}}
  listing={'apps':[{'app':'concierge-mail','actions':[{'op':'obj_links','via':'home-relay','outward':False}]}]}
  def call(op,args):return (listing if op=='app_list' else route),None
  with patch.object(apps,'_call',side_effect=call),patch.object(apps,'_relay_action',return_value=(json.dumps({'links':[],'more':False}),False)),patch.object(apps,'app_action') as action:
   text,err=apps.obj_search({'addr':addr,'depth':2,'limit':42})
  self.assertFalse(err);self.assertEqual(json.loads(text)['x'],route['x']);self.assertEqual(json.loads(text)['keepersAsked'],['concierge-mail']);action.assert_not_called()
 def test_module_server_search_preserves_bounds(self):
  addr='aiwb://test/calendar/app/main'
  expected={'card':{'addr':addr,'level':4},'links':[{'id':'one'},{'id':'two'}],'next':[{'addr':'neighbor'}]}
  with patch.object(apps,'_call',return_value=(expected,None)) as call:
   text,err=apps.obj_search({'addr':addr,'depth':2,'limit':42})
  self.assertFalse(err);self.assertEqual(json.loads(text),dict(expected,links=[],next=[],more=False))
  call.assert_called_once_with('obj_job_search',{'addr':addr,'depth':2,'limit':42})
 def test_only_readonly_relay_get_is_declared(self):
  for outward,via,want in [(False,'home-relay',True),(True,'home-relay',False),(False,None,False)]:
   listing={'apps':[{'app':'browser','actions':[{'op':'obj_get','via':via,'outward':outward}]}]}
   with patch.object(apps,'_call',return_value=(listing,None)):
    self.assertEqual(apps._private_get_declared('browser'),want)
if __name__=='__main__':unittest.main()


def test_private_plate_about_does_not_read_links():
 route={'x':{'module':'calendar','keeper':'home','reach':True,'via':'home-relay'}}
 addr='aiwb://test/calendar/event/'+'0'*26
 with patch.object(apps,'_private_get_declared',return_value=True), \
      patch.object(apps,'_call',return_value=(route,None)), \
      patch.object(apps,'app_action',return_value=(json.dumps({'addr':addr,'level':1}),False)), \
      patch.object(apps,'_ask_keepers',side_effect=AssertionError('plate has no links')):
  text,failed=apps.obj_about({'addr':addr,'depth':2})
 assert not failed and json.loads(text)['links']==[]
