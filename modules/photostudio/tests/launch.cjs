// SPDX-License-Identifier: AGPL-3.0-or-later
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const assert = require('node:assert/strict');
const source = readFileSync(require('node:path').join(__dirname, '../ui/app.js'), 'utf8');
async function scenario(params, installed, fail = false) {
  const elements = Object.fromEntries(['open','msg','file','agent'].map(id => [id, {}]));
  const calls = [];
  runInNewContext(source, {
    document: { getElementById: id => elements[id] },
    coExt: { ready: Promise.resolve({params}), title() {}, async call(op, args) {
      calls.push({op,args});
      if (op === 'ps_status') return {installed};
      if (fail) throw new Error('launch failed');
      return {ok:true};
    }}
  });
  await new Promise(resolve => setImmediate(resolve));
  return {elements, calls};
}
(async () => {
  let r = await scenario({}, true);
  assert.deepEqual(r.calls.map(x => x.op), ['ps_status','ps_open']);
  assert.equal(r.elements.open.disabled, false);
  r = await scenario({path:'projects/test/photo.jpg'}, true);
  assert.equal(r.calls[1].args.path, 'projects/test/photo.jpg');
  r = await scenario({}, false);
  assert.deepEqual(r.calls.map(x => x.op), ['ps_status']);
  r = await scenario({}, true, true);
  assert.match(r.elements.msg.textContent, /launch failed/);
  assert.equal(r.elements.open.disabled, false);
  console.log('PhotoStudio automatic launch: 4 scenarios passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
