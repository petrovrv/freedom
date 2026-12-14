# SPDX-License-Identifier: AGPL-3.0-or-later
"""Synthetic keeper checks; no credentials, provider requests or home server."""
import hashlib
import io
import json
from pathlib import Path
import pytest
from calstore import CalStore, ref_of
from calapi import CalApi, handler_main
from calobjects import CalendarObjects

ACCOUNT='test@example.org'
CHAT='aiwb://test/co/chat/CHAT-20261205000000-TEST'
THREAD='aiwb://test/concierge-mail/thread/'+hashlib.sha256(ACCOUNT.encode()).hexdigest()[:12]+'.thread1'
KEY='google|'+ACCOUNT+'|primary|event1'

@pytest.fixture
def keeper(tmp_path):
    s=CalStore(tmp_path)
    s.put_calendars('google',ACCOUNT,[{'id':'primary','role':'owner'}])
    s.apply('google',ACCOUNT,'primary',[{'id':'event1','summary':'<script>untrusted</script>',
        'status':'confirmed','start_utc':'2026-12-10T09:00:00Z','end_utc':'2026-12-10T10:00:00Z',
        'description':'private description','attendees':[{'email':'private@example.org'}]}],'token')
    k=CalendarObjects(s,'test',ACCOUNT)
    k.source_visible=lambda addr: addr in (CHAT, THREAD)
    k.refresh()
    yield k
    s.db.close()


def card(k): return k.handle('obj_resolve',{'key':KEY})

def link(k,source=CHAT,**kw): return k.handle('obj_link',dict(addr=card(k)['addr'],source=source,expectRev=0,**kw))


def test_card_stable_redacted_and_reopen(keeper):
    k=keeper;c=card(k)
    assert c['type']=='calendar.event' and c['level']==4 and c['tainted']
    assert c['addr'].startswith('aiwb://test/calendar/event/')
    text=json.dumps(c)
    assert not any(v in text for v in ['private description','private@example.org',ACCOUNT,'event1'])
    assert k.handle('obj_resolve',{'ref':ref_of(KEY)})==c
    assert CalendarObjects(k.store,'test',ACCOUNT).handle('obj_get',{'addr':c['addr']})==c
    cursor=k.handle('obj_changes',{})['cursor']
    assert k.handle('obj_changes',{'since':cursor})['changes']==[]
    k.db.execute("UPDATE events SET summary='Changed',start_utc='2026-12-10T11:00:00Z'");k.db.commit()
    changed=card(k)
    assert changed['addr']==c['addr'] and changed['rev']==2
    assert changed['start']=='2026-12-10T11:00:00Z'


def test_series_occurrence_and_exception_identity(keeper):
    k=keeper
    k.db.execute('UPDATE events SET recurrence=?',(json.dumps(['RRULE:FREQ=DAILY']),));k.db.commit()
    c=card(k);assert c['series']
    assert k.handle('obj_resolve',{'key':KEY+'~2026-12-11T09:00:00Z'})['addr']==c['addr']
    k.store.apply('google',ACCOUNT,'primary',[{'id':'moved','recurring_id':'event1','original_start':'2026-12-11T09:00:00Z',
        'status':'confirmed','summary':'moved','start_utc':'2026-12-12T10:00:00Z','end_utc':'2026-12-12T11:00:00Z'}],'t2')
    assert k.handle('obj_resolve',{'key':KEY.replace('event1','moved')})['addr']==c['addr']
    assert k.db.execute('SELECT COUNT(*) FROM calendar_objects').fetchone()[0]==1


def test_links_inverse_revisions_reject_delete(keeper):
    k=keeper;c=card(k);a=link(k);b=link(k,THREAD)
    assert a['type']=='calendar.about' and b['type']=='calendar.invitation'
    assert a['by']=='person:test'
    assert k.handle('obj_links',{'addr':THREAD})['links'][0]['to']==c['addr']
    page=k.handle('obj_links',{'addr':c['addr'],'limit':1})
    assert page['more'] and len(k.handle('obj_links',{'addr':c['addr'],'before':page['cursor']})['links'])==1
    with pytest.raises(ValueError,match='revision_conflict'):link(k)
    rejected=k.handle('obj_link',{'addr':c['addr'],'source':CHAT,'state':'rejected','expectRev':1})
    assert rejected['rev']==2
    assert not k.handle('obj_links',{'addr':CHAT,'live':True})['links']
    cursor=k.handle('obj_changes',{})['cursor']
    k.handle('obj_link',{'addr':c['addr'],'source':CHAT,'state':'deleted','expectRev':2})
    assert k.handle('obj_changes',{'since':cursor})['changes'][0]['deleted']


