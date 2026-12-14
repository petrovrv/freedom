// SPDX-License-Identifier: AGPL-3.0-or-later
// Page of the keeper files (ui/app.html + ui/app.js) against a synthetic coExt and HomeRelay: no backend, no home server.
// Install Playwright locally or set PLAYWRIGHT_MODULE to its file: URL (PLAYWRIGHT_CHANNEL=msedge for the system Edge).
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const root = new URL('../ui/', import.meta.url);
const html = await fs.readFile(new URL('app.html', root), 'utf8');
const browser = await chromium.launch({headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? {executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {}), ...(process.env.PLAYWRIGHT_CHANNEL ? {channel: process.env.PLAYWRIGHT_CHANNEL} : {})});
const errors = [];
const CHAT = 'aiwb://test/co/chat/CHAT-20261201000000-AB12';
const OBJ = n => 'aiwb://test/files/file/' + String(n).repeat(26);
const link = (n, extra) => ({id: 'lnk_' + String(n).repeat(26), from: OBJ(n), to: CHAT + '/msg/7', object: OBJ(n), type: 'files.used-in', state: 'proposed', by: 'module:files',
  at: '2026-12-01T10:00:00Z', title: 'Item <b>' + n + '</b>', ...extra});
const status = {objects: 2, events: 3, links: 2, links_by_state: {proposed: 2, confirmed: 0, rejected: 0}, last_event_utc: '2026-12-01T10:00:00Z',
  last_received_utc: '2026-12-01T10:05:00Z', errors: {bad_event: 2}};
