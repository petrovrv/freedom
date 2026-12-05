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
    with pytest.raises(LookupError):k.handle('obj_get',{'addr':c['addr']})
    assert not k.handle('obj_links',{'addr':CHAT})['links']
    changes=k.handle('obj_changes',{'since':cursor})['changes']
    assert {r['kind'] for r in changes}=={'object','link'}
    assert all(r.get('deleted') and 'card' not in r and 'link' not in r for r in changes)


def test_binding_wrong_account_env_and_unknown_addr(keeper):
    k=keeper
    for env,account in [('other',ACCOUNT),('test','other@example.org'),('',ACCOUNT)]:
        with pytest.raises(LookupError):CalendarObjects(k.store,env,account)
    for source in [CHAT.replace('test/','other/'),THREAD.replace(THREAD.split('/')[-1].split('.')[0],'0'*12),'https://example.org','aiwb://test@other/co/chat/x']:
        with pytest.raises(ValueError):link(k,source)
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
