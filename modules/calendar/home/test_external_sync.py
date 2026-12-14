"""F16e: synthetic Google API only; no tokens, accounts or network."""
import json
import sqlite3
from pathlib import Path
import pytest
from aiwb_external import encode, decode, client_data, from_client_data
from calsyncmeta import write_event, synchronize
from providers.google import Google, event, FIELDS
from calstore import CalStore
from calobjects import CalendarObjects
from calcli import sync

CHAT='aiwb://test/co/chat/CHAT-20261205000000-TEST'
ADDR='aiwb://test/calendar/event/00000000000000000000000001'
ACCOUNT='test@example.org'


def test_codec_limits_validation_and_people():
    links=[{'addr':CHAT+'/msg/'+str(i+1),'type':'about','w':i, 'title':'DO NOT EXPORT'} for i in range(100)]
    props=encode(ADDR,links,'test')
    assert max(map(len,props.values()))<=1024
    assert json.loads(props['aiwb-links'])['truncated'] is True
    parsed=decode(props,'test')
    assert parsed['links'][0]['addr'].endswith('/100')
    assert 'DO NOT EXPORT' not in str(props)
    data=client_data(props,[{'key':'else','value':'keep'}])
    assert data[0]['value']=='keep' and from_client_data(data,'test')==parsed
    assert not decode(props,'other')['links']
    for bad in ['aiwb://other/co/chat/a','aiwb://test@foreign.invalid/co/chat/a','bad','aiwb://test/co/chat/%ZZ']:
        p={'aiwb-addr':ADDR,'aiwb-links':json.dumps({'v':1,'links':[[bad,'about','out']]})}
        assert not decode(p,'test')['links']
    assert decode({'aiwb-addr':ADDR,'aiwb-links':'[]'},'test')['links']==[]


class Fake:
    def __init__(self, conflict=False, role='owner', editable=True):
        self.calls=[]; self.conflict=conflict; self.role=role; self.editable=editable
    def request(self, method,url,headers,body=None):
        self.calls.append((method,url,headers,json.loads(body) if body else None))
        if '/users/me/calendarList/' in url: return 200,{'accessRole':self.role}
        if method=='GET':
            return 200,{'id':'event','etag':'"new"' if self.conflict==2 else '"old"',
                'organizer':{'self':self.editable}, 'extendedProperties':{'private':{'other':'keep'},'shared':{'x':'y'}}}
        if self.conflict is True:
            self.conflict=2
            return 412,{}
        return 200,{}


def test_412_recalculates_with_fresh_etag_only_service_fields():
    fake=Fake(conflict=True); count=[]
    def calculate(fresh):
        count.append(1)
        return encode(ADDR,[{'addr':CHAT,'type':'about'}],'test')
    assert write_event(Google(lambda:'fake',request=fake.request),'c','e',calculate)['status']=='written'
    writes=[c for c in fake.calls if c[0]=='PATCH']
    assert len(count)==2 and len(writes)==2
    assert [w[2]['If-Match'] for w in writes]==['"old"','"new"']
    assert set(writes[1][3])=={'extendedProperties'}
    assert set(writes[1][3]['extendedProperties']['private'])=={'aiwb-addr','aiwb-links'}


@pytest.mark.parametrize('role,editable',[('reader',True),('owner',False),('freeBusyReader',True)])
def test_read_only_no_patch(role,editable):
    fake=Fake(role=role,editable=editable)
    assert write_event(Google(lambda:'fake',request=fake.request),'c','e',lambda fresh:encode(ADDR,[],'test'))['status']=='read_only'
    assert not any(c[0]=='PATCH' for c in fake.calls)


def store(tmp_path):
    s=CalStore(tmp_path)
    s.put_calendars('google',ACCOUNT,[{'id':'c','role':'owner'}])
    s.apply('google',ACCOUNT,'c',[{'id':'e','summary':'Visible title','status':'confirmed','private_properties':encode(ADDR,[{'addr':CHAT,'type':'about','dir':'in'}],'test')}],'s')
    return s


