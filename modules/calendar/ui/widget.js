// SPDX-License-Identifier: AGPL-3.0-or-later
// Calendar widget of the CO desk (ui.widget "next", calendar 0.5.0, CO Web 0.170.0+): the next events of the coming
// 7 days from the person's calendar copy on the home server (sealed through home-relay, read only). An all-day event has
// a date, not a start. The size in cells comes in ctx.widget {w, h}: a small widget shows fewer events. A click opens
// the Calendar app.
(() => {
'use strict';
const $ = id => document.getElementById(id);
const DAY = 86400000, REFRESH_MS = 5 * 60000;
const messages = {offline: 'Домашний сервер не отвечает', timeout: 'Сервер не успел ответить', not_paired: 'Календарь ещё не подключён',
  not_served: 'Домашний сервер не обслуживает календарь', not_bound: 'Календарь принадлежит другому окружению',
  no_webcrypto: 'Шифрование недоступно в этом браузере', busy: 'Слишком много запросов'};
const fmtTime = new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit'});
const fmtDay = new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'short'});
let size = {w: 4, h: 2}, items = [], ticket = 0, relay = null, relayEnv = '', timer = 0;

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function localDate(s) { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); }
function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function safeColor(c) { return /^#[0-9a-f]{3,8}$/i.test(c || '') ? c : 'var(--accent, #2458a6)'; }
const iso = d => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
// when an item begins, for sorting and for the day label: an all-day event at the start of its local day
const begins = i => (i.allDay ? localDate(i.date) : new Date(i.start));
const ends = i => (i.allDay ? localDate(i.endDate || i.date) : new Date(i.end));

function dayLabel(d) {
  const today = startOfDay(new Date());
  const diff = Math.round((startOfDay(d) - today) / DAY);
  return diff <= 0 ? 'Сегодня' : diff === 1 ? 'Завтра' : fmtDay.format(d);
}

function render() {
  const list = $('list');
  list.replaceChildren();
  const now = new Date();
  // events still going or to come, declined ones left out; what fits the height of the widget
  const shown = items.filter(i => ends(i) > now && i.my !== 'declined').sort((a, b) => begins(a) - begins(b) || (b.allDay ? 1 : 0) - (a.allDay ? 1 : 0));
  const room = Math.max(1, size.h * 2 - 1);
  if (!shown.length) { list.append(el('p', 'state', 'Ближайшие 7 дней свободны')); return; }
  let day = '';
  for (const i of shown.slice(0, room)) {
    const b = begins(i);
    const label = dayLabel(i.allDay && b < startOfDay(now) ? now : b);
    if (label !== day && size.h > 1) { day = label; list.append(el('h3', '', label)); }
    const row = el('button', 'ev');
    row.type = 'button';
    row.style.setProperty('--c', safeColor(i.color));
    const when = i.allDay ? 'весь день' : (b <= now ? 'сейчас' : fmtTime.format(b));
    row.append(el('span', 't', size.h > 1 ? when : label + ' ' + when), el('span', 's', i.summary || '(без названия)'));
    if (i.conflict) row.append(el('span', 'dot'));
    row.title = (i.summary || '(без названия)') + ' · ' + label + ' ' + when;
    row.addEventListener('click', () => coExt.navigate('/x/calendar/app', 'self'));
    list.append(row);
  }
  if (shown.length > room) list.append(el('p', 'state', 'и ещё ' + (shown.length - room)));
}

function fail(err) {
  const list = $('list');
  const b = el('button', 'retry', 'Повторить'); b.type = 'button'; b.addEventListener('click', load);
  list.replaceChildren(el('p', 'state', messages[err && err.message] || 'Не удалось загрузить календарь'), b);
}

async function load() {
  const mine = ++ticket;
  clearTimeout(timer);
  try {
    const st = await coExt.call('cal_status', {});
    if (mine !== ticket) return;
    if (st.error) throw new Error(st.error);
    if (!st.paired) throw new Error('not_paired');
    if (!st.online) throw new Error('offline');
    if (!relay || relayEnv !== st.env) { relay = HomeRelay((op, args, opts) => coExt.call(op, args, opts), {env: st.env, module: 'calendar', op: 'cal_call'}); relayEnv = st.env; }
    const from = startOfDay(new Date());
    const data = await relay.call('range', {from: iso(from), to: iso(new Date(+from + 7 * DAY))}, st.pub);
    if (mine !== ticket) return;
    items = Array.isArray(data.items) ? data.items : [];
    render();
  } catch (err) { if (mine === ticket) fail(err); }
  finally { if (mine === ticket) timer = setTimeout(() => { if (!document.hidden) load(); else timer = setTimeout(load, REFRESH_MS); }, REFRESH_MS); }
}

function apply(ctx) {
  const w = ctx.widget || {};
  const next = {w: Number(w.w) || 4, h: Number(w.h) || 2};
  const changed = next.w !== size.w || next.h !== size.h;
  size = next;
  document.documentElement.dataset.skin = (ctx.theme && ctx.theme.skinStyle) || '';
  document.body.classList.toggle('flat', size.h < 2);
  if (changed) render();
}

$('open').addEventListener('click', () => coExt.navigate('/x/calendar/app', 'self'));
coExt.ready.then(ctx => {
  apply(ctx);
  coExt.on('context', apply);
  load();
  window.addEventListener('pagehide', () => { clearTimeout(timer); ticket++; });
}).catch(fail);
})();
