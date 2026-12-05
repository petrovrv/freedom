# SPDX-License-Identifier: AGPL-3.0-or-later
"""F16: one obj_about for a letter's thread reaches chat, event and document.
Real calendar keeper, fake mail/files/site transports; never production.
"""
import hashlib
import json
import sys
from pathlib import Path
from unittest.mock import patch
from calstore import CalStore
from calobjects import CalendarObjects

sys.path.insert(0,str(Path(__file__).resolve().parents[3]/'tools/toolbox'))
import apps


def test_letter_about_federates_all_keepers(tmp_path):
    account='synthetic@example.org';env='test'
    chat='aiwb://test/co/chat/CHAT-20261205000000-TEST'
    thread='aiwb://test/concierge-mail/thread/'+hashlib.sha256(account.encode()).hexdigest()[:12]+'.letterthread'
    document='aiwb://test/files/file/SYNTHETIC'
    store=CalStore(tmp_path)
    store.put_calendars('google',account,[{'id':'cal','role':'owner'}])
    store.apply('google',account,'cal',[{'id':'meeting','status':'confirmed','summary':'Synthetic meeting',
        'start_utc':'2026-12-10T09:00:00Z','end_utc':'2026-12-10T10:00:00Z'}],'t1')
    k=CalendarObjects(store,env,account)
    k.source_visible=lambda addr: addr in (chat,thread)
    event=k.handle('obj_resolve',{'key':'google|'+account+'|cal|meeting'})['addr']
    k.handle('obj_link',{'addr':event,'source':thread,'expectRev':0})
    k.handle('obj_link',{'addr':event,'source':chat,'expectRev':0})
    store.db.close()
    manifests={m:json.loads((Path(__file__).resolve().parents[2]/m/'module.json').read_text(encoding='utf-8'))
               for m in ['calendar','concierge-mail','files']}
    keepers=[{'module':m,'keeper':'home','reach':True,'via':'home-relay'} for m in manifests]
    calls=[]
    def server(op,args):
        if op=='app_list':return {'apps':[{'app':m,'actions':man['provides']['actions']} for m,man in manifests.items()]},None
        addr=args['addr']
        if addr==chat:
            if op=='obj_job_get':return {'addr':chat,'level':4,'fn':'Synthetic chat'},None
            return {'card':{'addr':chat,'level':4},'links':[],'keepers':keepers},None
        module=addr.split('/')[3]
        if module not in manifests:return None,'HTTP 404'
        return {'card':None,'links':[],'more':False,'x':next(x for x in keepers if x['module']==module),'keepers':keepers},None
    def edge(id_,source,target,typ='related'):
        return {'id':id_,'from':source,'to':target,'type':typ,'state':'confirmed'}
    def relay(app,op,args,outward=False):
        calls.append((app,op))
        assert not outward
        if app=='calendar':
            s=CalStore(tmp_path)
            try:result=CalendarObjects(s,env,account,lambda a:a in (chat,thread)).handle(op,args)
            except (ValueError,LookupError):return 'calendar/'+op+': not_found',True
            finally:s.db.close()
            return json.dumps(result),False
        if op=='obj_get':return json.dumps({'addr':document,'level':4,'kind':'files.file','fn':'Synthetic document'}),False
        edges=[edge('mail-link',chat,thread)] if app=='concierge-mail' else [edge('file-link',chat,document)]
        return json.dumps({'links':[e for e in edges if args['addr'] in (e['from'],e['to'])],'more':False}),False
    with patch.object(apps,'_call',side_effect=server),patch.object(apps,'_relay_action',side_effect=relay),\
         patch.object(apps,'app_action',side_effect=lambda a:relay(a['app'],a['action'],a['args'])):
        text,failed=apps.obj_about({'addr':thread,'depth':2})
    assert not failed
    answer=json.loads(text)
    assert set(answer['keepersAsked'])==set(manifests)
    assert answer['addr']==thread
    found={row['other']['addr'] for row in answer['links']}
    found.update(row['other']['addr'] for page in answer['next'] for row in page['links'])
    assert {chat,event,document} <= found
    assert ('calendar','obj_get') in calls
    assert all(op in ('obj_get','obj_links') for _,op in calls)


