// SPDX-License-Identifier: AGPL-3.0-or-later
// Веб-страницы: the minimal page of the keeper (SPEC §3.4c, F16d.2): its state, the recent objects and the links the person has to confirm.
// Everything goes through the module home-relay (sealed, the site only carries it): status, recent, proposed and link_decide
// are actions of the PAGE (module.json pageActions); an agent has none of the last three. Names, titles and addresses are untrusted
// data and are put into the page as text, never as markup.
(() => {
'use strict';
const MODULE = 'web';
const $ = id => document.getElementById(id);
let st = {}, relay, queue = Promise.resolve(), timer, ticket = 0, busy = false;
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
  const rows = [['Объектов', s.objects], ['Событий', s.events], ['Связей', s.links], ['· предложено', by.proposed], ['· подтверждено', by.confirmed],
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
    row.append(main);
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
  try {
    const fresh = await coExt.call(MODULE + '_status', {});
    if (fresh.error) throw new Error(fresh.error);
    if (fresh.env !== st.env) relay = null;
    st = fresh;
    if (!st.paired) { $('connection').textContent = messages.not_paired; return; }
    if (!st.online) { fail($('connection'), new Error('offline'), status); return; }
    if (!relay) relay = HomeRelay((op, args, opts) => coExt.call(op, args, opts), {env: st.env, module: MODULE, op: MODULE + '_call'});
    $('connection').textContent = 'Хранитель на домашнем сервере подключён';
    await load();
  } catch (err) {
    st = {...st, online: false}; fail($('connection'), err, status);
  } finally {
    timer = setTimeout(status, st.online ? 60000 : 15000);
  }
}
$('refresh').addEventListener('click', status);
coExt.ready.then(ctx => {
  theme(ctx);
  coExt.on('context', next => { theme(next); status(); });
  status();
}).catch(err => fail($('connection'), err, () => location.reload()));
window.addEventListener('pagehide', () => { clearTimeout(timer); ticket++; });
})();
