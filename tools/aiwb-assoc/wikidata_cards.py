# SPDX-License-Identifier: AGPL-3.0-or-later
"""Enrich external cards from explicit Wikidata same-as references. Never publishes.
Uses aiwb-assoc's HTTP transport, contact User-Agent and aliases-ENV.json cache.
"""
import argparse
import copy
import importlib.util
import json
import re
from pathlib import Path
from urllib.parse import quote

LANGS = ('ru', 'en', 'uk', 'nl')
QID = re.compile(r'(?:wikidata:|https://www\.wikidata\.org/(?:wiki|entity)/)?(Q[1-9][0-9]*)\Z')


def qid(value):
    match = QID.fullmatch(value) if isinstance(value, str) else None
    return match[1] if match else None


def references(card):
    values = [link.get('to') for link in card.get('links', [])
              if isinstance(link, dict) and link.get('type') == 'same-as'
              and link.get('state') not in ('rejected','deleted') and not link.get('deleted')]
    if card.get('kind') == 'concept': values.append(card.get('wikidata'))
    return sorted({q for value in values if (q := qid(value))})


def external_card(q, entity):
    def value(x): return x.get('value', '') if isinstance(x, dict) and isinstance(x.get('value'), str) else ''
    labels = {lang: value(entity.get('labels', {}).get(lang))[:1000] for lang in LANGS}
    descriptions = {lang: value(entity.get('descriptions', {}).get(lang))[:2000] for lang in LANGS}
    aliases = {lang: [value(x)[:1000] for x in entity.get('aliases', {}).get(lang, [])[:100] if value(x)] for lang in LANGS}
    return {'externalId':'wikidata:'+q, 'kind':'external', 'labels':labels, 'descriptions':descriptions,
            'aliases':aliases, 'tainted':True, 'untrusted':True,
            'prov':{'provider':'wikidata','revision':entity.get('lastrevid')}}


class FetchError(RuntimeError):
    """The provider did not return a complete usable batch."""


def enrich(cards, cache, fetch, refresh=False):
    """Automatic import on explicit references only; no identity guessing or merging.
    Existing wd_terms remains compatible with associative search. No private text
    or local aiwb address is sent: the HTTP request consists only of public Q-ids.
    """
    original = cache
    cache = copy.deepcopy(cache)
    # This file is also consumed by aliases build, including after an empty import.
    for key in ('model','wd_search','wd_pick','wd_terms','wd_cards'):
        if not isinstance(cache.get(key), dict): cache[key] = {}
    wanted = sorted({q for card in cards for q in references(card)})
    known = cache.setdefault('wd_cards', {})
    missing = [q for q in wanted if refresh or q not in known]
    for pos in range(0, len(missing), 50):
        batch = missing[pos:pos+50]
        try:
            data = fetch({'action':'wbgetentities', 'ids':'|'.join(batch),
                          'props':'labels|descriptions|aliases', 'languages':'|'.join(LANGS), 'maxlag':5})
        except Exception as exc:
            raise FetchError('wikidata_fetch_failed') from exc
        entities = data.get('entities') if isinstance(data, dict) and not data.get('error') else None
        if not isinstance(entities, dict) or any(not isinstance(entities.get(q), dict) for q in batch):
            raise FetchError('wikidata_fetch_failed')
        for q in batch:
            entity = entities[q]
            if 'missing' in entity:
                known.pop(q, None)
                cache['wd_terms'].pop(q, None)
                continue
            known[q] = external_card(q, entity)
            terms = list(known[q]['labels'].values()) + [v for a in known[q]['aliases'].values() for v in a]
            cache.setdefault('wd_terms', {})[q] = sorted({t for t in terms if 2 <= len(t) <= 60 and len(t.split()) <= 4})
    original.clear()
    original.update(cache)
    return [dict(card, externalObjects=[known[q] for q in references(card) if q in known]) for card in cards]


def prepared_edit(identifier, lang, field, text):
    """Return a reviewable QuickStatements line and human edit link; no HTTP."""
    q = qid(identifier)
    if not q or lang not in LANGS or field not in ('label','description','alias'):
        raise ValueError('invalid_edit')
    if not isinstance(text, str) or not text or len(text)>1000 or any(c in text for c in '\r\n\t|'):
        raise ValueError('invalid_edit_text')
    # QuickStatements quoted text has no reliable escape for embedded quotes.
    if '"' in text or '\\' in text: raise ValueError('invalid_edit_text')
    code = {'label':'L','description':'D','alias':'A'}[field]+lang
    return {'status':'prepared_not_published', 'quickStatements':f'{q}\t{code}\t"{text}"',
            'editUrl':'https://www.wikidata.org/wiki/'+quote(q)+'#'+quote('languages')}


def load_assoc():
    spec = importlib.util.spec_from_file_location('assoc', Path(__file__).with_name('aiwb-assoc.py'))
    assoc = importlib.util.module_from_spec(spec); spec.loader.exec_module(assoc)
    return assoc


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest='cmd', required=True)
    sync = sub.add_parser('sync', help='Enrich a local keeper card export; suitable for its scheduled import')
    sync.add_argument('--input', type=Path, required=True)
    sync.add_argument('--output', type=Path, required=True)
    sync.add_argument('--env', required=True)
    sync.add_argument('--refresh', action='store_true')
    edit = sub.add_parser('prepare-edit')
    edit.add_argument('qid'); edit.add_argument('lang', choices=LANGS)
    edit.add_argument('field', choices=('label','description','alias')); edit.add_argument('text')
    a = p.parse_args(argv)
    if a.cmd == 'prepare-edit':
        print(json.dumps(prepared_edit(a.qid,a.lang,a.field,a.text),ensure_ascii=False))
        return
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,39}', a.env): p.error('invalid environment')
    assoc = load_assoc()
    cache_path = assoc.STATE / ('aliases-'+a.env+'.json')
    cache = json.loads(cache_path.read_text(encoding='utf-8')) if cache_path.exists() else {}
    cards = json.loads(a.input.read_text(encoding='utf-8-sig'))
    if not isinstance(cards,list) or any(not isinstance(c,dict) for c in cards): p.error('expected card array')
    try:
        result = enrich(cards,cache,assoc.wikidata,refresh=a.refresh)
    except FetchError:
        print(json.dumps({'status':'fetch_failed','cachePreserved':True,'outputPreserved':True,'published':False}))
        return 1
    assoc.save_json(cache_path,cache)
    a.output.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'status':'ok','cards':len(result),'externalCards':len(cache.get('wd_cards',{})), 'published':False}))


if __name__ == '__main__': raise SystemExit(main())