def test_private_about_no_reach_does_not_call_home():
    addr='aiwb://other/calendar/event/00000000000000000000000000'
    with patch.object(apps,'_call',return_value=({'x':{'keeper':None,'reach':False},'keepers':[]},None)), \
         patch.object(apps,'_relay_action',side_effect=AssertionError('home must not be called')):
        text,failed=apps.obj_about({'addr':addr,'depth':2})
    assert not failed and json.loads(text)['x']['reach'] is False


def test_hidden_neighbor_removed_before_depth_two():
    start='aiwb://test/calendar/event/'+'0'*26
    hidden='aiwb://test/co/chat/CHAT-19990101000000-FAKE'
    rows=[{'id':'secret-link','from':start,'to':hidden,'other':{'addr':hidden}}]
    with patch.object(apps,'_ask_keepers',side_effect=lambda result,*a:dict(result,links=rows)), \
         patch.object(apps,'_obj',return_value=('no object at '+hidden+' that this job may see',False)) as resolver:
        result=apps._federated_about({'links':[]},{},start,{'depth':2})
    assert hidden not in json.dumps(result)
    assert result['links']==[] and result['next']==[]
    assert resolver.call_count==1


def test_second_hop_filters_hidden_neighbor():
    start='aiwb://test/calendar/event/'+'0'*26
    peer='aiwb://test/co/chat/CHAT-20261205000000-TEST'
    hidden='aiwb://test/co/chat/CHAT-19990101000000-FAKE'
    def edge(a,b):return {'from':a,'to':b,'other':{'addr':b}}
    def resolve(op,args):
        if args['addr']==hidden:return 'no object that this job may see',False
        if op=='obj_job_get':return json.dumps({'addr':peer,'level':4}),False
        return json.dumps({'links':[edge(peer,hidden)],'more':True,'cursor':'hidden-cursor'}),False
    with patch.object(apps,'_ask_keepers',side_effect=lambda result,*a:dict(result,links=[edge(start,peer)])), \
         patch.object(apps,'_obj',side_effect=resolve):
        result=apps._federated_about({'links':[]},{},start,{'depth':2})
    assert hidden not in json.dumps(result)
    assert result['next']==[{'addr':peer,'links':[],'more':False}]


def test_plate_retained_but_not_expanded():
    peer='aiwb://test/co/chat/CHAT-20261205000000-TEST'
    row={'other':{'addr':peer},'from':'start','to':peer}
    with patch.object(apps,'_ask_keepers',side_effect=lambda result,*a:dict(result,links=[row])), \
         patch.object(apps,'_obj',return_value=(json.dumps({'addr':peer,'level':1}),False)) as resolver:
        result=apps._federated_about({'links':[]},{},'start',{'depth':2})
    assert result['links'][0]['other']['level']==1 and not result['next']
    assert resolver.call_count==1
import pytest

@pytest.mark.parametrize('method',[apps.obj_about,apps.obj_search])
@pytest.mark.parametrize('keepers',[[],[{'module':'files'}]])
@pytest.mark.parametrize('hidden_source',[False,True])
def test_core_start_filters_exact_endpoints(method,hidden_source,keepers):
    start='aiwb://test/co/chat/CHAT-20261205000000-TEST'
    peer='aiwb://test/co/chat/CHAT-20261205000000-PEER'
    hidden=start+'/msg/99' if hidden_source else peer
    edge={'id':'secret','from':hidden if hidden_source else start,'to':peer,'other':{'addr':peer}}
    def server(op,args):
        if args['addr']==hidden:return None,'HTTP 404'
        if op=='obj_job_get':return {'addr':args['addr'],'level':4},None
        return {'card':{'addr':start,'level':4},'keepers':keepers,'links':[edge]},None
    with patch.object(apps,'_call',side_effect=server),patch.object(apps,'_ask_keepers',side_effect=lambda r,*a:dict(r,links=[edge])):
        text,failed=method({'addr':start,'depth':2})
    assert not failed
    assert hidden not in text
    assert json.loads(text)['links']==[]
