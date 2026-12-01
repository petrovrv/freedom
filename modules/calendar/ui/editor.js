// SPDX-License-Identifier: AGPL-3.0-or-later
// Event editor. Provider writes start only after the person's click and a cancellable delay.
(() => {
'use strict';
let cancelPending = () => {}, generation = 0;
const node = (tag, text) => { const n = document.createElement(tag); if (text != null) n.textContent = text; return n; };
const pad = n => String(n).padStart(2, '0');
function localTime(value) {
  const d = new Date(value);
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function stop() { generation++; cancelPending(); cancelPending = () => {}; }
window.addEventListener('pagehide', stop);
window.CalendarEditor = {stop, async open({host, item, cals, call, done}) {
  stop(); const opened = generation; host.replaceChildren();
  const status = node('p'), form = node('form'); form.className = 'event-editor';
  host.append(form, status);
  let snapshot = {}, meta = {}, scope = 'instance', busy = false, rendering = 0;
  const controls = [];
  function field(title, type, value='') {
    const label = node('label', title), input = node(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') input.type = type;
    input.setAttribute('aria-label',title); input.value = value; label.append(input); form.append(label); controls.push(input); return input;
  }
  function select(title, values, value) {
    const label = node('label', title), s = node('select');
    for (const [v,t] of values) { const opt = node('option', t); opt.value=v; s.append(opt); }
    s.setAttribute('aria-label',title); if (value != null) s.value=value;
    label.append(s); form.append(label); controls.push(s); return s;
  }
  function button(title, fn) { const b=node('button',title); b.type='button'; b.onclick=fn; form.append(b); controls.push(b); return b; }
  async function render() {
    const revision = ++rendering;
    form.replaceChildren(); controls.length=0; status.textContent='';
    if (item) {
      status.textContent='Загрузка актуального события…';
      try {
        const loaded=await call('edit_event',{key:item.key,scope});
        if (opened!==generation || revision!==rendering) return;
        meta=loaded; snapshot=JSON.parse(meta.snapshot);
      }
      catch(e) { status.textContent='Не удалось открыть: '+e.message; return; }
      status.textContent='';
    }
    if (item?.series || snapshot.recurrence || snapshot.recurringEventId) {
      const s=select('Изменить', [['instance','Только это повторение'],['series','Всю серию']], scope);
      s.onchange=() => { scope=s.value; render(); };
    }
    const writable=cals.filter(c=>['owner','writer'].includes(c.role));
    const cal=select(item?'Календарь события':'Календарь', writable.map(c=>[c.id,c.title||c.id]), meta.calendar_id);
    if (item) cal.disabled=true;
    if (!writable.length || (item && !['owner','writer'].includes(meta.role))) {
      status.textContent='Этот календарь доступен только для чтения.'; return;
    }
    const summary=field('Название','text',snapshot.summary||'');
    const location=field('Место','text',snapshot.location||'');
    const description=field('Описание','textarea',snapshot.description||'');
    const allDay=field('Весь день','checkbox'); allDay.checked=!!snapshot.start?.date;
    const start=field('Начало','datetime-local'), end=field('Окончание','datetime-local');
    const zone=field('Часовой пояс события','text',snapshot.start?.timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone);
    form.append(node('p','Время вводится в часовом поясе устройства: '+Intl.DateTimeFormat().resolvedOptions().timeZone+'. Часовой пояс события используется для повторений.'));
    const initialStart=snapshot.start?.dateTime || (snapshot.start?.date ? snapshot.start.date+'T09:00:00' : new Date().toISOString());
    const initialEnd=snapshot.end?.dateTime || (snapshot.start?.date ? snapshot.start.date+'T10:00:00' : new Date(Date.now()+3600000).toISOString());
    function timeTypes() {
      start.type=end.type=allDay.checked?'date':'datetime-local';
      start.value=allDay.checked?(snapshot.start?.date||localTime(initialStart).slice(0,10)):localTime(initialStart);
      end.value=allDay.checked?(snapshot.end?.date||localTime(Date.now()+86400000).slice(0,10)):localTime(initialEnd);
    }
    timeTypes(); allDay.onchange=() => {
      const oldStart=start.value, oldEnd=end.value;
      start.type=end.type=allDay.checked?'date':'datetime-local';
      if (allDay.checked) {
        start.value=oldStart.slice(0,10); end.value=oldEnd.slice(0,10);
        if (oldEnd.slice(11)!=='00:00' || end.value<=start.value) {
          const next=new Date(end.value+'T12:00:00'); next.setDate(next.getDate()+1);
          end.value=localTime(next).slice(0,10);
        }
      } else {
        start.value=oldStart+'T09:00';
        const last=new Date(oldEnd+'T12:00:00');last.setDate(last.getDate()-1);
        end.value=localTime(last).slice(0,10)+'T10:00';
      }
    };
    form.append(node('p','Для события на весь день дата окончания — следующий день после последнего дня события.'));
    const initialTimes=[start.value,end.value,allDay.checked,zone.value];
    const emails=field('Участники (адреса через запятую)','text',(snapshot.attendees||[]).map(a=>a.email).join(', '));
    const initialEmails=emails.value;
    const recurrence=select('Повтор', [['keep',item?'Как в событии':'Не повторять'],['none','Не повторять'],['DAILY','Ежедневно'],['WEEKLY','Еженедельно'],['MONTHLY','Ежемесячно'],['YEARLY','Ежегодно']], 'keep');
    if (snapshot.recurringEventId) recurrence.disabled=true;
    const availability=select('Занятость',[['opaque','Занят'],['transparent','Свободен']],snapshot.transparency||'opaque');
    const visibility=select('Видимость',[['default','По настройкам календаря'],['private','Личное'],['public','Общедоступное']],snapshot.visibility||'default');
    const reminder=select('Напоминание',[['keep','Как в календаре / событии'],['none','Без напоминания'],['10','За 10 минут'],['30','За 30 минут'],['60','За час'],['1440','За день']],'keep');
    const notify=select('Уведомления участникам', [['all','Уведомить всех'],['externalOnly','Только участников вне Google'],['none','Без уведомлений']], 'all');
    form.append(node('p','«Без уведомлений» передаётся Google; отдельные служебные письма Google всё же может отправить.'));
    const errors = {calendar_write_consent_required:'Нужно разрешить запись в Google: переподключите календарь с правом редактирования.', calendar_write_consent_or_permission_required:'Google не разрешил запись. Проверьте согласие на редактирование и права на событие.', event_changed_reload:'Событие уже изменилось. Закройте форму и откройте его заново.', end_must_follow_start:'Окончание должно быть позже начала.', worker_error:'Результат операции неизвестен. Обновите календарь в Google перед повтором.'};
    async function schedule(operation, changes={}, extra={}) {
      if (busy || opened!==generation) return;
      if (operation==='update' && !Object.keys(changes).length) {status.textContent='Нет изменений';return;}
      // Freeze the exact reviewed content; subsequent changes cannot alter a queued operation.
      const args={operation,calendar_id:item?meta.calendar_id:cal.value,send_updates:notify.value,
                  snapshot:item?meta.snapshot:'{}',changes:JSON.stringify(changes),...extra};
      busy=true; controls.forEach(x=>x.disabled=true);
      const abort=node('button','Отменить'); abort.type='button';
      let left=10, interval;
      const cleanup=()=> {clearInterval(interval); abort.remove(); busy=false; controls.forEach(x=>x.disabled=false); if(item)cal.disabled=true;if(snapshot.recurringEventId)recurrence.disabled=true;};
      cancelPending=()=> {cleanup();status.textContent='Изменение отменено';};
      abort.onclick=()=> { cancelPending(); cancelPending=()=>{}; };
      const tick=()=> { status.textContent=`${{delete:'Удаление',move:'Перенос',respond:'Ответ',update:'Сохранение',create:'Создание'}[operation]} через ${left} с`; };
      tick(); host.append(abort);
      interval=setInterval(async()=> {
        left--; tick(); if(left>0)return;
        clearInterval(interval); abort.remove();cancelPending=()=>{};status.textContent='Сохранение…';
        try { const result=await call('event_change',args); if (opened!==generation) return; status.textContent=result.warning?'Сохранено в Google; локальная копия обновится при синхронизации.':'Сохранено'; await done(result); }
        catch(e) { status.textContent=errors[e.message]||('Не удалось подтвердить изменение: '+e.message); }
        finally {cleanup();}
      },1000);
    }
    form.onsubmit=e=>e.preventDefault();
    button(item?'Сохранить изменения':'Создать событие',()=> {
      try {
        const changes={};
        for (const [key,input] of [['summary',summary],['location',location],['description',description]])
          if (!item || input.value!==(snapshot[key]||'')) changes[key]=input.value;
        if (!item || (!recurrence.disabled && !['keep','none'].includes(recurrence.value)) || JSON.stringify(initialTimes)!==JSON.stringify([start.value,end.value,allDay.checked,zone.value])) {
          if (!start.value || !end.value) throw Error('Укажите начало и окончание');
          if (allDay.checked) {changes.start={date:start.value};changes.end={date:end.value};}
          else {changes.start={dateTime:new Date(start.value).toISOString(),timeZone:zone.value};changes.end={dateTime:new Date(end.value).toISOString(),timeZone:zone.value};}
          if (new Date(end.value)<=new Date(start.value)) throw Error('Окончание должно быть позже начала');
        }
        if (availability.value!==(snapshot.transparency||'opaque')) changes.transparency=availability.value;
        if (visibility.value!==(snapshot.visibility||'default')) changes.visibility=visibility.value;
        if (reminder.value!=='keep') changes.reminders={useDefault:false,overrides:reminder.value==='none'?[]:[{method:'popup',minutes:Number(reminder.value)}]};
        if (emails.value!==initialEmails || (!item && emails.value)) changes.attendees=emails.value.split(/[,;\n]/).map(s=>s.trim()).filter(Boolean).map(email=>(snapshot.attendees||[]).find(a=>a.email===email)||{email});
        if (!recurrence.disabled && recurrence.value!=='keep') changes.recurrence=recurrence.value==='none'?[]:['RRULE:FREQ='+recurrence.value];
        schedule(item?'update':'create',changes);
      } catch(e) {status.textContent=e.message;}
    });
    if(item) {
      button(scope==='series'?'Удалить всю серию':'Удалить событие',()=>schedule('delete'));
      if ((snapshot.attendees||[]).some(a=>a.self)) {
        const response=select('Мой ответ',[['accepted','Принять'],['tentative','Возможно'],['declined','Отклонить']]);
        button('Ответить',()=>schedule('respond',{}, {response:response.value}));
      }
      const choices=writable.filter(c=>c.id!==meta.calendar_id);
      if(choices.length) {
        const destination=select('Перенести в календарь',choices.map(c=>[c.id,c.title||c.id]));
        button('Перенести в выбранный календарь',()=>schedule('move',{}, {destination:destination.value}));
      }
    }
  }
  await render();
}};
})();
