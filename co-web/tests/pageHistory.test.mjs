import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { chromium } from 'playwright';
const code = ts.transpile(readFileSync(new URL('../src/pageHistory.ts', import.meta.url), 'utf8'),
  { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 }).replace(/export /g, '');
const browser = await chromium.launch({ channel: 'msedge' });
try {
  const page = await browser.newPage();
  await page.route('https://shell.test/**', r => r.fulfill({ contentType: 'text/html', body: '<title>Navigation fixture</title>' }));
  await page.goto('https://shell.test/e/test');
  const install = () => page.addScriptTag({ content: code + ';window.tracker = trackPageHistory(window, () => {});' });
  await install();
  const deltas = () => page.evaluate(() => [tracker.delta(-1), tracker.delta(1)]);
  const move = direction => page.evaluate(direction => new Promise(resolve => {
    addEventListener('popstate', () => resolve(location.pathname), { once: true });
    history.go(tracker.delta(direction));
  }), direction);
  assert.deepEqual(await deltas(), [0, 0]);
  await page.evaluate(() => {
    for (let i = 1; i <= 40; i++) history.pushState({ idx: i }, '', `/e/test/${i % 3 === 0 ? 'm/app/page' : 'p/project/c/chat'}/${i}`);
  });
  assert.deepEqual(await deltas(), [-1, 0]);
  for (let i = 39; i >= 0; i--) assert.match(await move(-1), new RegExp(i ? `/${i}$` : '/e/test$'));
  assert.deepEqual(await deltas(), [0, 1]);
  for (let i = 1; i <= 40; i++) assert.match(await move(1), new RegExp(`/${i}$`));
  await move(-1); await move(-1);
  await page.evaluate(() => history.pushState({}, '', '/e/test/branch'));
  assert.deepEqual(await deltas(), [-1, 0]);
  await page.evaluate(() => history.pushState({ ...history.state, coOverlay: true }, ''));
  assert.deepEqual(await deltas(), [-2, 0]);
  await page.evaluate(() => history.replaceState({}, '', '/e/test/m/second/page'));
  assert.deepEqual(await deltas(), [-1, 0]);
  assert.equal(await move(-1), '/e/test/branch');
  // Closing an overlay retains a native forward entry with the same URL: the shell skips it.
  await page.evaluate(() => history.pushState({ ...history.state, coOverlay: true }, ''));
  await page.evaluate(() => new Promise(resolve => { addEventListener('popstate', resolve, {once:true}); history.back(); }));
  assert.deepEqual(await deltas(), [-1, 0]);
  // StrictMode remount and page reload retain both directions.
  await move(-1);
  const before = await deltas();
  await page.evaluate(() => tracker.dispose()); await install();
  assert.deepEqual(await deltas(), before);
  await page.reload(); await install();
  assert.deepEqual(await deltas(), before);
  await page.evaluate(() => { history.replaceState({}, '', '/e/test/replaced'); });
  assert.equal(await move(1), '/e/test/branch');
  // Exercise the actual Shell Back callback with the drawer's native-history veto.
  const shell = readFileSync(new URL('../src/Shell.tsx', import.meta.url), 'utf8');
  const callback = shell.match(/const goBack = useCallback\(\(\) => \{([\s\S]*?)\n  \},/)[1];
  await page.addScriptTag({content:`window.navigate = n => history.go(n); window.pageHistory = {get back(){return tracker.delta(-1)}}; window.shellBack = () => {${callback}};`});
  for (const via of ['button', 'keyboard']) {
    await page.evaluate(() => {
      history.pushState({}, '', '/e/test/unsaved');
      history.pushState({...history.state,coDrawer:true}, '');
      window.veto = () => history.pushState({...history.state,coDrawer:true}, '');
      addEventListener('popstate',veto);
      document.body.innerHTML='<button id="back">Back</button><input value="unsaved" />';
      document.querySelector('#back').onclick=shellBack;
      window.keyBack=e=>{if(e.altKey&&e.key==='ArrowLeft'){e.preventDefault();shellBack()}};
      addEventListener('keydown',keyBack);
    });
    const popped=page.waitForEvent('framenavigated');
    if(via==='button')await page.locator('#back').click();else await page.keyboard.press('Alt+ArrowLeft');
    await popped;
    await page.waitForFunction(()=>history.state.coDrawer===true);
    assert.equal(new URL(page.url()).pathname,'/e/test/unsaved');
    assert.equal(await page.locator('input').inputValue(),'unsaved');
    await page.evaluate(()=>{removeEventListener('popstate',veto);removeEventListener('keydown',keyBack)});
  }
  console.log('PASS native browser history: 40 mixed pages, full Back/Forward, branch truncation, overlay replace/close, remount/reload, replacement');
} finally { await browser.close(); }