@pytest.mark.parametrize('mode',['cancelled','gone','freeBusyReader','none'])
def test_revocation_removes_cards_and_links_from_feed(keeper,mode):
    k=keeper;c=card(k);link(k)
    cursor=k.handle('obj_changes',{})['cursor']
    if mode=='cancelled':k.db.execute("UPDATE events SET status='cancelled'")
    elif mode=='gone':k.db.execute('UPDATE calendars SET gone=1')
    else:k.db.execute('UPDATE calendars SET role=?',(mode,))
    k.db.commit()
    if mode=='cancelled':
        stone=k.handle('obj_get',{'addr':c['addr']})
        assert stone['state']=='tombstone' and stone['fn']==c['fn']
    else:
        with pytest.raises(LookupError):k.handle('obj_get',{'addr':c['addr']})
    remaining=k.handle('obj_links',{'addr':CHAT})['links']
    assert bool(remaining)==(mode=='cancelled')
    changes=k.handle('obj_changes',{'since':cursor})['changes']
    assert {r['kind'] for r in changes}=={'object','link'}
    if mode=='cancelled':
        assert all(r['card']['state']=='tombstone' if r['kind']=='object' else not r['link']['deleted'] for r in changes)
    else:
        assert all(r.get('deleted') and 'card' not in r and 'link' not in r for r in changes)


def test_binding_wrong_account_env_and_unknown_addr(keeper):
    k=keeper
    for env,account in [('other',ACCOUNT),('test','other@example.org'),('',ACCOUNT)]:
        with pytest.raises(LookupError):CalendarObjects(k.store,env,account)
    for source in [CHAT.replace('test/','other/'),THREAD.replace(THREAD.split('/')[-1].split('.')[0],'0'*12),'https://example.org']:
        with pytest.raises(LookupError):link(k,source)
    with pytest.raises(LookupError):k.handle('obj_get',{'addr':card(k)['addr'].replace('test/','other/')})


def test_unbound_relay_does_not_initialize_objects(keeper):
    before=keeper.db.total_changes
    out=io.BytesIO()
    handler_main(keeper.store,io.BytesIO(b'{"op":"call","action":"obj_get","args":{"addr":"ignored"}}\n'),out,
        {'ACCOUNT':ACCOUNT,'AIWB_ENV':'test','HOME_RELAY_ENV':'other'})
    assert json.loads(out.getvalue())['error']=='not_bound'
    assert keeper.db.total_changes==before


def test_manifest_agent_surface_and_page_policy():
    root=Path(__file__).resolve().parents[1]
    m=json.loads((root/'module.json').read_text(encoding='utf-8'))
    assert m['provides']['objects']['keeper']=='home-relay'
    assert m['provides']['objects']['kinds'][0]['kind']=='event'
    actions={a['op']:a for a in m['provides']['actions']}
    for op in ('obj_resolve','obj_get','obj_links','obj_changes'):
        assert actions[op]['via']=='home-relay' and not actions[op]['outward']
    assert 'obj_link' not in actions
    import ast
    tree=ast.parse((root/'home/hub/calctl.py').read_text())
    values={n.targets[0].id:ast.literal_eval(n.value) for n in tree.body if isinstance(n,ast.Assign)
            and isinstance(n.targets[0],ast.Name) and n.targets[0].id in ('PAGE_ACTIONS','AGENT_ACTIONS')}
    assert 'obj_link' in values['PAGE_ACTIONS'] and 'obj_link' not in values['AGENT_ACTIONS']


