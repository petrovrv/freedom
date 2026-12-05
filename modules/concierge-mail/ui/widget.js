// SPDX-License-Identifier: AGPL-3.0-or-later
// Mail widget of the CO desk (ui.widget "inbox", concierge-mail 0.24.0, CO Web 0.170.0+): the newest threads of the
// Inbox of the person's own mailbox on the home server, the unread ones first in bold - sealed through home-relay and
// read only (nothing is marked, moved or sent from here). Subjects and senders are mail text: shown as text only. The
// size in cells comes in ctx.widget {w, h}. A click opens the thread in ✉ Mail (in the shell; the thread is handed over
// through coExt.storage 'openThread', taken by ui/mail.js once).
(() => {
'use strict';
const $ = id => document.getElementById(id);
const REFRESH_MS = 5 * 60000;
const ASK_KEY = 'openThread';  // read by ui/mail.js: the thread the desk widget asked Mail to open
const messages = {offline: 'Домашний сервер не отвечает', timeout: 'Сервер не успел ответить', not_paired: 'Почта ещё не подключена',
  not_served: 'Домашний сервер не обслуживает почту', not_bound: 'Почта принадлежит другому окружению',
  no_webcrypto: 'Шифрование недоступно в этом браузере', busy: 'Слишком много запросов'};
const fmtTime = new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit'});
const fmtDay = new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'short'});
let size = {w: 4, h: 3}, threads = [], unread = 0, ticket = 0, relay = null, relayEnv = '', timer = 0, onlyUnread = false;

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function when(ms) {
  const d = new Date(Number(ms) || 0);
  return d.toDateString() === new Date().toDateString() ? fmtTime.format(d) : fmtDay.format(d);
}
// "Name <a@b>" -> Name; an address alone stays
function who(list) {
  const s = String((Array.isArray(list) ? list[list.length - 1] : list) || '');
  const m = /^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/.exec(s);
  return (m ? m[1] : s).trim() || '—';
}

function render() {
  $('count').textContent = unread ? String(unread > 99 ? '99+' : unread) : '';
  $('count').hidden = !unread;
  const list = $('list');
  list.replaceChildren();
  const rows = (onlyUnread ? threads.filter(t => t.unread) : threads).slice(0, Math.max(1, size.h * 2 - 1));
  if (!rows.length) { list.append(el('p', 'state', onlyUnread ? 'Непрочитанных нет' : 'Писем нет')); return; }
  for (const t of rows) {
    const b = el('button', 'th' + (t.unread ? ' unread' : ''));
    b.type = 'button';
    const subject = t.sensitive ? 'Письмо с кодом входа' : (t.subject || '(без темы)');
    b.append(el('span', 'f', who(t.from)), el('span', 's', subject), el('span', 'd', when(t.date)));
    b.title = who(t.from) + ': ' + subject;
    // Mail opens in the shell (app pages there take no query): the thread goes through the module's storage
    b.addEventListener('click', () => {
      const go = () => coExt.navigate('/x/concierge-mail/mail', 'self');
      coExt.storage.set(ASK_KEY, JSON.stringify({thread: t.thread, t: Date.now()})).then(go, go);
    });
    list.append(b);
  }
}

function fail(err) {
  const b = el('button', 'retry', 'Повторить'); b.type = 'button'; b.addEventListener('click', load);
  $('list').replaceChildren(el('p', 'state', messages[err && err.message] || 'Не удалось загрузить почту'), b);
}

async function load() {
  const mine = ++ticket;
  clearTimeout(timer);
  try {
    const st = await coExt.call('mail_status', {});
    if (mine !== ticket) return;
    if (st.error) throw new Error(st.error);
    if (!st.paired) throw new Error('not_paired');
    if (!st.online) throw new Error('offline');
    unread = Math.max(0, Number(st.unread) || 0);
    if (!relay || relayEnv !== st.env) { relay = HomeRelay((op, args, opts) => coExt.call(op, args, opts), {env: st.env, module: 'concierge-mail', op: 'mail_call'}); relayEnv = st.env; }
    const data = await relay.call('list', {label: 'INBOX', limit: 20}, st.pub);
    if (mine !== ticket) return;
    threads = (Array.isArray(data.threads) ? data.threads : []).filter(t => typeof t.thread === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(t.thread));
    render();
  } catch (err) { if (mine === ticket) fail(err); }
  finally { if (mine === ticket) timer = setTimeout(load, REFRESH_MS); }
}

function apply(ctx) {
  const w = ctx.widget || {};
  const next = {w: Number(w.w) || 4, h: Number(w.h) || 3};
  const changed = next.w !== size.w || next.h !== size.h;
  size = next;
  document.documentElement.dataset.skin = (ctx.theme && ctx.theme.skinStyle) || '';
  document.body.classList.toggle('flat', size.h < 2);
  document.body.classList.toggle('narrow', size.w < 3);
  if (changed) render();
}

$('open').addEventListener('click', () => coExt.navigate('/x/concierge-mail/mail', 'self'));
$('unread').addEventListener('click', () => { onlyUnread = !onlyUnread; $('unread').setAttribute('aria-pressed', String(onlyUnread)); render(); });
coExt.ready.then(ctx => {
  apply(ctx);
  coExt.on('context', apply);
  load();
  window.addEventListener('pagehide', () => { clearTimeout(timer); ticket++; });
}).catch(fail);
})();
