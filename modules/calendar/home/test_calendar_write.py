# SPDX-License-Identifier: AGPL-3.0-or-later
import copy
import json
from urllib.parse import urlparse, parse_qs
import pytest
from calapi import CalApi
from calstore import CalStore
from calwrite import change, editable, validate_body
from providers.google import Google, event

ACCOUNT='me@example.org'
RAW={'id':'one','etag':'"1"','summary':'Review','status':'confirmed',
     'start':{'dateTime':'2026-12-01T10:00:00Z'},'end':{'dateTime':'2026-12-01T11:00:00Z'},
     'attendees':[{'email':ACCOUNT,'self':True,'responseStatus':'needsAction'}, {'email':'other@example.org','responseStatus':'accepted'}]}

class Provider:
    def __init__(self): self.raw=copy.deepcopy(RAW);self.writes=[];self.instances=[]
    def get(self,path,**params):
        if path.endswith('/instances'):return {'items':self.instances}
        return copy.deepcopy(self.raw)
    def change(self,method,path,body=None,etag=None,**params):
        self.writes.append((method,path,copy.deepcopy(body),etag,params))
        return dict(self.raw,**(body or {}),etag='"2"')

@pytest.fixture
def api(tmp_path):
    store=CalStore(tmp_path)
    store.put_calendars('google',ACCOUNT,[{'id':ACCOUNT,'role':'owner','tz':'Europe/Brussels'}, {'id':'dest','role':'writer'},{'id':'readonly','role':'reader'}])
    store.apply('google',ACCOUNT,ACCOUNT,[event(RAW)],'token')
    p=Provider(); a=CalApi(store,ACCOUNT,lambda:p,lambda:p);a.fake=p
    return a

def args(**kw):
    return dict(operation='update',calendar_id=ACCOUNT,snapshot=json.dumps(RAW),changes='{"summary":"Changed"}',send_updates='none',**kw)

def test_update_conditional_and_cache(api):
    out=change(api,args())
    assert out['saved']
    method,path,body,etag,q=api.fake.writes[0]
    assert method=='PATCH' and etag=='"1"' and q['sendUpdates']=='none'
    row=api.store.event('google|'+ACCOUNT+'|'+ACCOUNT+'|one')
    assert row['summary']=='Changed'
    assert api.store.calendars()[0]['sync_token']=='token'

def test_stale_or_forged_snapshot_refused(api):
    api.fake.raw['summary']='changed elsewhere'
    with pytest.raises(ValueError,match='event_changed_reload'): change(api,args())
    assert not api.fake.writes

@pytest.mark.parametrize('notify',['all','externalOnly','none'])
def test_delete_notification(api,notify):
    a=args();a.update(operation='delete',changes='{}',send_updates=notify)
    assert change(api,a)['saved']
    assert api.fake.writes[0][0]=='DELETE' and api.fake.writes[0][4]['sendUpdates']==notify
    assert api.store.event('google|'+ACCOUNT+'|'+ACCOUNT+'|one')['status']=='cancelled'

def test_missing_notification_or_permission(api):
    a=args();a.pop('send_updates')
    with pytest.raises(ValueError,match='notification'):change(api,a)
    a=args();a['calendar_id']='readonly'
    with pytest.raises(ValueError,match='read_only'):change(api,a)
    assert not api.fake.writes

def test_rsvp_preserves_other_attendees(api):
    a=args();a.update(operation='respond',changes='{}',response='declined')
    change(api,a)
    sent=api.fake.writes[0][2]['attendees']
    assert sent[0]['responseStatus']=='declined' and sent[1]==RAW['attendees'][1]

def test_move(api):
    a=args();a.update(operation='move',changes='{}',destination='dest')
    change(api,a)
    assert api.fake.writes[0][4]['destination']=='dest'
    assert api.store.event('google|'+ACCOUNT+'|dest|one')
    assert api.store.event('google|'+ACCOUNT+'|'+ACCOUNT+'|one')['status']=='cancelled'

def test_create_all_day(api):
    a=args();a.update(operation='create',snapshot='{}',changes=json.dumps({'summary':'Day','start':{'date':'2026-12-01'},'end':{'date':'2026-12-02'}}))
    change(api,a)
    body=api.fake.writes[0][2]
    assert len(body['id'])==32 and body['start']=={'date':'2026-12-01'}