def test_cancelled_address_never_revives(keeper):
    k=keeper; old=card(k)['addr']; link(k)
    k.store.apply('google',ACCOUNT,'primary',[{'id':'event1','status':'cancelled'}],'t2')
    k.refresh()
    incoming=k.handle('obj_links',{'addr':CHAT})['links']
    assert len(incoming)==1 and incoming[0]['to']==old and not incoming[0]['deleted']
    assert k.handle('obj_get',{'addr':incoming[0]['to']})['state']=='tombstone'
    assert k.handle('obj_links',{'addr':old})['links'][0]['id']==incoming[0]['id']
    assert k.db.execute('SELECT deleted FROM calendar_obj_links WHERE id=?',(incoming[0]['id'],)).fetchone()[0]==0
    k.store.apply('google',ACCOUNT,'primary',[{'id':'event1','status':'confirmed','summary':'Restored'}],'t3')
    new=card(k)['addr']
    assert new != old
    assert k.handle('obj_get',{'addr':old})['state']=='tombstone'
    assert k.handle('obj_links',{'addr':new})['links']==[]
    assert k.handle('obj_links',{'addr':CHAT})['links']==incoming
    assert k.handle('obj_get',{'addr':incoming[0]['to']})['state']=='tombstone'


@pytest.mark.parametrize('source',[CHAT.replace('TEST','FAKE'),CHAT+'/msg/99',THREAD+'missing'])
def test_source_must_exist_and_be_visible(keeper,source):
    with pytest.raises(LookupError,match='not_found'): link(keeper,source)
    assert keeper.db.execute('SELECT COUNT(*) FROM calendar_obj_links').fetchone()[0]==0


def test_source_permission_rechecked_on_every_write(keeper):
    k=keeper; c=card(k); link(k)
    k.source_visible=lambda addr: False
    with pytest.raises(LookupError,match='not_found'):
        k.handle('obj_link',{'addr':c['addr'],'source':CHAT,'expectRev':1,'state':'rejected',
                            'sourceVerified':True})


@pytest.mark.parametrize('failure',['list403','events403','token','missing','events404'])
def test_real_sync_denial_invalidates_objects(keeper,failure):
    import calcli
    from test_calendar import FakeGoogle
    k=keeper; old=card(k)['addr']; link(k)
    cursor=k.handle('obj_changes',{})['cursor']
    g=FakeGoogle();g.cal_items=[{'id':'primary','accessRole':'owner'}]
    def request(method,url,headers,**kwargs):
        is_list=url.split('?')[0].endswith('/calendarList')
        if failure=='missing': return 200,{'items':[]}
        if (failure=='list403' and is_list) or (failure in ('events403','events404') and not is_list):
            return (404 if failure=='events404' else 403),{'error':{'errors':[{'reason':'insufficientPermissions'}]}}
        return g(method,url,headers,**kwargs)
    def token():
        if failure=='token': raise PermissionError('revoked')
        return 'synthetic'
    calcli.sync(k.store,ACCOUNT,request=request,token=token)
    with pytest.raises(LookupError): k.handle('obj_get',{'addr':old})
    assert k.handle('obj_links',{'addr':CHAT})['links']==[]
    changes=k.handle('obj_changes',{'since':cursor})['changes']
    assert {r['kind'] for r in changes}=={'object','link'}
    assert all(r.get('deleted') for r in changes)


def test_access_recovers_only_after_event_sync(keeper):
    import calcli
    k=keeper; old=card(k)['addr']; link(k)
    def denied(*a,**kw): return 403,{}
    calcli.sync(k.store,ACCOUNT,request=denied,token=lambda:'test')
    def intermittent(method,url,headers,**kw):
        if '/calendarList' in url:return 200,{'items':[{'id':'primary','accessRole':'owner'}]}
        raise TimeoutError('temporary')
    calcli.sync(k.store,ACCOUNT,request=intermittent,token=lambda:'test')
    with pytest.raises(LookupError):card(k)
    def recovered(method,url,headers,**kw):
        if '/calendarList' in url:return 200,{'items':[{'id':'primary','accessRole':'owner'}]}
        return 200,{'items':[],'nextSyncToken':'t2'}
    calcli.sync(k.store,ACCOUNT,request=recovered,token=lambda:'test')
    assert card(k)['addr']==old
    assert len(k.handle('obj_links',{'addr':CHAT})['links'])==1
    cursor=k.handle('obj_changes',{})['cursor']
    calcli.sync(k.store,ACCOUNT,request=intermittent,token=lambda:'test')
    assert card(k)['addr']==old
    assert not k.handle('obj_changes',{'since':cursor})['changes']


