// Tests for web/studio/env-formats.js  — run: node web/studio/env-formats.test.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const E = require(path.join(here, '..', 'frontend', 'env-formats.js'));

let pass = 0;
const failures = [];
const queue = [];
function test(name, fn) { queue.push([name, fn]); }

// ------------------------------------------------------------- dotenv / shell / json
test('detectFormat: dotenv plain KEY=value lines', () => {
  const d = E.detectFormat('FOO=1\nBAR=hello world\n# comment\nBAZ=');
  assert.equal(d.id, 'dotenv');
  assert.equal(typeof d.label, 'string');
  assert.ok(d.confidence > 0.5, 'confidence ' + d.confidence);
});

test('detectFormat: shell export lines', () => {
  const d = E.detectFormat('export FOO=1\nexport BAR="hello world"');
  assert.equal(d.id, 'shell');
  assert.ok(d.confidence > 0.5);
});

test('detectFormat: flat json object', () => {
  assert.equal(E.detectFormat('{"FOO":"1","BAR":"two"}').id, 'json');
});

test('detectFormat: unknown for prose', () => {
  assert.equal(E.detectFormat('the quick brown fox\njumped over').id, 'unknown');
  assert.equal(E.detectFormat('').id, 'unknown');
});

test('parseEnv: dotenv basics, order, empty value, comments', () => {
  const r = E.parseEnv('# head\nA=1\nB = two words \nC=\nD="q #notcomment"\nE=raw # trailing\n');
  assert.equal(r.format, 'dotenv');
  assert.deepEqual(Object.keys(r.vars), ['A', 'B', 'C', 'D', 'E']);
  assert.equal(r.vars.A, '1');
  assert.equal(r.vars.B, 'two words');
  assert.equal(r.vars.C, '');
  assert.equal(r.vars.D, 'q #notcomment');
  assert.equal(r.vars.E, 'raw');
  assert.ok(Array.isArray(r.warnings));
});

test('parseEnv: dotenv double-quoted escapes and single-quoted literals', () => {
  const r = E.parseEnv('A="line1\\nline2"\nB=\'raw\\nliteral\'\nC="say \\"hi\\""');
  assert.equal(r.vars.A, 'line1\nline2');
  assert.equal(r.vars.B, 'raw\\nliteral');
  assert.equal(r.vars.C, 'say "hi"');
});

test('parseEnv: duplicate keys warn, last wins', () => {
  const r = E.parseEnv('A=1\nA=2');
  assert.equal(r.vars.A, '2');
  assert.ok(r.warnings.some(w => /duplicate/i.test(w) && /A/.test(w)), r.warnings.join('|'));
});

test('parseEnv: shell export with single quotes and embedded quote', () => {
  const r = E.parseEnv("export A='it'\\''s'\nexport B=plain\nexport C=''");
  assert.equal(r.format, 'shell');
  assert.equal(r.vars.A, "it's");
  assert.equal(r.vars.B, 'plain');
  assert.equal(r.vars.C, '');
});

test('parseEnv: json, non-string values coerced, nested skipped with warning', () => {
  const r = E.parseEnv('{"A":"1","N":5,"B":true,"OBJ":{"x":1}}');
  assert.equal(r.format, 'json');
  assert.deepEqual(r.vars, { A: '1', N: '5', B: 'true' });
  assert.ok(r.warnings.some(w => /OBJ/.test(w)), r.warnings.join('|'));
});

test('renderEnv: dotenv quotes only when needed, keys never quoted', () => {
  const out = E.renderEnv({ A: '1', B: 'two words', C: '', D: 'has"quote' }, 'dotenv');
  const lines = out.split('\n');
  assert.equal(lines[0], 'A=1');
  assert.equal(lines[1], 'B="two words"');
  assert.equal(lines[2], 'C=');
  assert.equal(lines[3], 'D="has\\"quote"');
});

test('renderEnv: shell single-quotes and escapes embedded quotes', () => {
  const out = E.renderEnv({ A: 'plain', B: "it's", C: '' }, 'shell');
  assert.equal(out, "export A=plain\nexport B='it'\\''s'\nexport C=''");
});

test('renderEnv: json is flat and pretty', () => {
  const out = E.renderEnv({ A: '1', B: 'x' }, 'json');
  assert.deepEqual(JSON.parse(out), { A: '1', B: 'x' });
  assert.ok(out.includes('\n'), 'should be pretty-printed');
});