def test_roundtrip_import_default_off_consent_and_stone(tmp_path):
    s=store(tmp_path)
    def forbidden(): pytest.fail('write factory called while off')
    result=synchronize(s,ACCOUNT,'test',forbidden)
    assert result['status']=='off' and result['imported']==2
    k=CalendarObjects(s,'test',ACCOUNT,lambda a:True)
    obj=k.resolve({'key':'google|'+ACCOUNT+'|c|e'})
    links=k.links({'addr':obj['addr']})['links']
    assert all(l['by']=='module:calendar' and l['state']=='proposed' for l in links)
    assert decode(k.export_metadata(obj['addr']),'test')['links']
    assert synchronize(s,ACCOUNT,'test',forbidden)['imported']==0
    with s.db: s.set_meta('metadata_writeback','1')
    def no_consent(): raise PermissionError('calendar.write missing')
    assert synchronize(s,ACCOUNT,'test',no_consent)['status']=='reconnect_required'
    s.apply('google',ACCOUNT,'c',[{'id':'e','status':'cancelled'}],'s2')
    k.refresh()
    stone=k.get(obj['addr'])
    assert stone['state']=='tombstone' and stone['fn']=='Visible title' and stone['died']
    assert 'start' not in stone
    incoming=k.links({'addr':CHAT})['links']
    assert len(incoming)==1 and incoming[0]['to']==obj['addr']
    assert not k.db.execute("SELECT 1 FROM calendar_obj_links WHERE target=? AND direction='out' AND deleted=0",(obj['addr'],)).fetchone()
    s.apply('google',ACCOUNT,'c',[{'id':'e','status':'confirmed','summary':'restored'}],'s3')
    k.refresh()
    assert k.resolve({'key':'google|'+ACCOUNT+'|c|e'})['addr']!=obj['addr']
    assert k.get(obj['addr'])['state']=='tombstone'
    s.db.close()


def test_provider_fields_and_full_sync_keeps_running(tmp_path,monkeypatch):
    assert 'extendedProperties' in FIELDS
    raw={'id':'e','extendedProperties':{'private':encode(ADDR,[],'test')}}
    assert event(raw)['private_properties']==raw['extendedProperties']['private']
    s=CalStore(tmp_path)
    with s.db: s.set_meta('metadata_writeback','1')
    monkeypatch.setenv('AIWB_ENV','test')
    def request(method,url,headers,body=None):
        assert method=='GET'
        if 'calendarList' in url: return 200,{'items':[{'id':'c','accessRole':'owner'}]}
        return 200,{'items':[raw], 'nextSyncToken':'next'}
    def no_consent(): raise PermissionError('missing')
    result=sync(s,ACCOUNT,request=request,token=lambda:'fake',metadata_writer=no_consent)
    assert result['ok'] and result['metadata']['status']=='reconnect_required' and not result['failed']
    assert s.calendars()[0]['sync_token']=='next'
    s.db.close()


def test_shared_library_copy():
    home=Path(__file__).parent
    assert (home/'aiwb_external.py').read_bytes()==(home.parents[2]/'install/aiwb_external.py').read_bytes()


def test_unknown_outcome_never_replayed_and_acl_rechecked():
    fake=Fake()
    def request(method,url,headers,body=None):
        if method=='PATCH':
            fake.calls.append((method,url,headers,None))
            raise TimeoutError('ambiguous')
        return fake.request(method,url,headers,body)
    with pytest.raises(RuntimeError,match='write_outcome_unknown'):
        write_event(Google(lambda:'fake',request=request),'c','e',lambda fresh:encode(ADDR,[],'test'))
    assert sum(c[0]=='PATCH' for c in fake.calls)==1
    fake=Fake(conflict=True)
    def revoke(method,url,headers,body=None):
        if fake.conflict==2: fake.role='reader'
        return fake.request(method,url,headers,body)
    assert write_event(Google(lambda:'fake',request=revoke),'c','e',lambda fresh:encode(ADDR,[],'test'))['status']=='read_only'
    assert sum(c[0]=='PATCH' for c in fake.calls)==1


def test_import_off_and_rejected_stays_rejected(tmp_path):
    s=store(tmp_path)
    with s.db: s.set_meta('metadata_import','0')
    assert synchronize(s,ACCOUNT,'test')['imported']==0
    with s.db: s.set_meta('metadata_import','1')
    assert synchronize(s,ACCOUNT,'test')['imported']==2
    with s.db: s.db.execute("UPDATE calendar_obj_links SET state='rejected'")
    assert synchronize(s,ACCOUNT,'test')['imported']==0
    assert all(r[0]=='rejected' for r in s.db.execute('SELECT state FROM calendar_obj_links'))
    s.db.close()


@pytest.mark.parametrize('import_on',[True,False])
def test_concurrent_remote_link_survives_412(tmp_path,import_on):
    s=store(tmp_path)
    synchronize(s,ACCOUNT,'test')
    k=CalendarObjects(s,'test',ACCOUNT)
    addr=k.resolve({'key':'google|'+ACCOUNT+'|c|e'})['addr']
    remote=CHAT+'/msg/77'
    fake=Fake(conflict=True)
    def request(method,url,headers,body=None):
        status,data=fake.request(method,url,headers,body)
        if method=='GET' and '/events/' in url and fake.conflict==2:
            data['extendedProperties']['private']=encode(addr,[{'addr':remote,'type':'about'}],'test')
        return status,data
    with s.db:
        s.set_meta('metadata_writeback','1')
        s.set_meta('metadata_import','1' if import_on else '0')
    result=synchronize(s,ACCOUNT,'test',lambda:Google(lambda:'fake',request=request))
    assert result['written']==1
    patches=[c[3] for c in fake.calls if c[0]=='PATCH']
    assert remote in patches[-1]['extendedProperties']['private']['aiwb-links']
    assert bool(s.db.execute('SELECT 1 FROM calendar_obj_links WHERE source=?',(remote,)).fetchone())==import_on
    s.db.close()


