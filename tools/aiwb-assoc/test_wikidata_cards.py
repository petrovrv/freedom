"""Recorded API-shaped responses; network is forbidden in this suite."""
import json
from pathlib import Path
import pytest
from wikidata_cards import enrich, prepared_edit


def test_recorded_roundtrip_and_cache():
    response=json.loads((Path(__file__).parent/'fixtures/wikidata-Q42.json').read_text(encoding='utf-8'))
    calls=[]
    def fetch(args):
        calls.append(args)
        return response
    card={'addr':'aiwb://test/co/concept/1','kind':'concept','links':[{'type':'same-as','to':'wikidata:Q42'}]}
    cache={'wd_terms':{'Q1':['old']}, 'wd_search':{'keep':[]}}
    result=enrich([card],cache,fetch)
    external=result[0]['externalObjects'][0]
    assert external['labels']['ru']=='Дуглас Адамс'
    assert external['descriptions']['en']==response['entities']['Q42']['descriptions']['en']['value']
    assert 'Адамс, Дуглас' in external['aliases']['ru'] and external['tainted']
    assert set(external['labels'])=={'ru','en','uk','nl'}
    assert result[0]['addr']==card['addr'] and cache['wd_terms']['Q1']==['old']
    assert calls[0]['ids']=='Q42' and 'aiwb://' not in str(calls)
    assert enrich([card],cache,lambda _:pytest.fail('cache miss'))==result


def test_missing_foreign_invalid_and_concept():
    assert enrich([{'links':[{'type':'same-as','to':'Q42;DROP'},{'type':'related','to':'Q1'}]}],{},lambda _:pytest.fail('network'))[0]['externalObjects']==[]
    calls=[]
    assert enrich([{'kind':'concept','wikidata':'Q42'}],{},lambda p:calls.append(p) or {'entities':{'Q42':{'missing':''}}})[0]['externalObjects']==[]
    assert calls


def test_human_edit_only():
    result=prepared_edit('Q42','en','alias','Douglas Noel Adams')
    assert result['status']=='prepared_not_published'
    assert result['quickStatements']=='Q42\tAen\t"Douglas Noel Adams"'
    for text in ['x\nQ1\tLen\tbad','x|Q1','"bad"']:
        with pytest.raises(ValueError): prepared_edit('Q42','en','label',text)


def test_fresh_cache_is_compatible_with_alias_builder():
    cache={}
    assert enrich([],cache,lambda _:pytest.fail('network'))==[]
    assert all(isinstance(cache[key],dict) for key in ('model','wd_search','wd_pick','wd_terms','wd_cards'))


@pytest.mark.parametrize('reply', [{}, {'error':{'code':'maxlag'}}, {'entities':{}}])
def test_failed_refresh_preserves_cache_and_output(tmp_path,monkeypatch,capsys,reply):
    import wikidata_cards as module
    from types import SimpleNamespace
    cache_path=tmp_path/'aliases-test.json'
    old={'wd_cards':{'Q42':{'externalId':'wikidata:Q42','labels':{'en':'Old'}}},'wd_terms':{'Q42':['Old']}}
    cache_path.write_text(json.dumps(old),encoding='utf-8')
    source=tmp_path/'input.json';source.write_text(json.dumps([{'kind':'concept','wikidata':'Q42'}]),encoding='utf-8')
    output=tmp_path/'output.json';output.write_text('previous output',encoding='utf-8')
    before=cache_path.read_bytes()
    assoc=SimpleNamespace(STATE=tmp_path,wikidata=lambda args:reply,save_json=lambda *args:pytest.fail('must not save on failure'))
    monkeypatch.setattr(module,'load_assoc',lambda:assoc)
    assert module.main(['sync','--input',str(source),'--output',str(output),'--env','test','--refresh'])==1
    assert json.loads(capsys.readouterr().out)['status']=='fetch_failed'
    assert cache_path.read_bytes()==before and output.read_text()=='previous output'
    assert old['wd_cards']['Q42']['labels']['en']=='Old'


def test_refresh_commits_only_after_all_batches_succeed():
    import copy
    from wikidata_cards import FetchError
    cards=[{'kind':'concept','wikidata':'Q'+str(i)} for i in range(1,52)]
    cache={'wd_cards':{'Q1':{'labels':{'en':'Old'}}},'wd_terms':{'Q1':['Old']}}
    before=copy.deepcopy(cache);calls=[]
    def fetch(args):
        calls.append(args)
        if len(calls)==2: raise OSError('synthetic offline')
        return {'entities':{q:{'labels':{'en':{'value':'New'}}} for q in args['ids'].split('|')}}
    with pytest.raises(FetchError): enrich(cards,cache,fetch,refresh=True)
    assert len(calls)==2 and cache==before
    response=json.loads((Path(__file__).parent/'fixtures/wikidata-Q42.json').read_text(encoding='utf-8'))
    result=enrich([{'kind':'concept','wikidata':'Q42'}],cache,lambda _:response,refresh=True)
    assert result[0]['externalObjects'][0]['labels']['ru']==response['entities']['Q42']['labels']['ru']['value']
    assert cache['wd_cards']['Q1']==before['wd_cards']['Q1']