test('renderEnv: unknown format id throws', () => {
  assert.throws(() => E.renderEnv({ A: '1' }, 'nope'), /nope/);
});

// ------------------------------------------------------------- azure / ecs / lambda / azurecli
test('detectFormat: azure vs ecs distinguished by slotSetting', () => {
  assert.equal(E.detectFormat('[{"name":"A","value":"1","slotSetting":false}]').id, 'azure');
  assert.equal(E.detectFormat('[{"name":"A","value":"1"},{"name":"B","value":"2"}]').id, 'ecs');
});

test('detectFormat: lambda Variables wrapper', () => {
  assert.equal(E.detectFormat('{"Variables":{"A":"1"}}').id, 'lambda');
});

test('detectFormat: azure cli command', () => {
  assert.equal(E.detectFormat('az webapp config appsettings set --name app -g rg --settings A="1"').id, 'azurecli');
});

test('parseEnv: azure tolerates missing slotSetting and unknown fields', () => {
  const r = E.parseEnv('[{"name":"A","value":"1"},{"name":"B","value":"2","slotSetting":false,"extra":9},{"name":"C","value":""}]', 'azure');
  assert.deepEqual(r.vars, { A: '1', B: '2', C: '' });
  assert.equal(r.warnings.length, 0, r.warnings.join('|'));
});

test('parseEnv: azure warns when slotSetting:true is dropped', () => {
  const r = E.parseEnv('[{"name":"A","value":"1","slotSetting":true},{"name":"B","value":"2","slotSetting":true},{"name":"C","value":"3","slotSetting":true}]');
  assert.equal(r.format, 'azure');
  assert.deepEqual(Object.keys(r.vars), ['A', 'B', 'C']);
  assert.ok(r.warnings.some(w => /slotSetting:true was dropped for 3 keys/.test(w)), r.warnings.join('|'));
});

test('parseEnv: ecs list, order preserved', () => {
  const r = E.parseEnv('[{"name":"Z","value":"1"},{"name":"A","value":"2"}]');
  assert.equal(r.format, 'ecs');
  assert.deepEqual(Object.keys(r.vars), ['Z', 'A']);
});

test('parseEnv: lambda', () => {
  const r = E.parseEnv('{"Variables":{"A":"1","B":""}}');
  assert.equal(r.format, 'lambda');
  assert.deepEqual(r.vars, { A: '1', B: '' });
});

test('renderEnv: azure / ecs / lambda shapes', () => {
  const v = { A: '1', B: 'two words' };
  assert.deepEqual(JSON.parse(E.renderEnv(v, 'azure')), [
    { name: 'A', value: '1', slotSetting: false },
    { name: 'B', value: 'two words', slotSetting: false }
  ]);
  assert.deepEqual(JSON.parse(E.renderEnv(v, 'ecs')), [{ name: 'A', value: '1' }, { name: 'B', value: 'two words' }]);
  assert.deepEqual(JSON.parse(E.renderEnv(v, 'lambda')), { Variables: { A: '1', B: 'two words' } });
});

test('renderEnv: azurecli emits the --settings form, parses back', () => {
  const out = E.renderEnv({ A: '1', B: 'two words' }, 'azurecli');
  assert.ok(out.startsWith('az webapp config appsettings set'), out);
  assert.ok(out.includes('--settings A="1" B="two words"'), out);
  assert.deepEqual(E.parseEnv(out).vars, { A: '1', B: 'two words' });
});

// --------------------------------------------- k8s / configmap / compose / githubactions
test('detectFormat: k8s env list, configmap, compose, github actions', () => {
  assert.equal(E.detectFormat('- name: A\n  value: "1"\n- name: B\n  value: "2"').id, 'k8s');
  assert.equal(E.detectFormat('apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-config\ndata:\n  A: "1"').id, 'configmap');
  assert.equal(E.detectFormat('environment:\n  A: "1"\n  B: "2"').id, 'compose');
  assert.equal(E.detectFormat('env:\n  A: "1"\n  B: "2"').id, 'githubactions');
});

test('parseEnv: k8s skips valueFrom/secretKeyRef and warns naming the keys', () => {
  const src = [
    '- name: PLAIN',
    '  value: "ok"',
    '- name: DB_PASSWORD',
    '  valueFrom:',
    '    secretKeyRef:',
    '      name: db',
    '      key: password',
    '- name: POD_IP',
    '  valueFrom:',
    '    fieldRef:',
    '      fieldPath: status.podIP',
    '- name: AFTER',
    '  value: "yes"'
  ].join('\n');
  const r = E.parseEnv(src);
  assert.equal(r.format, 'k8s');
  assert.deepEqual(r.vars, { PLAIN: 'ok', AFTER: 'yes' });
  const w = r.warnings.join(' | ');
  assert.ok(/valueFrom|secretKeyRef/.test(w), w);
  assert.ok(/DB_PASSWORD/.test(w) && /POD_IP/.test(w), w);
});

