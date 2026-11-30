// SPDX-License-Identifier: AGPL-3.0-or-later
// Calendar message card (ui.messageCard "event", calendar 0.2.0): `[[card calendar/event id=<ref>]]` in an agent answer shows
// one event or invitation (the person's time zone, place, attendees, own answer, collisions) from the person's calendar copy
// through home-relay. Read only: the provider token of the module is calendar.read, so nothing is written to Google here.
// TODO (needs the write scope calendar.events through provider-accounts and a reviewed `pageActions` reply op of
// calctl): accept / decline with a visible delay and Cancel, as the mail composer does.
(() => {
'use strict';
const $ = id => document.getElementById(id);
const DAY = 86400000;
const fmtTime = new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit'});
const fmtLong = new Intl.DateTimeFormat(undefined, {weekday: 'long', day: 'numeric', month: 'long'});
const fmtWhen = new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});
const messages = {offline: 'Домашний сервер не отвечает', timeout: 'Сервер не успел ответить', not_paired: 'Календарь ещё не подключён',
  not_served: 'Домашний сервер не обслуживает календарь', not_bound: 'Календарь на домашнем сервере принадлежит другому окружению',
  bad_request: 'Не удалось прочитать запрос', worker_error: 'Не удалось получить календарь', no_webcrypto: 'Шифрование недоступно в этом браузере',
  busy: 'Слишком много запросов, повторите', not_found: 'Событие не найдено (могло быть удалено)', bad_ref: 'Метка события повреждена'};
let ref = '', ticket = 0;

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function fit() { requestAnimationFrame(() => coExt.size(0, Math.min(900, document.body.scrollHeight + 4), false)); }
function theme(ctx) { document.documentElement.dataset.theme = ['light', 'dark'].includes(ctx.theme) ? ctx.theme : ''; }
function localDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function safeColor(c) { return /^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#3367d6'; }
function link(text, url) {
  if (!/^(https:|mailto:)/i.test(url)) return el('p', 'small', text);
  const p = el('p'), a = el('a', '', text);
  a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; p.append(a); return p;
}
function fail(err) {
  const b = el('button', '', 'Повторить'); b.type = 'button'; b.addEventListener('click', load);
  $('card').replaceChildren(el('span', '', messages[err && err.message] || 'Не удалось загрузить событие'), b);
  fit();
}

function render(e) {
  const c = $('card'); c.replaceChildren(); c.style.setProperty('--c', safeColor(e.color));
  c.append(el('h2', '', e.summary || '(без названия)'));
  if (e.tainted) c.append(el('p', 'notice', 'Текст этого события похож на попытку управлять агентом; показан только как текст.'));
  if (e.status === 'cancelled') c.append(el('p', 'notice', 'Событие отменено'));
  const when = e.allDay
    ? fmtLong.format(localDate(e.date)) + (e.endDate && localDate(e.endDate) - localDate(e.date) > DAY ? ' – ' + fmtLong.format(new Date(+localDate(e.endDate) - DAY)) : '') + ', весь день'
    : e.start ? fmtWhen.format(new Date(e.start)) + ' – ' + fmtTime.format(new Date(e.end)) : '';
  if (when) c.append(el('p', '', when));
  const myTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!e.allDay && e.start && e.tz && e.tz !== myTz) {
    const there = new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit', timeZone: e.tz}).format(new Date(e.start));
    c.append(el('p', 'small', 'В часовом поясе события (' + e.tz + '): ' + there));
  }
  if (e.location) c.append(el('p', '', '📍 ' + e.location));
  if (e.video) c.append(link('🎥 Видеозвонок', e.video));
  if (e.series) c.append(el('p', 'small', 'Повторяющееся событие'));
  if (e.organizer && !e.organizerSelf) c.append(el('p', 'small', 'Организатор: ' + e.organizer));
  const my = {accepted: 'Вы приняли', declined: 'Вы отклонили', tentative: 'Вы ответили «может быть»', needsAction: 'Вы ещё не ответили'}[e.my];
  if (my) c.append(el('p', '', my));
  if (e.conflicts?.length) {
    const d = el('div', 'conf'); d.append(el('p', 'notice', 'Пересекается с: ' + e.conflicts.length));
    for (const x of e.conflicts) d.append(el('p', 'small', (x.start ? fmtTime.format(new Date(x.start)) + '–' + fmtTime.format(new Date(x.end)) + ' ' : '') + (x.summary || '(без названия)')));
    c.append(d);
  } else if (e.conflict) c.append(el('p', 'notice', 'Пересекается с другой встречей'));
  else if (e.softConflict) c.append(el('p', 'notice', 'Приходится на занятый день (отпуск, поездка или событие на весь день)'));
  if (e.attendees?.length) {
    const d = el('details'); d.append(el('summary', '', 'Участники: ' + e.attendees.length));
    const word = {accepted: 'да', declined: 'нет', tentative: 'может быть', needsAction: 'нет ответа'};
    for (const a of e.attendees) { const r = el('div', 'att'); r.append(el('span', '', a.name || a.email), el('span', 'small', word[a.response] || '')); d.append(r); }
    d.addEventListener('toggle', fit); c.append(d);
  }
  if (e.description) {
    const d = el('details'); d.append(el('summary', '', 'Описание')); d.append(el('p', '', e.description)); d.addEventListener('toggle', fit); c.append(d);
  }
  if (e.htmlLink) c.append(link('Открыть в Google Calendar', e.htmlLink));
  fit();
}

async function load() {
  const mine = ++ticket;
  $('card').replaceChildren(el('p', 'small', 'Загрузка…')); fit();
  try {
    const st = await coExt.call('cal_status', {});
    if (mine !== ticket) return;
    if (st.error) throw new Error(st.error);
    if (!st.paired) throw new Error('not_paired');
    if (!st.online) throw new Error('offline');
    const relay = HomeRelay((op, args, opts) => coExt.call(op, args, opts), {env: st.env, module: 'calendar', op: 'cal_call'});
    const e = await relay.call('event', {ref}, st.pub);
    if (mine !== ticket) return;
    render(e);
  } catch (err) { if (mine === ticket) fail(err); }
}

coExt.ready.then(ctx => {
  theme(ctx); coExt.on('context', theme);
  ref = String(ctx.card && ctx.card.id || '');
  if (!/^[A-Za-z0-9_-]{22,64}$/.test(ref)) return fail(new Error('bad_ref'));
  load();
}).catch(fail);
})();