@pytest.mark.parametrize('revocation',['gone','access_blocked','role','auth'])
def test_stone_feed_revocation_and_restoration(tmp_path,revocation):
    s=store(tmp_path); synchronize(s,ACCOUNT,'test')
    k=CalendarObjects(s,'test',ACCOUNT)
    addr=k.resolve({'key':'google|'+ACCOUNT+'|c|e'})['addr']
    s.apply('google',ACCOUNT,'c',[{'id':'e','status':'cancelled'}],'cancel')
    cursor=k.handle('obj_changes',{})['cursor']
    with s.db:
        if revocation=='auth': s.set_meta('auth_error','denied')
        elif revocation=='role': s.db.execute("UPDATE calendars SET role='freeBusyReader'")
        else: s.db.execute('UPDATE calendars SET '+revocation+'=1')
    hidden=k.handle('obj_changes',{'since':cursor})
    assert any(r.get('deleted') and r.get('addr')==addr for r in hidden['changes'])
    with pytest.raises(LookupError): k.get(addr)
    with s.db:
        s.set_meta('auth_error','')
        s.db.execute("UPDATE calendars SET gone=0,access_blocked=0,role='owner'")
    restored=k.handle('obj_changes',{'since':hidden['cursor']})
    assert any(r.get('card',{}).get('addr')==addr and r['card']['state']=='tombstone' for r in restored['changes'])
    s.db.close()


def test_local_event_copy_link_uses_real_keeper_acl(tmp_path):
    s=store(tmp_path); synchronize(s,ACCOUNT,'test')
    k=CalendarObjects(s,'test',ACCOUNT)
    original=k.resolve({'key':'google|'+ACCOUNT+'|c|e'})['addr']
    s.apply('google',ACCOUNT,'c',[{'id':'copy','status':'confirmed','private_properties':encode(original,[],'test')}],'copy')
    synchronize(s,ACCOUNT,'test')
    copied=k.resolve({'key':'google|'+ACCOUNT+'|c|copy'})['addr']
    assert any(l['type']=='copy-of' and l['to']==original for l in k.handle('obj_links',{'addr':copied})['links'])
    s.apply('google',ACCOUNT,'c',[{'id':'e','status':'cancelled'}],'cancel')
    kept=k.handle('obj_links',{'addr':copied})['links']
    assert any(l['type']=='copy-of' and l['to']==original for l in kept)
    assert k.get(original)['state']=='tombstone'
    with s.db: s.db.execute('UPDATE calendars SET gone=1')
    k.refresh()
    with pytest.raises(LookupError): k.links({'addr':copied})
    s.db.close()


@pytest.mark.parametrize('legacy_metadata', [False, True])
def test_direction_migration_preserves_rows_and_is_repeatable(tmp_path, legacy_metadata):
    s=store(tmp_path)
    with s.db:
        s.db.execute("CREATE TABLE calendar_obj_links (id TEXT PRIMARY KEY, source TEXT NOT NULL, target TEXT NOT NULL, type TEXT NOT NULL, base TEXT NOT NULL, state TEXT NOT NULL, rev INTEGER NOT NULL, deleted INTEGER NOT NULL, at TEXT NOT NULL, UNIQUE(source,target,type))")
        if legacy_metadata:
            s.db.execute("ALTER TABLE calendar_obj_links ADD COLUMN actor TEXT NOT NULL DEFAULT 'person'")
            s.db.execute("ALTER TABLE calendar_obj_links ADD COLUMN direction TEXT NOT NULL DEFAULT 'in'")
        s.db.execute('ALTER TABLE calendar_obj_links ADD COLUMN w REAL NOT NULL DEFAULT 0.75')
        s.db.execute('CREATE INDEX legacy_link_state ON calendar_obj_links(state)')
        s.db.execute("INSERT INTO calendar_obj_links(id,source,target,type,base,state,rev,deleted,at) VALUES('legacy',?,?, 'about','related','rejected',7,1,'original')", (CHAT,ADDR))
        if legacy_metadata:
            s.db.execute("UPDATE calendar_obj_links SET actor='module:calendar',direction='out'")
    for _ in range(2):
        CalendarObjects(s,'test',ACCOUNT)
        row=dict(s.db.execute("SELECT * FROM calendar_obj_links WHERE id='legacy'").fetchone())
        assert row == dict(id='legacy',source=CHAT,target=ADDR,type='about',base='related',state='rejected',rev=7,deleted=1,at='original',
                          actor='module:calendar' if legacy_metadata else 'person',direction='out' if legacy_metadata else 'in',w=.75)
        assert s.db.execute("SELECT 1 FROM sqlite_master WHERE name='legacy_link_state'").fetchone()
    with s.db:
        s.db.execute("INSERT INTO calendar_obj_links(id,source,target,type,base,state,rev,deleted,at,direction) VALUES('opposite',?,?,'about','related','proposed',1,0,'new',?)",(CHAT,ADDR,'in' if legacy_metadata else 'out'))
    with pytest.raises(sqlite3.IntegrityError,match='UNIQUE constraint failed'):
        with s.db:
            s.db.execute("INSERT INTO calendar_obj_links SELECT 'duplicate',source,target,type,base,state,rev,deleted,at"+
                         (",actor,direction,w" if legacy_metadata else ",w,actor,direction")+" FROM calendar_obj_links WHERE id='legacy'")
    assert s.db.execute('SELECT COUNT(*) FROM calendar_obj_links').fetchone()[0]==2
    s.db.close()


