// SPDX-License-Identifier: AGPL-3.0-or-later
// Веб-страницы: the minimal page of the keeper (SPEC §3.4c, F16d.2): its state, the recent objects and the links the person has to confirm.
// Everything goes through the module home-relay (sealed, the site only carries it): status, recent, proposed and link_decide
// are actions of the PAGE (module.json pageActions); an agent has none of the last three. Names, titles and addresses are untrusted
// data and are put into the page as text, never as markup.
(() => {
'use strict';
const MODULE = 'web';
const $ = id => document.getElementById(id);
let st = {}, relay, queue = Promise.resolve(), timer, ticket = 0, contextGeneration = 0, busy = false;
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const button = (text, action, cls) => { const b = el('button', cls || '', text); b.type = 'button'; b.addEventListener('click', action); return b; };
const theme = ctx => { document.documentElement.dataset.theme = ['dark', 'light'].includes(ctx && ctx.theme) ? ctx.theme : ''; };
const messages = {offline: 'Домашний сервер не отвечает', timeout: 'Сервер не успел ответить', not_paired: 'Хранитель ещё не подключён: хозяин подключает его на домашнем сервере.',
  not_served: 'Домашний сервер не обслуживает этот хранитель', not_bound: 'Хранилище на домашнем сервере принадлежит другому окружению', bad_request: 'Не удалось прочитать запрос',
  worker_error: 'Хранитель не ответил', no_webcrypto: 'Шифрование недоступно в этом браузере', busy: 'Слишком много запросов, повторите', not_found: 'Такой связи уже нет'};
const say = text => { $('note').textContent = text || ''; };
const when = v => { const d = typeof v === 'string' && v ? new Date(v.endsWith('Z') || /[+-]\d\d:?\d\d$/.test(v) ? v : v + 'Z') : null; return d && !isNaN(d) ? d.toLocaleString() : '—'; };
// the other end of a link is a chat or a message of the person's own environment: "чат CHAT-… · сообщение N", else the address as it is
function endName(addr) {
  const m = /\/co\/chat\/(CHAT-[0-9A-Za-z-]+)(?:\/msg\/(\d+))?$/.exec(String(addr || ''));
  return m ? 'чат ' + m[1] + (m[2] ? ' · сообщение ' + m[2] : '') : String(addr || '');
}
function fail(target, err, retry) {
  target.replaceChildren(el('span', '', messages[err && err.message] || 'Не удалось получить данные'));
  if (retry) target.append(button('Повторить', retry));
}
// serialized: relay.js holds one peer key, and the relay allows few pending calls
function call(action, args) {
  const env = st.env, active = relay;
  const task = queue.catch(() => {}).then(() => {
    if (env !== st.env || active !== relay || !st.paired) throw new Error('not_paired');
    if (!st.online) throw new Error('offline');
    return active.call(action, args, st.pub);
  });
  queue = task.catch(() => {});
  return task;
}
function renderStatus(s) {
  const by = s.links_by_state || {};
  const rows = [['Исключений', s.exclusions], ['Объектов', s.objects], ['Событий', s.events], ['Связей', s.links], ['· предложено', by.proposed], ['· подтверждено', by.confirmed],
    ['· отклонено', by.rejected], ['Последнее наблюдение', when(s.last_received_utc)], ['Последнее событие', when(s.last_event_utc)]];
  const codes = Object.entries(s.errors || {});
  if (codes.length) rows.push(['Ошибки за 7 дней', codes.map(([k, v]) => k + ' × ' + v).join(', ')]);
  $('status').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', '', k), el('dd', '', v == null ? '—' : String(v))]));
}
function renderRecent(items) {
  const box = $('recent');
  if (!items.length) return box.replaceChildren(el('p', 'empty', 'Хранитель ещё не видел ни одной страницы.'));
  box.replaceChildren(...items.map(o => {
    const row = el('div', 'row' + (o.state === 'missing' ? ' missing' : ''));
    const main = el('div', 'main');
    main.append(el('div', 'name', o.title || '(без названия)'),
      el('div', 'meta', [o.kind, o.state === 'missing' ? 'нет на месте' : '', 'событие: ' + when(o.last_event || o.last_seen), 'связей: ' + (o.links || 0)].filter(Boolean).join(' · ')));
    if (o.excluded) main.append(el('div', 'meta', 'Регистрация запрещена исключением'));
    row.append(main, button('Описание', () => openDescription(o.addr)), button('Исключить объект', () => policyChange('exclusion_set', {kind: 'object', addr: o.addr})));
    if (o.proposed > 0) row.append(el('span', 'badge', 'ждут решения: ' + o.proposed));
    return row;
  }));
}
function renderProposed(page) {
  const items = page.items || [];
  $('proposed-count').textContent = items.length ? '(' + items.length + (page.more ? '+' : '') + ')' : '';
  const box = $('proposed');
  if (!items.length) return box.replaceChildren(el('p', 'empty', 'Нет связей, ожидающих решения.'));
  box.replaceChildren(...items.map(l => {
    const row = el('div', 'row'), main = el('div', 'main');
    const other = l.from === l.object ? l.to : l.from;
    main.append(el('div', 'name', l.title || '(без названия)'),
      el('div', 'meta', [l.type, endName(other), 'кто: ' + String(l.by || '').replace(/^module:/, 'агент · '), when(l.at)].join(' · ')));
    const actions = el('div', 'actions');
    actions.append(button('Открыть объект', async () => {
      try { await call('link_follow', {id: l.id}); await openDescription(l.object); }
      catch (err) { say(messages[err.message] || 'Не удалось открыть связь'); }
    }));
    actions.append(button('Подтвердить', () => decide(l, 'confirmed', row), 'yes'), button('Отклонить', () => decide(l, 'rejected', row)));
    row.append(main, actions);
    return row;
  }));
}
// The person's own click is the only thing that writes `confirmed` / `rejected` (by: person). One click, one call: the buttons stay off
// until the answer; a link that is already gone (not_found) only refreshes the list.
async function decide(link, state, row) {
  if (busy) return;
  busy = true;
  row.querySelectorAll('button').forEach(b => { b.disabled = true; });
  say('');
  try {
    await call('link_decide', {id: link.id, state});
    say(state === 'confirmed' ? 'Связь подтверждена.' : 'Связь отклонена.');
  } catch (err) {
    say(messages[err.message] || 'Не удалось сохранить решение');
  } finally {
    busy = false;
    load();
  }
}
async function load() {
  const mine = ++ticket;
  try {
    const s = await call('status', {}), r = await call('recent', {limit: 30}), p = await call('proposed', {limit: 50});
    if (mine !== ticket) return;
    renderStatus(s); renderRecent(r.items || []); renderProposed(p);
  } catch (err) {
    if (mine === ticket) fail($('connection'), err, status);
  }
}
async function status() {
  clearTimeout(timer);
  const generation = contextGeneration;
  try {
    const fresh = await coExt.call('webkeeper_status', {});
    if (generation !== contextGeneration) return;
    if (fresh.error) throw new Error(fresh.error);
    if (fresh.env !== st.env) { clearDescription(); relay = null; ticket++; $('recent').replaceChildren(); $('proposed').replaceChildren(); $('status').replaceChildren(); say(''); $('exclusions').textContent = 'Список ещё не загружен.'; $('exclude-value').value = ''; if ($('exclude-device')) $('exclude-device').value = ''; }
    st = fresh;
    if (!st.paired) { $('connection').textContent = messages.not_paired; return; }
    if (!st.online) { fail($('connection'), new Error('offline'), status); return; }
    if (!relay) relay = HomeRelay((op, args, opts) => coExt.call(op, args, opts), {env: st.env, module: MODULE, op: 'webkeeper_call'});
    $('connection').textContent = 'Хранитель на домашнем сервере подключён';
    await load();
  } catch (err) {
    st = {...st, online: false}; fail($('connection'), err, status);
  } finally {
    if (generation === contextGeneration) timer = setTimeout(status, st.online ? 60000 : 15000);
  }
}

async function loadExclusions() {
  const mine = ticket;
  try {
    const result = await call('exclusion_list', {});
    if (mine !== ticket) return;
    $('exclusions').replaceChildren(...(result.items || []).map(rule => {
      const row = el('div', 'row');
      let label = 'Объект / запрет после удаления · ' + JSON.parse(rule.selector).addr;
      if (rule.kind === 'folder' || rule.kind === 'site') {
        const value = JSON.parse(rule.selector);
        label = rule.kind === 'folder' ? value[0] + ': ' + value[1] : 'Сайт: ' + value;
      }
      row.append(el('span', '', label), button('Отменить исключение', () => policyChange('exclusion_remove', {id: rule.id})));
      return row;
    }));
    if (!result.items?.length) $('exclusions').textContent = 'Исключений нет.';
  } catch { if (mine !== ticket) return; $('exclusions').textContent = 'Исключения недоступны. Запреты не изменены.'; }
}
async function policyChange(action, args) {
  if (busy || !window.confirm(action === 'exclusion_remove' ? 'Явно разрешить будущую регистрацию по этому правилу? Другие запреты остаются.' : 'Запретить новые наблюдения и повторы? История останется.')) return;
  busy = true;
  const generation = contextGeneration;
  try { await call(action, args); if (generation === contextGeneration) say('Правило сохранено.'); }
  catch { if (generation === contextGeneration) say('Исход изменения неизвестен или запрос отклонён. Проверьте список; автоматического повтора нет.'); }
  finally { busy = false; if (generation === contextGeneration) { await loadExclusions(); await load(); } }
}
$('exclusions-refresh').addEventListener('click', loadExclusions);
$('exclude-form').addEventListener('submit', event => {
  event.preventDefault();
  policyChange('exclusion_set', MODULE === 'files'
    ? {kind: 'folder', device: $('exclude-device').value, value: $('exclude-value').value}
    : {kind: 'site', value: $('exclude-value').value});
});


let descriptionTicket = 0;
function clearDescription() { descriptionTicket++; $('description').replaceChildren(); }
const freshness = {current: 'текущая версия', stale: 'устарело: другая версия', unknown: 'версия неизвестна', ambiguous: 'актуальность неоднозначна'};
async function openDescription(addr) {
  const mine = ++descriptionTicket, generation = contextGeneration;
  const box = $('description'); box.textContent = 'Загрузка карточки…';
  const valid = () => mine === descriptionTicket && generation === contextGeneration;
  try {
    const card = await call('obj_get', {addr});
    if (!valid()) return;
    box.replaceChildren(el('h3', '', card.fn || '(без названия)'),
      el('p', '', 'Описание пользователя хранится дома. Оно не подтверждает чтение документа. Автоматическое обогащение выключено.'),
      el('p', 'meta', 'Состояние: ' + card.state + ' · знакомство: ' + (card.familiarity?.level || 'неизвестно')));
    const enrichment=card.enrichment || {}, queue=el('section','enrichment');
    queue.id='enrichment';
    queue.append(el('h4','','Домашняя очередь описаний'),
      el('p','','Исполнитель и источник данных не настроены. Модели не запускаются. Вход после перезапуска нужно явно передать заново.'),
      el('p','meta',(enrichment.paused ? 'Пауза' : 'Пауза снята')+' · '+JSON.stringify(enrichment.counts || {})+
        ' · возраст: '+(enrichment.oldest_age_seconds ?? 'неизвестен')+' · переполнений: '+(enrichment.overflow ?? 'неизвестно')));
    async function queueAction(action,args) {
      if(busy || !valid())return;busy=true;
      try {await call(action,args);if(valid())await openDescription(addr);}
      catch {if(valid())queue.append(el('p','','Запрос отклонён или исход неизвестен. Перечитайте карточку; автоматического повтора нет.'));}
      finally {busy=false;}
    }
    if(typeof enrichment.paused==='boolean')queue.append(button(enrichment.paused ? 'Снять паузу очереди' : 'Пауза очереди',()=>queueAction('enrichment_pause',{paused:!enrichment.paused})));
    queue.append(button('Обновить статус очереди',async()=>{try {await call('enrichment_status',{});if(valid())await openDescription(addr);}catch {if(valid())queue.append(el('p','','Статус недоступен.'));}}));
    for(const job of enrichment.jobs || []) {
      const row=el('div','meta',job.state+' · попыток: '+job.attempts+(job.error ? ' · '+job.error : ''));
      if(job.retryable)row.append(button('Повторить задание',()=>queueAction('enrichment_retry',{id:job.id})));
      queue.append(row);
    }
    queue.append(el('h4','','Сгенерированные описания — отдельно от ваших правок'));
    for(const g of enrichment.generated || []) {
      const row=el('div','description-record');
      row.append(el('p','description-text',g.text),el('p','meta',
        (freshness[g.freshness] || 'неизвестно')+' · '+g.source+(g.source==='metadata' ? ' (предположение по метаданным)' : '')+
        ' · процедура: '+g.procedure+' · исполнитель: '+g.executor+' · модель: '+(g.model || 'не использована')+
        ' · '+when(g.at)+' · версия: '+(g.version_key || 'неизвестна')+' · охват: '+g.coverage+(g.fragment ? ' '+JSON.stringify(g.fragment) : '')));
      row.append(el('p','meta','Событие-источник: '+(g.source_event || 'неизвестно')));
      queue.append(row);
    }
    box.append(queue);
    const form = el('form'), versions = el('select'), text = el('textarea'), language = el('input'), topics = el('input');
    versions.id = 'description-version'; text.id = 'description-text'; text.maxLength = 4000; text.rows = 6;
    language.maxLength = 35; topics.maxLength = 609;
    const addVersion = (key, label) => {const option = el('option', '', label); option.value = key; versions.append(option);};
    addVersion('', 'Версия неизвестна (не приравнивать к текущей)');
    for (const v of card.versions || []) addVersion(v.key, (v.current ? 'Текущая · ' : 'Историческая · ') + v.key);
    const current = (card.versions || []).filter(v => v.current);
    versions.value = current.length === 1 ? current[0].key : '';
    const coverage = el('select'); coverage.id = 'description-coverage';
    for (const [value, label] of [['unknown','Охват не указан'],['whole','Весь материал (ваше утверждение)'],['fragment','Только фрагмент']]) {
      const option = el('option','',label); option.value = value; coverage.append(option);
    }
    const range = el('select'), start = el('input'), end = el('input');
    range.id = 'description-range'; start.id = 'description-start'; end.id = 'description-end';
    for (const [value,label] of [['pages','Страницы'],['lines','Строки'],['chars','Символы']]) {const o=el('option','',label);o.value=value;range.append(o);}
    for (const input of [start,end]) {input.type='number'; input.min='0'; input.max='999999999';}
    const label = (name, control) => {const l=el('label','',name+' ');l.append(control);form.append(l);};
    label('Версия источника',versions); label('Описание (пустое — снять описание этой версии)',text);
    label('Язык (необязательно)',language); label('Темы через запятую (до 10)',topics); label('Охват',coverage);
    label('Тип фрагмента',range);label('Начало фрагмента',start);label('Конец фрагмента',end);
    const history=el('div'), note=el('p','meta'); note.id='description-note';
    let rows=[];
    function fill() {
      const row=rows.find(r => (r.effective_version_key || '')===versions.value);
      text.value=row?.text || ''; language.value=row?.language || ''; topics.value=(row?.topics || []).join(', ');
      coverage.value=row?.coverage || 'unknown'; start.value=''; end.value='';
      for(const type of ['pages','lines','chars']) if(row?.fragment?.[type]) {range.value=type;[start.value,end.value]=row.fragment[type];}
    }
    function showHistory(page) {
      rows.push(...(page.items || []));
      history.replaceChildren(el('h4','','История описаний (старые записи сохраняются)'));
      for(const row of rows) {
        const item=el('div','description-record');
        item.append(el('div','meta',`№${row.rev} · ${freshness[row.freshness] || 'неизвестно'} · ${row.author} · ${when(row.at)}`),
          el('div','meta','Версия: '+(row.version_key || 'неизвестна')+' · охват: '+row.coverage+(row.fragment ? ' '+JSON.stringify(row.fragment) : '')),
          el('p','description-text',row.withdrawn ? 'Описание снято пользователем' : row.text));
        history.append(item);
      }
      if(!rows.length) history.append(el('p','','Описание ещё не добавлено.'));
      if(page.more) history.append(button('Ещё описания',async () => {
        try {const next=await call('description_history',{addr,before:page.next});if(valid())showHistory(next);}
        catch {if(valid())note.textContent='История недоступна.';}
      }));
    }
    showHistory(card.descriptions || {});fill();versions.addEventListener('change',fill);
    const save=el('button','','Сохранить описание');save.type='submit';save.id='description-save';form.append(save);
    form.addEventListener('submit',async event => {
      event.preventDefault(); if(busy || !valid()) return;
      let fragment=null;
      if(coverage.value==='fragment') {
        const a=Number(start.value),b=Number(end.value);
        if(start.value==='' || end.value==='' || !Number.isInteger(a) || !Number.isInteger(b) || a<0 || b<a) {note.textContent='Укажите границы фрагмента.';return;}
        fragment={[range.value]:[a,b]};
      }
      const args={addr,request_id:crypto.randomUUID().replaceAll('-',''),expected_rev:card.description_rev || 0,
        text:text.value,version_key:versions.value,coverage:coverage.value,fragment:JSON.stringify(fragment),language:language.value,
        topics:JSON.stringify(topics.value.split(',').map(s=>s.trim()).filter(Boolean))};
      busy=true;save.disabled=true;
      try {await call('annotate',args);if(valid()) await openDescription(addr);}
      catch(err) {if(valid()) {note.textContent=err.message==='description_conflict' ? 'Описание уже изменено. Перечитайте карточку перед правкой.' : 'Запрос отклонён или исход неизвестен. Перечитайте карточку; автоматического повтора нет.';
        note.append(button('Перечитать карточку',()=>openDescription(addr)));}}
      finally {busy=false;}
    });
    box.append(form,note,history);
  } catch {if(valid())box.textContent='Карточка недоступна.';}
}

$('refresh').addEventListener('click', status);
coExt.ready.then(ctx => {
  theme(ctx);
  coExt.on('context', next => { contextGeneration++; clearDescription(); ticket++; relay = null; st = {}; say(''); $('exclusions').textContent = 'Список ещё не загружен.'; $('recent').replaceChildren(); $('proposed').replaceChildren(); $('status').replaceChildren(); $('exclude-value').value = ''; if ($('exclude-device')) $('exclude-device').value = ''; theme(next); status(); });
  status();
}).catch(err => fail($('connection'), err, () => location.reload()));
window.addEventListener('pagehide', () => { clearTimeout(timer); clearDescription(); ticket++; });
})();