def test_page_args_cannot_supply_source_authority(keeper):
    from calapi import handle_line
    api=CalApi(keeper.store,ACCOUNT,env='test')
    args={'addr':card(keeper)['addr'],'source':CHAT,'expectRev':0,
          '_source_verified':{'env':'test','addr':CHAT},'sourceVerified':True}
    request={'op':'call','action':'obj_link','args':args}
    assert handle_line(api,True,json.dumps(request))=={'ok':False,'error':'not_found'}
    request['_source_verified']={'env':'other','addr':CHAT}
    assert handle_line(api,True,json.dumps(request))=={'ok':False,'error':'not_found'}
    request['_source_verified']={'env':'test','addr':CHAT}
    assert handle_line(api,True,json.dumps(request))['ok']


@pytest.mark.parametrize('status',[429,503])
def test_token_refresh_transient_failure_is_not_revocation(keeper,status):
    import accounts,calcli
    k=keeper; old=card(k)['addr']; cursor=k.handle('obj_changes',{})['cursor']
    token=object.__new__(accounts.TokenSource)
    token._token='';token._scope=''
    token._refresh=lambda scope:(status,{})
    with pytest.raises(RuntimeError,match='temporarily unavailable'):
        calcli.sync(k.store,ACCOUNT,token=token._access_token)
    assert card(k)['addr']==old
    assert not k.handle('obj_changes',{'since':cursor})['changes']

@pytest.mark.parametrize('source',[CHAT, CHAT+'/msg/9', THREAD])
def test_source_revocation_on_reads_and_incremental_feed(keeper,source):
    k=keeper;k.source_visible=lambda a:True
    event=card(k)['addr'];saved=link(k,source)
    cursor=k.handle('obj_changes',{})['cursor']
    k.source_visible=lambda a:False
    assert k.handle('obj_links',{'addr':event})['links']==[]
    with pytest.raises(LookupError,match='not_found'):k.handle('obj_links',{'addr':source})
    feed=k.handle('obj_changes',{'since':cursor})
    assert any(c['id']==saved['id'] and c.get('deleted') for c in feed['changes'])
    assert source not in json.dumps(feed)
    assert source not in json.dumps(k.handle('obj_changes',{}))

@pytest.mark.parametrize('qualified',[False,True])
def test_relay_reads_recheck_sources_and_invalidate_projection(keeper, monkeypatch, qualified):
    monkeypatch.setenv('AIWB_SITE_URL', 'https://home.example')
    import sys,time
    from unittest.mock import Mock
    sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'home-relay/home'))
    import relayd
    from calapi import handle_line
    k=keeper;event=card(k)['addr'];k.source_visible=lambda a:True;saved=link(k,CHAT+'/msg/9')
    chat_query=CHAT.replace('test/','test@HOME.example/') if qualified else CHAT
    api=CalApi(k.store,ACCOUNT,env='test')
    handler=Mock(page_actions=['obj_links','obj_changes'],outward_actions={})
    handler.call.side_effect=lambda req:dict(handle_line(api,True,json.dumps(dict(req,op='call'))),ct='')
    class Keys:
        def __init__(self,req):self.req=req
        def open(self,*a):return 'public',self.req
        def seal(self,*a):return a[-1]
    def read(action,args,allowed):
        req={'ts':1000,'action':action,'args':args,'_source_verified':{'env':'test','addrs':[CHAT]}}
        return relayd.answer(Keys(req),{'calendar':handler},'test',{'module':'calendar','id':'id'},now=1,core_check=lambda a:allowed)
    assert read('obj_links',{'addr':event},True)['result']['links']
    assert len(read('obj_links',{'addr':chat_query},True)['result']['links']) == 1
    cursor=read('obj_changes',{},True)['result']['cursor']
    assert read('obj_links',{'addr':event},False)['result']['links']==[]
    feed=read('obj_changes',{'since':cursor},False)['result']
    assert any(c['id']==saved['id'] and c.get('deleted') for c in feed['changes'])
    assert CHAT not in json.dumps(feed)
    assert read('obj_links',{'addr':chat_query},False)['error']=='not_found'


def test_remote_source_and_own_installation(keeper, monkeypatch):
    monkeypatch.setenv('AIWB_SITE_URL', 'https://home.example')
    k = keeper
    c = card(k)
    assert k.get(c['addr'].replace('test/', 'test@HOME.example/'))['addr'] == c['addr']
    distant = 'aiwb://peer@other.example/files/file/REMOTE'
    k.source_visible = lambda _: (_ for _ in ()).throw(AssertionError('remote lookup'))
    assert k.get(distant)['status'] == 'remote'
    saved = link(k, distant)
    assert saved['from'] == distant
    assert k.links({'addr': c['addr']})['links'][0]['from'] == distant