def test_google_metadata_preserves_opposite_directions_on_import_export(tmp_path):
    s=store(tmp_path);k=CalendarObjects(s,'test',ACCOUNT,lambda a:a==CHAT);k.refresh()
    addr=k.resolve({'key':'google|'+ACCOUNT+'|c|e'})['addr']
    both=[{'addr':CHAT,'type':'about','dir':d} for d in ('in','out')]
    properties=encode(addr,both,'test')
    s.apply('google',ACCOUNT,'c',[{'id':'e','status':'confirmed','private_properties':properties}],'both')
    assert k.import_metadata()==2
    assert k.import_metadata()==0
    rows=s.db.execute('SELECT * FROM calendar_obj_links WHERE target=?',(addr,)).fetchall()
    assert {r['direction'] for r in rows}=={'in','out'}
    assert all(r['state']=='proposed' and not r['deleted'] for r in rows)
    assert len(k.links({'addr':CHAT})['links'])==2
    exported=decode(k.export_metadata(addr),'test')['links']
    assert {r['dir'] for r in exported}=={'in','out'} and len(exported)==2
    # An existing decision for one direction must not suppress the other direction
    # supplied by a fresh provider snapshot during write-back recalculation.
    with s.db:
        s.db.execute("DELETE FROM calendar_obj_links WHERE target=? AND direction='out'",(addr,))
        s.db.execute("UPDATE calendar_obj_links SET state='rejected' WHERE target=?",(addr,))
    assert decode(k.export_metadata(addr,both),'test')['links']==[both[1]]
    s.db.close()


@pytest.mark.parametrize('direction', ['in', 'out'])
@pytest.mark.parametrize('import_on', [True, False])
def test_event_links_export_both_owned_ends(tmp_path, direction, import_on):
    s=store(tmp_path)
    s.apply('google',ACCOUNT,'c',[{'id':'second','status':'confirmed'}],'second')
    k=CalendarObjects(s,'test',ACCOUNT); k.refresh()
    first=k.resolve({'key':'google|'+ACCOUNT+'|c|e'})['addr']
    second=k.resolve({'key':'google|'+ACCOUNT+'|c|second'})['addr']
    k.import_properties(first,encode(first,[{'addr':second,'type':'about','dir':direction}],'test'))
    opposite='out' if direction=='in' else 'in'
    assert {'addr':second,'type':'about','dir':direction} in decode(k.export_metadata(first),'test')['links']
    assert {'addr':first,'type':'about','dir':opposite} in decode(k.export_metadata(second),'test')['links']
    with s.db:
        s.set_meta('metadata_import','1' if import_on else '0')
        s.set_meta('metadata_writeback','1')
    fake=Fake()
    result=synchronize(s,ACCOUNT,'test',lambda:Google(lambda:'fake',request=fake.request))
    assert result['status']=='ok' and result['written']==2
    patches={decode(c[3]['extendedProperties']['private'],'test')['addr']:
             decode(c[3]['extendedProperties']['private'],'test')['links'] for c in fake.calls if c[0]=='PATCH'}
    assert {'addr':second,'type':'about','dir':direction} in patches[first]
    assert {'addr':first,'type':'about','dir':opposite} in patches[second]
    # Decisions apply at either endpoint, including concurrent remote metadata.
    with s.db: s.db.execute("UPDATE calendar_obj_links SET state='rejected' WHERE source=?",(second,))
    extra=[{'addr':first,'type':'about','dir':opposite}]
    assert extra[0] not in decode(k.export_metadata(second,extra),'test')['links']
    assert k.import_properties(second,encode(second,extra,'test'))==0
    assert extra[0] not in decode(k.export_metadata(second),'test')['links']
    s.db.close()