test('parseEnv: k8s empty value and block scalar', () => {
  const r = E.parseEnv('- name: EMPTY\n  value: ""\n- name: MULTI\n  value: |-\n    one\n    two', 'k8s');
  assert.equal(r.vars.EMPTY, '');
  assert.equal(r.vars.MULTI, 'one\ntwo');
});

test('parseEnv: configmap reads the data block only', () => {
  const r = E.parseEnv('apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: other-name\ndata:\n  A: "1"\n  B: "two words"\n  C: ""');
  assert.equal(r.format, 'configmap');
  assert.deepEqual(r.vars, { A: '1', B: 'two words', C: '' });
});

test('parseEnv: compose accepts both map and list style', () => {
  assert.deepEqual(E.parseEnv('environment:\n  A: "1"\n  B: "x y"', 'compose').vars, { A: '1', B: 'x y' });
  assert.deepEqual(E.parseEnv('environment:\n  - A=1\n  - B=x y\n  - C=', 'compose').vars, { A: '1', B: 'x y', C: '' });
});

test('renderEnv: configmap name is configurable and defaults to app-config', () => {
  const d = E.renderEnv({ A: '1' }, 'configmap');
  assert.ok(d.startsWith('apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-config\ndata:\n'), JSON.stringify(d));
  assert.ok(E.renderEnv({ A: '1' }, 'configmap', { name: 'my-cfg' }).includes('name: my-cfg'));
});

test('renderEnv: k8s / compose / githubactions shapes', () => {
  assert.equal(E.renderEnv({ A: '1' }, 'k8s'), '- name: A\n  value: "1"');
  assert.equal(E.renderEnv({ A: 'x y' }, 'compose'), 'environment:\n  A: "x y"');
  assert.equal(E.renderEnv({ A: 'x y' }, 'githubactions'), 'env:\n  A: "x y"');
});

// ----------------------------------------- gcloud / terraform / systemd / heroku
test('detectFormat: gcloud, heroku, systemd, terraform', () => {
  assert.equal(E.detectFormat('gcloud run deploy svc --set-env-vars A=1,B=2').id, 'gcloud');
  assert.equal(E.detectFormat('heroku config:set A=1 B=2').id, 'heroku');
  assert.equal(E.detectFormat('Environment="A=1"\nEnvironment="B=two words"').id, 'systemd');
  assert.equal(E.detectFormat('environment {\n  variables = {\n    A = "1"\n  }\n}').id, 'terraform');
});

test('renderEnv: gcloud plain comma form, round-trips', () => {
  const out = E.renderEnv({ A: '1', B: '2' }, 'gcloud');
  assert.equal(out, '--set-env-vars A=1,B=2');
  assert.deepEqual(E.parseEnv(out).vars, { A: '1', B: '2' });
});

test('renderEnv: gcloud uses the ^@^ custom delimiter when a value has a comma', () => {
  const vars = { LIST: 'a,b,c', OTHER: 'x' };
  const out = E.renderEnv(vars, 'gcloud');
  assert.ok(out.includes('^@^'), out);
  assert.ok(/LIST=a,b,c@OTHER=x/.test(out), out);
  assert.deepEqual(E.parseEnv(out, 'gcloud').vars, vars);
});

test('renderEnv: gcloud reports newline values as unrepresentable', () => {
  const warnings = [];
  E.renderEnv({ A: 'one\ntwo' }, 'gcloud', { warnings });
  assert.ok(warnings.some(w => /newline/i.test(w) && /A/.test(w)), warnings.join('|'));
});

test('renderEnv/parseEnv: systemd', () => {
  const out = E.renderEnv({ A: '1', B: 'two words', C: '', D: 'say "hi"' }, 'systemd');
  assert.equal(out.split('\n')[0], 'Environment="A=1"');
  assert.equal(out.split('\n')[2], 'Environment="C="');
  assert.deepEqual(E.parseEnv(out).vars, { A: '1', B: 'two words', C: '', D: 'say "hi"' });
});