async function open(plan) {
  const page = await browser.newPage({viewport: {width: 800, height: 900}, locale: 'en-GB'});
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(([answer, state, data]) => {
    window.calls = []; window.data = data;
    const answerFn = new Function('op', 'args', 'data', 'return (' + answer + ')(op, args, data)');
    window.coExt = {ready: Promise.resolve({theme: 'light'}), on(name, callback) { if(name==='context')window.contextCallback=callback; }, async call() { return state; }};
    window.HomeRelay = () => ({async call(op, args) {
      window.calls.push({op, args: JSON.parse(JSON.stringify(args))});
      const r = answerFn(op, args, window.data);
      if (r instanceof Error) throw r;
      return r;
    }});
  }, [String(plan.answer), plan.state || {paired: true, online: true, env: 'test', pub: 'mock'}, plan.data || {}]);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const f = url.searchParams.get('f');
    if (f === 'ui/app.css' || f === 'ui/app.js') return route.fulfill({body: await fs.readFile(new URL(f.slice(3), root)), contentType: f.endsWith('css') ? 'text/css' : 'text/javascript'});
    if (url.pathname.endsWith('.js') || f?.endsWith('.js')) return route.fulfill({body: '', contentType: 'text/javascript'});
    return route.fulfill({body: html, contentType: 'text/html'});
  });
  await page.goto('https://page.test/');
  return page;
}
try {
  // 1. state, recent objects, proposed links; text and never markup
  let page = await open({data: {status, links: [link(1), link(2)], recent: [{addr: OBJ(1), kind: 'files.file', title: 'Item <b>1</b>', state: 'live', last_seen: '2026-12-01T10:00:00Z', last_event: '2026-12-01T10:00:00Z', links: 1, proposed: 1},
                                        {addr: OBJ(2), kind: 'files.file', title: '', state: 'missing', last_seen: '2026-12-01T09:00:00Z', last_event: null, links: 0, proposed: 0}]},
    answer: (op, args, d) => {
      if (op === 'status') return d.status;
      if (op === 'recent') return {items: d.recent};
      if (op === 'proposed') return {items: d.links, more: false};
      if (op === 'link_follow') return {ok: true, raised: true};
      if (op === 'obj_get') return {fn: 'Opened item', state: 'live', descriptions: {items: []}, versions: []};
      if (op === 'link_decide') { d.links = d.links.filter(l => l.id !== args.id); return {id: args.id, state: args.state, rev: 2}; }
      return new Error('bad_request');
    }});
  await page.waitForSelector('#proposed .row');
  assert.deepEqual((await page.evaluate(() => calls)).map(c => c.op), ['status', 'recent', 'proposed']);
  assert.match(await page.textContent('#status'), /Объектов\s*2/);
  assert.match(await page.textContent('#status'), /предложено\s*2/);
  assert.match(await page.textContent('#status'), /bad_event × 2/);
  assert.equal(await page.locator('#recent .row').count(), 2);
  assert.match(await page.textContent('#recent'), /Item <b>1<\/b>/);        // text, never markup
  assert.equal(await page.locator('#recent b, #proposed b').count(), 0);
  assert.match(await page.textContent('#recent'), /\(без названия\)/);
  assert.match(await page.textContent('#recent'), /ждут решения: 1/);
  assert.match(await page.textContent('#proposed'), /чат CHAT-20261201000000-AB12 · сообщение 7/);
  assert.match(await page.textContent('#proposed'), /агент · files/);
  assert.equal(await page.locator('#proposed .actions button').count(), 6);

  // A read/prefetch above did not follow a link. The explicit open sends its id before reading the card.
  await page.locator('#proposed .row').first().getByRole('button', {name: 'Открыть объект', exact: true}).click();
  await page.waitForSelector('#description h3');
  assert.equal(await page.textContent('#description h3'), 'Opened item');
  assert.deepEqual((await page.evaluate(() => calls)).filter(c => ['link_follow', 'obj_get'].includes(c.op)),
    [{op: 'link_follow', args: {id: link(1).id}}, {op: 'obj_get', args: {addr: OBJ(1)}}]);

  // 2. Confirm: one call with the link id and the decision, the list is read again, the confirmed link has gone from it
  await page.locator('#proposed .row').first().locator('button', {hasText: 'Подтвердить'}).click();
  await page.waitForFunction(() => document.querySelectorAll('#proposed .row').length === 1);
  const calls = await page.evaluate(() => calls);
  assert.deepEqual(calls.filter(c => c.op === 'link_decide').map(c => c.args), [{id: link(1).id, state: 'confirmed'}]);
  assert.match(await page.textContent('#note'), /подтверждена/);
  assert.ok(calls.at(-1).op === 'proposed', 'refreshed after the decision');

  // 3. Reject
  await page.locator('#proposed .row').first().locator('button', {hasText: 'Отклонить'}).click();
  await page.waitForSelector('#proposed .empty');
  assert.deepEqual((await page.evaluate(() => calls)).filter(c => c.op === 'link_decide').map(c => c.args.state), ['confirmed', 'rejected']);
  assert.match(await page.textContent('#note'), /отклонена/);
  // the page asks the keeper for nothing else than its page actions: never an observe, never an agent write
  assert.ok((await page.evaluate(() => calls)).every(c => ['status', 'recent', 'proposed', 'link_decide', 'link_follow', 'obj_get'].includes(c.op)));
  await page.close();

  // 4. a link that is gone (not_found) is told so and the list is refreshed
  page = await open({data: {status, links: [link(3)]}, answer: (op, args, d) => {
    if (op === 'status') return d.status;
    if (op === 'recent') return {items: []};
    if (op === 'proposed') return {items: d.links, more: false};
    if (op === 'link_decide') { d.links = []; return new Error('not_found'); }
    return new Error('bad_request');
  }});
  await page.waitForSelector('#proposed .row');
  assert.match(await page.textContent('#recent'), /ещё не видел/);
  await page.locator('#proposed button', {hasText: 'Подтвердить'}).click();
  await page.waitForSelector('#proposed .empty');
  assert.match(await page.textContent('#note'), /Такой связи уже нет/);
  await page.close();

  // 5. not connected / offline: no keeper call at all
  page = await open({state: {paired: false, online: false}, answer: () => new Error('must not be called')});
  await page.waitForFunction(() => /не подключён/.test(document.getElementById('connection').textContent));
  assert.equal((await page.evaluate(() => calls)).length, 0);
  await page.close();
  page = await open({state: {paired: true, online: false, env: 'test', pub: 'mock'}, answer: () => new Error('must not be called')});
  await page.waitForFunction(() => /не отвечает/.test(document.getElementById('connection').textContent));
  assert.equal((await page.evaluate(() => calls)).length, 0);
  assert.equal(await page.locator('#connection button').count(), 1, 'a retry button');
  await page.close();

  // Policy is a deliberate page action; private selectors render as text, never markup.
  page = await open({data:{rules:[]}, answer:(op,args,d) => {
    if (op === 'status') return {exclusions:d.rules.length};
    if (op === 'recent' || op === 'proposed') return {items:[]};
    if (op === 'exclusion_list') return {items:d.rules};
    if (op === 'exclusion_set') { d.rules = [{id:'a'.repeat(64),kind:args.kind,selector:JSON.stringify([args.device,args.value])}]; return {ok:true}; }
    if (op === 'exclusion_remove') { d.rules=[]; return {ok:true}; }
    return new Error('bad_request');
  }});
  await page.waitForFunction(() => calls.some(c => c.op === 'proposed'));
  assert.equal((await page.evaluate(() => calls)).some(c => c.op.startsWith('exclusion_')), false);
  page.on('dialog', dialog => dialog.accept());
  await page.locator('#exclude-device').fill('pc-test');
  await page.locator('#exclude-value').fill('C:/Docs/<b>private</b>');
  await page.locator('#exclude-form button').click();
  await page.waitForSelector('#exclusions .row');
  assert.equal(await page.locator('#exclusions b').count(),0);
  assert.equal((await page.evaluate(() => calls)).filter(c => c.op === 'exclusion_set').length,1);
  await page.locator('#exclusions button').click();
  await page.waitForFunction(() => document.getElementById('exclusions').textContent === 'Исключений нет.');
  assert.equal((await page.evaluate(() => calls)).filter(c => c.op === 'exclusion_remove').length,1);
  await page.close();
  // Lost response: do not auto-repeat a write; the explicit list resolves uncertainty.
  page = await open({answer:(op,args,d) => {
    if (op === 'status') return {};
    if (op === 'recent' || op === 'proposed' || op === 'exclusion_list') return {items:[]};
    if (op === 'exclusion_set') return new Error('timeout');
    return new Error('bad_request');
  }});
  await page.waitForFunction(() => calls.some(c => c.op === 'proposed'));
  page.on('dialog', dialog => dialog.accept());
  await page.locator('#exclude-device').fill('pc-test');
  await page.locator('#exclude-value').fill('C:/Docs/<b>private</b>');
  await page.locator('#exclude-form button').click();
  await page.waitForFunction(() => /неизвестен/.test(document.getElementById('note').textContent));
  await page.waitForFunction(() => calls.some(c => c.op === 'exclusion_list'));
  assert.equal((await page.evaluate(() => calls)).filter(c => c.op === 'exclusion_set').length,1);
  await page.close();


  // Person descriptions: exact version/coverage, plain text, one explicit write, conflict and context reset.
  const card = {addr:OBJ(1),fn:'Private <img src=x>',state:'live',familiarity:{level:'read-fragment'},description_rev:1,
    enrichment:{paused:true,counts:{error:1},jobs:[{id:'q1',state:'error',attempts:1,error:'executor_error',retryable:true}],generated:[{text:'Generated <b>unsafe</b>',source:'extracted',source_event:'00000000000000000000000000000064',procedure:'summary.v1',executor:'synthetic',model:null,coverage:'fragment',fragment:{pages:[3,4]},version_key:'v1',freshness:'stale'}]},
    versions:[{key:'v2',current:true},{key:'v1',current:false}],
    descriptions:{items:[{rev:1,text:'Old <script>unsafe()</script>',version_key:'v1',effective_version_key:'v1',author:'person:test',at:'2026-12-01T10:00:00Z',coverage:'fragment',fragment:{pages:[3,4]},freshness:'stale',topics:[],language:'ru'}],more:false}};
  page = await open({data:{status,card,recent:[{addr:OBJ(1),kind:'card',title:'Private',state:'live'}]},answer:(op,args,d)=>{
    if(op==='status')return d.status;
    if(op==='recent')return {items:d.recent};
    if(op==='proposed')return {items:[]};
    if(op==='obj_get')return d.delay ? new Promise(resolve=>{window.finishCard=()=>resolve(d.card);}) : d.card;
    if(op==='enrichment_pause'){d.card.enrichment.paused=args.paused;return {paused:args.paused};}
    if(op==='enrichment_retry'){d.card.enrichment.jobs[0].state='pending';d.card.enrichment.jobs[0].retryable=false;return {state:'pending'};}
    if(op==='enrichment_status')return d.card.enrichment;
    if(op==='annotate'){
      if(d.fail)return new Error(d.fail);
      d.card.description_rev++;
      d.card.descriptions.items.unshift({rev:d.card.description_rev,text:args.text,version_key:args.version_key,effective_version_key:args.version_key,
        author:'person:test',at:'2026-12-05T10:00:00Z',coverage:args.coverage,fragment:JSON.parse(args.fragment),freshness:'current',topics:JSON.parse(args.topics),language:args.language});
      return {rev:d.card.description_rev};
    }
    return new Error('bad_request');
  }});
  await page.getByRole('button',{name:'Описание',exact:true}).click();
  await page.waitForSelector('#description-text');
  assert.equal(await page.inputValue('#description-version'),'v2');
  assert.match(await page.textContent('#description'),/устарело/);
  assert.match(await page.textContent('#description'),/Old <script>unsafe\(\)<\/script>/);
  assert.equal(await page.locator('#description script, #description img').count(),0);
  assert.match(await page.textContent('#description'),/обогащение выключено/);
  await page.locator('#description-text').fill('New <b>person note</b>');
  await page.locator('#description-coverage').selectOption('fragment');
  await page.locator('#description-start').fill('3');await page.locator('#description-end').fill('4');
  await page.locator('#description-save').click();
  await page.waitForFunction(()=>data.card.description_rev===2 && !document.getElementById('description-save').disabled);
  const writes=(await page.evaluate(()=>calls)).filter(c=>c.op==='annotate');
  assert.equal(writes.length,1);assert.equal(writes[0].args.version_key,'v2');assert.equal(writes[0].args.expected_rev,1);
  assert.match(writes[0].args.request_id,/^[0-9a-f]{32}$/);assert.deepEqual(JSON.parse(writes[0].args.fragment),{pages:[3,4]});
  assert.equal(await page.locator('#description b').count(),0);
  await page.evaluate(()=>{data.fail='description_conflict';});
  await page.locator('#description-text').fill('Concurrent change');await page.locator('#description-save').click();
  await page.waitForFunction(()=>/уже изменено/.test(document.getElementById('description-note').textContent));
  assert.equal((await page.evaluate(()=>calls)).filter(c=>c.op==='annotate').length,2);
  assert.equal(await page.locator('#description-save').isDisabled(),true);
  assert.match(await page.textContent('#enrichment'),/не настроены/);
  assert.match(await page.textContent('#enrichment'),/Generated <b>unsafe<\/b>/);
  assert.equal(await page.locator('#enrichment b').count(),0);
  assert.match(await page.textContent('#enrichment'),/00000000000000000000000000000064/);
  await page.getByRole('button',{name:'Снять паузу очереди',exact:true}).click();
  await page.waitForFunction(()=>data.card.enrichment.paused===false && document.querySelector('#enrichment').textContent.includes('Пауза снята'));
  await page.getByRole('button',{name:'Повторить задание',exact:true}).click();
  await page.waitForFunction(()=>data.card.enrichment.jobs[0].state==='pending' && !document.querySelector('#enrichment').textContent.includes('Повторить задание'));
  assert.equal((await page.evaluate(()=>calls)).filter(c=>c.op==='enrichment_retry').length,1);
  assert.equal((await page.evaluate(()=>calls)).some(c=>/run|generate|offer/.test(c.op)),false);
  await page.evaluate(()=>{data.delay=true;});
  await page.getByRole('button',{name:'Описание',exact:true}).click();
  await page.waitForFunction(()=>typeof finishCard==='function');
  await page.evaluate(()=>{contextCallback({theme:'light'});finishCard();});
  await page.waitForTimeout(30);
  assert.equal(await page.locator('#description-text').count(),0,'late card response discarded after context switch');
  assert.equal(await page.textContent('#description'),'');
  await page.close();

  assert.deepEqual(errors, []);
  console.log('files page: ok');
} finally {
  await browser.close();
}