@pytest.mark.parametrize('body',[{'start':{'date':'2026-12-01'}}, {'start':{'date':'2026-12-02'},'end':{'date':'2026-12-01'}}, {'start':{'dateTime':'2026-12-01T09:00:00'},'end':{'dateTime':'2026-12-01T10:00:00'}}, {'id':'injected'}])
def test_bad_body(body):
    with pytest.raises(ValueError):validate_body(body)

def test_instance_and_series_resolution(api):
    master=dict(RAW,id='series',recurrence=['RRULE:FREQ=DAILY'])
    api.store.apply('google',ACCOUNT,ACCOUNT,[event(master)],'token')
    occurrence=dict(RAW,id='actual-instance',originalStartTime={'dateTime':'2026-12-02T10:00:00Z'})
    api.fake.instances=[occurrence];api.fake.raw=occurrence
    key='google|'+ACCOUNT+'|'+ACCOUNT+'|series~2026-12-02T10:00:00Z'
    assert editable(api,{'key':key,'scope':'instance'})['event_id']=='actual-instance'
    api.fake.raw=master
    assert editable(api,{'key':key,'scope':'series'})['event_id']=='series'

def test_wire_headers_no_retry():
    calls=[]
    def request(method,url,headers,body):
        calls.append((method,url,headers,body));return 412,{}
    p=Google(lambda:'fake-token',request=request)
    with pytest.raises(ValueError,match='event_changed_reload'):
        p.change('PATCH','/x',{'summary':'x'},etag='"old"',sendUpdates='none')
    assert len(calls)==1 and calls[0][2]['If-Match']=='"old"'
    assert parse_qs(urlparse(calls[0][1]).query)['sendUpdates']==['none']

def test_ambiguous_network_never_retried():
    calls=[]
    def request(*args):calls.append(args);raise TimeoutError()
    p=Google(lambda:'fake-token',request=request)
    with pytest.raises(RuntimeError,match='outcome_unknown'):p.change('POST','/x',{})
    assert len(calls)==1

def test_cache_failure_is_saved(api,monkeypatch):
    def fail(*a,**k): raise OSError('disk')
    monkeypatch.setattr(api.store,'apply',fail)
    result=change(api,args())
    assert result['saved'] and result['warning']


def test_all_day_occurrence_delete_keeps_series(api):
    master=dict(RAW,id='series-day',start={'date':'2027-05-10'},end={'date':'2027-05-11'},recurrence=['RRULE:FREQ=DAILY'])
    api.store.apply('google',ACCOUNT,ACCOUNT,[event(master)],'token')
    occurrence=dict(master,id='day-instance',recurringEventId='series-day',originalStartTime={'date':'2027-05-12'},start={'date':'2027-05-12'},end={'date':'2027-05-13'})
    occurrence.pop('recurrence')
    api.fake.instances=[occurrence];api.fake.raw=occurrence
    key='google|'+ACCOUNT+'|'+ACCOUNT+'|series-day~2027-05-12'
    meta=editable(api,{'key':key,'scope':'instance'})
    change(api,dict(operation='delete',calendar_id=ACCOUNT,snapshot=meta['snapshot'],changes='{}',send_updates='none'))
    assert api.fake.writes[0][1].endswith('/day-instance')
    assert api.store.event('google|'+ACCOUNT+'|'+ACCOUNT+'|series-day')['status']=='confirmed'
    assert api.store.event('google|'+ACCOUNT+'|'+ACCOUNT+'|day-instance')['status']=='cancelled'


def test_exception_series_uses_parent(api):
    exception=dict(RAW,id='exception',recurringEventId='parent',originalStartTime={'dateTime':'2026-12-01T10:00:00Z'})
    api.store.apply('google',ACCOUNT,ACCOUNT,[event(exception)],'token')
    key='google|'+ACCOUNT+'|'+ACCOUNT+'|exception'
    assert editable(api,{'key':key,'scope':'series'})['event_id']=='parent'
    assert editable(api,{'key':key,'scope':'instance'})['event_id']=='exception'