test('parseEnv: systemd ignores EnvironmentFile with a warning', () => {
  const r = E.parseEnv('EnvironmentFile=/etc/default/app\nEnvironment="A=1"');
  assert.equal(r.format, 'systemd');
  assert.deepEqual(r.vars, { A: '1' });
  assert.ok(r.warnings.some(w => /EnvironmentFile/.test(w)), r.warnings.join('|'));
});

test('renderEnv/parseEnv: terraform block shape and ${} escaping', () => {
  const out = E.renderEnv({ A: '1', B: 'cost ${x}' }, 'terraform');
  assert.ok(out.startsWith('environment {\n  variables = {\n'), JSON.stringify(out));
  assert.ok(out.includes('    A = "1"'), out);
  assert.ok(out.includes('$${x}'), out);
  assert.deepEqual(E.parseEnv(out).vars, { A: '1', B: 'cost ${x}' });
});

test('renderEnv/parseEnv: heroku config:set with shell quoting', () => {
  const out = E.renderEnv({ A: '1', B: "it's a test" }, 'heroku');
  assert.ok(out.startsWith('heroku config:set '), out);
  assert.deepEqual(E.parseEnv(out).vars, { A: '1', B: "it's a test" });
});

// ---------------------------------------------------------------- round-trip matrix
const NASTY = 'a b=c #d "dq" \'sq\' , x';
const ALL_IDS = E.FORMATS.map(f => f.id);

test('FORMATS table covers every id exactly once with a label', () => {
  assert.equal(ALL_IDS.length, 15);
  assert.equal(new Set(ALL_IDS).size, 15);
  for (const f of E.FORMATS) assert.ok(f.label && typeof f.label === 'string', f.id);
});

test('round trip: nasty value survives render+parse in every format', () => {
  const vars = { SIMPLE: 'plain', NASTY, EMPTY: '', EQ: 'k=v', HASH: '#1' };
  const seed = E.parseEnv(E.renderEnv(vars, 'dotenv'), 'dotenv');
  assert.deepEqual(seed.vars, vars, 'dotenv seed');
  for (const id of ALL_IDS) {
    const rendered = E.renderEnv(seed.vars, id);
    const back = E.parseEnv(rendered, id);
    assert.deepEqual(back.vars, vars, id + ' round trip failed:\n' + rendered + '\n--> ' + JSON.stringify(back.vars));
    assert.deepEqual(Object.keys(back.vars), Object.keys(vars), id + ' lost key order');
  }
});

test('round trip: newline values survive everywhere except gcloud (warned)', () => {
  const vars = { MULTI: 'line1\nline2\nline3', PEM: '-----BEGIN-----\nabc\n-----END-----' };
  const lossy = ['gcloud'];
  for (const id of ALL_IDS) {
    const warnings = [];
    const rendered = E.renderEnv(vars, id, { warnings });
    if (lossy.includes(id)) {
      assert.ok(warnings.length, id + ' should warn about newlines');
      continue;
    }
    const back = E.parseEnv(rendered, id);
    assert.deepEqual(back.vars, vars, id + ' newline round trip failed:\n' + rendered);
  }
});

test('round trip: detection survives a render of the nasty map for every format', () => {
  const vars = { A: 'plain', B: NASTY };
  for (const id of ALL_IDS) {
    const rendered = E.renderEnv(vars, id);
    const d = E.detectFormat(rendered);
    assert.equal(d.id, id, id + ' was detected as ' + d.id + ':\n' + rendered);
    assert.deepEqual(E.parseEnv(rendered).vars, vars, id + ' auto-parse mismatch');
  }
});

test('round trip: empty-value-only map is not dropped by any format', () => {
  const vars = { A: '', B: '' };
  for (const id of ALL_IDS) {
    const back = E.parseEnv(E.renderEnv(vars, id), id);
    assert.deepEqual(back.vars, vars, id + ' dropped empty values');
  }
});

test('renderEnv: empty map produces parseable output for every format', () => {
  for (const id of ALL_IDS) {
    const out = E.renderEnv({}, id);
    assert.equal(typeof out, 'string');
    assert.deepEqual(E.parseEnv(out, id).vars, {}, id);
  }
});

// ---------------------------------------------------------------- run
(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); pass++; }
    catch (e) { failures.push([name, e]); }
  }
  for (const [name, e] of failures) console.error('FAIL  ' + name + '\n      ' + String(e.message).split('\n').join('\n      '));
  console.log(`\n${pass} passed, ${failures.length} failed, ${queue.length} total`);
  process.exit(failures.length ? 1 : 0);
})();
