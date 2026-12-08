// SPDX-License-Identifier: AGPL-3.0-or-later
const assert=require('node:assert/strict');require('../ui/i18n.js');
const i=globalThis.homeI18n;
i.configure({nl:{'постоянная цель':'vaste doeltemperatuur','нет дома':'niet thuis','дневной комфорт':'dagcomfort',
 'комфорт по расписанию':'comfort volgens schema','сам при':'zelf bij','попутно':'verwarmt mee',
 'Обогрев':'Verwarming','дом':'huis','тепло':'warmte','тест (режим)':'test (modus)',
 '16':'sixteen','16 °C':'exact temperature label','a':'b','b':'c','вкл':'aan','нет':'nee'}});i.setLanguage('nl');
assert.equal(i.t('16.0 °C · постоянная цель'),'16.0 °C · vaste doeltemperatuur');
assert.equal(i.t('20.0 °C · дневной комфорт'),'20.0 °C · dagcomfort');
assert.equal(i.t('22 °C · \n\n\n\n\nкомфорт по расписанию'),'22 °C · \n\n\n\n\ncomfort volgens schema');
assert.equal(i.t('нет дома · попутно; сам при <14,5 → 16 °C'),'niet thuis · verwarmt mee; zelf bij <14,5 → 16 °C');
assert.equal(i.t('домашний теплоход включён'),'домашний теплоход включён');
assert.equal(i.t('sensor_дом нет дома'),'sensor_дом niet thuis');
assert.equal(i.t('x a b'),'x b c'); // single pass, not cascaded a→b→c
assert.equal(i.t('тест (режим) · неизвестно'),'test (modus) · неизвестно');
assert.equal(i.t('дом, дом'),'huis, huis');
assert.equal(i.t('16 °C'),'exact temperature label'); // exact match remains supported
assert.equal(i.t('значение 16'),'значение 16'); // numeric keys are never composed
i.setLanguage('ru');assert.equal(i.t('16.0 °C · постоянная цель'),'16.0 °C · постоянная цель');
i.setLanguage('nl');i.configure({nl:{'постоянная цель':'nieuwe tekst'}});
assert.equal(i.t('16.0 °C · постоянная цель'),'16.0 °C · nieuwe tekst');
console.log('PASS dynamic display phrases: longest boundaries, numbers, whitespace, literal punctuation, no cascades, unknown fallback, language and dictionary updates');
