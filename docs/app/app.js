/* envConverter UI. All conversion happens here, in the page, through DNEEnv (env-formats.js).
 * In the desktop app, window.go.main.App offers native Open/Save dialogs and window.runtime
 * the clipboard and menu events; in a plain browser the same page falls back to web APIs. */
(function () {
  'use strict';
  const E = window.DNEEnv;
  const $ = (id) => document.getElementById(id);
  const api = () => (window.go && window.go.main && window.go.main.App) || null;
  const rt = () => window.runtime || null;
  const desktop = !!(window.go || /wails/i.test(navigator.userAgent));

  const el = {
    from: $('from'), to: $('to'), detected: $('detected'), opts: $('opts'), input: $('input'), output: $('output'),
    vars: $('vars'), varRows: $('varRows'), nVars: $('nVars'), tabOut: $('tabOut'), tabVars: $('tabVars'),
    values: $('values'), summary: $('summary'), warn: $('warn'), toast: $('toast'), drop: $('drop'),
    allVars: $('allVars'), reveal: $('reveal'),
  };

  // Options some formats take, shown only when that format is the target.
  const OPTIONS = {
    configmap: [{ key: 'name', label: 'ConfigMap name', def: 'app-config' }],
    azurecli: [{ key: 'name', label: 'App name', def: '' }, { key: 'resourceGroup', label: 'Resource group', def: '' }],
    heroku: [{ key: 'app', label: 'App name', def: '' }],
  };
  const FILENAMES = {
    dotenv: '.env', shell: 'env.sh', json: 'env.json', azure: 'appsettings.json', azurecli: 'set-appsettings.sh',
    ecs: 'environment.json', lambda: 'lambda-environment.json', k8s: 'env.yaml', configmap: 'configmap.yaml',
    compose: 'compose-environment.yaml', gcloud: 'set-env-vars.sh', githubactions: 'env.yml',
    terraform: 'environment.tf', systemd: 'environment.conf', heroku: 'heroku-config.sh',
  };
  const SAMPLE = '[\n  { "name": "DATABASE_URL", "value": "postgres://app:secret@db.internal:5432/app", "slotSetting": false },\n' +
    '  { "name": "PORT", "value": "8080", "slotSetting": false },\n' +
    '  { "name": "FEATURE_FLAGS", "value": "search,beta-dashboard", "slotSetting": true },\n' +
    '  { "name": "GREETING", "value": "Hello \\"world\\"", "slotSetting": false }\n]';

  // Only preferences are remembered, never what you paste.
  const prefs = (() => { try { return JSON.parse(localStorage.getItem('envconverter.prefs') || '{}'); } catch (_) { return {}; } })();
  const savePrefs = () => { try { localStorage.setItem('envconverter.prefs', JSON.stringify(prefs)); } catch (_) { /* private mode */ } };

  let parsed = { vars: {}, format: 'unknown', warnings: [] };
  let excluded = new Set();
  let showValues = false;
  let lastInputKeys = '';

  if (desktop && /Mac/.test(navigator.platform || navigator.userAgent)) document.documentElement.classList.add('mac');

  // ----- selects
  const auto = document.createElement('option');
  auto.value = 'auto'; auto.textContent = 'Auto-detect';
  el.from.append(auto);
  for (const f of E.FORMATS) {
    el.from.append(new Option(f.label, f.id));
    el.to.append(new Option(f.label, f.id));
  }
  el.from.value = 'auto';
  el.to.value = E.FORMATS.some((f) => f.id === prefs.to) ? prefs.to : 'dotenv';
  el.values.value = 'keep';

  function renderOptions() {
    el.opts.textContent = '';
    for (const o of OPTIONS[el.to.value] || []) {
      const id = el.to.value + '.' + o.key;            // per format: ConfigMap and Azure CLI both have a "name"
      const input = document.createElement('input');
      input.placeholder = o.label; input.title = o.label; input.spellcheck = false;
      input.value = (prefs.opts && prefs.opts[id]) || o.def;
      input.dataset.key = o.key;
      input.addEventListener('input', () => {
        prefs.opts = prefs.opts || {}; prefs.opts[id] = input.value; savePrefs(); render();
      });
      el.opts.append(input);
    }
  }
  function currentOptions(warnings) {
    const out = { warnings };
    for (const input of el.opts.querySelectorAll('input')) if (input.value.trim()) out[input.dataset.key] = input.value.trim();
    return out;
  }

  // ----- conversion
  function convert() {
    const text = el.input.value;
    if (!text.trim()) {
      parsed = { vars: {}, format: 'unknown', warnings: [] };
      setDetected('waiting for input', '');
      return;
    }
    try {
      parsed = E.parseEnv(text, el.from.value === 'auto' ? undefined : el.from.value);
    } catch (e) {
      parsed = { vars: {}, format: 'unknown', warnings: [e.message] };
    }
    const label = (E.FORMATS.find((f) => f.id === parsed.format) || {}).label;
    if (el.from.value === 'auto') setDetected(parsed.format === 'unknown' ? 'not recognised' : 'detected: ' + label, parsed.format === 'unknown' ? 'off' : 'live');
    else setDetected(parsed.format === 'unknown' ? 'not recognised' : 'reading as ' + label, parsed.format === 'unknown' ? 'off' : 'live');
    // A new set of keys resets which ones are left out.
    const keys = Object.keys(parsed.vars).join('\n');
    if (keys !== lastInputKeys) { excluded = new Set(); lastInputKeys = keys; }
  }

  function selectedVars() {
    const out = {};
    for (const [k, v] of Object.entries(parsed.vars)) {
      if (excluded.has(k)) continue;
      out[k] = el.values.value === 'blank' ? '' : v;
    }
    return out;
  }

  function render() {
    const keys = Object.keys(parsed.vars);
    el.nVars.textContent = String(keys.length);
    const warnings = (parsed.warnings || []).slice();
    if (!el.input.value.trim()) {
      el.output.value = ''; el.output.classList.remove('err');
      el.summary.textContent = 'Paste something to convert.';
    } else if (!keys.length) {
      el.output.value = parsed.format === 'unknown'
        ? "Couldn't tell what format this is. Pick it under From, or check for a typo."
        : 'No variables found in that input.';
      el.output.classList.add('err');
      el.summary.textContent = '0 variables';
    } else {
      const vars = selectedVars();
      const n = Object.keys(vars).length;
      try {
        el.output.value = n ? E.renderEnv(vars, el.to.value, currentOptions(warnings)) : '';
        el.output.classList.remove('err');
      } catch (e) {
        el.output.value = e.message; el.output.classList.add('err');
      }
      const left = keys.length - n;
      el.summary.textContent = `${keys.length} ${keys.length === 1 ? 'variable' : 'variables'}` +
        (left ? ` · ${left} left out` : '') + (el.values.value === 'blank' ? ' · values emptied' : '');
    }
    el.warn.textContent = warnings.join('  ·  ');
    el.warn.title = warnings.join('\n');
    const has = !!el.output.value && !el.output.classList.contains('err');
    $('copy').disabled = !has; $('save').disabled = !has; $('swap').disabled = !has;
    renderVars();
  }

  function renderVars() {
    el.varRows.textContent = '';
    const keys = Object.keys(parsed.vars);
    el.allVars.checked = keys.length > 0 && excluded.size === 0;
    el.allVars.indeterminate = excluded.size > 0 && excluded.size < keys.length;
    for (const k of keys) {
      const tr = document.createElement('tr');
      if (excluded.has(k)) tr.className = 'off';
      const box = document.createElement('input');
      box.type = 'checkbox'; box.checked = !excluded.has(k); box.setAttribute('aria-label', 'Include ' + k);
      box.addEventListener('change', () => { if (box.checked) excluded.delete(k); else excluded.add(k); render(); });
      const td0 = document.createElement('td'); td0.append(box);
      const td1 = document.createElement('td'); td1.className = 'k'; td1.textContent = k;
      const td2 = document.createElement('td'); td2.className = 'v';
      const v = parsed.vars[k];
      td2.textContent = v === '' ? '(empty)' : showValues ? v : '•'.repeat(Math.min(12, Math.max(4, v.length)));
      tr.append(td0, td1, td2);
      el.varRows.append(tr);
    }
  }

  function setDetected(text, cls) { el.detected.textContent = text; el.detected.className = 'chip' + (cls ? ' ' + cls : ''); }
  function update() { convert(); render(); }

  let toastTimer;
  function toast(msg, bad) {
    el.toast.textContent = msg; el.toast.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.toast.className = 'toast'; }, 2200);
  }

  // ----- actions
  async function copy() {
    if (!el.output.value || el.output.classList.contains('err')) return;
    try {
      if (rt() && rt().ClipboardSetText) { if (!(await rt().ClipboardSetText(el.output.value))) throw new Error(); }
      else await navigator.clipboard.writeText(el.output.value);
      toast('Copied');
    } catch (_) { toast("Couldn't copy", true); }
  }

  async function save() {
    if (!el.output.value || el.output.classList.contains('err')) return;
    const name = FILENAMES[el.to.value] || 'environment.txt';
    if (api()) {
      try { const path = await api().Save(name, el.output.value); if (path) toast('Saved'); }
      catch (e) { toast(String(e), true); }
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([el.output.value], { type: 'text/plain' }));
    a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function load(file) {
    if (!file || !file.name) return;
    el.input.value = file.text; el.from.value = 'auto'; update(); el.input.focus();
    toast('Opened ' + file.name);
  }
  async function open() {
    if (api()) {
      try { load(await api().Open()); } catch (e) { toast(String(e), true); }
      return;
    }
    const pick = document.createElement('input');
    pick.type = 'file';
    pick.addEventListener('change', () => pick.files[0] && readBrowserFile(pick.files[0]));
    pick.click();
  }
  function readBrowserFile(f) {
    if (f.size > 5 * 1024 * 1024) { toast('That file is too big for an env file', true); return; }
    f.text().then((text) => load({ name: f.name, text }), () => toast("Couldn't read that file", true));
  }

  function swap() {
    if (!el.output.value || el.output.classList.contains('err')) return;
    const to = el.to.value;
    el.input.value = el.output.value;
    el.from.value = 'auto';
    el.to.value = parsed.format !== 'unknown' && parsed.format !== to ? parsed.format : 'dotenv';
    renderOptions(); update();
  }
  function clear() { el.input.value = ''; el.from.value = 'auto'; update(); el.input.focus(); }

  function showTab(vars) {
    el.tabOut.setAttribute('aria-selected', String(!vars));
    el.tabVars.setAttribute('aria-selected', String(vars));
    el.output.hidden = vars; el.vars.hidden = !vars;
  }

  // ----- wiring
  let typing;
  el.input.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(update, 120); });
  el.from.addEventListener('change', update);
  el.to.addEventListener('change', () => { prefs.to = el.to.value; savePrefs(); renderOptions(); render(); });
  el.values.addEventListener('change', render);
  $('copy').addEventListener('click', copy);
  $('save').addEventListener('click', save);
  $('open').addEventListener('click', open);
  $('swap').addEventListener('click', swap);
  $('clear').addEventListener('click', clear);
  $('sample').addEventListener('click', () => { el.input.value = SAMPLE; el.from.value = 'auto'; update(); });
  el.tabOut.addEventListener('click', () => showTab(false));
  el.tabVars.addEventListener('click', () => showTab(true));
  el.allVars.addEventListener('change', () => { excluded = el.allVars.checked ? new Set() : new Set(Object.keys(parsed.vars)); render(); });
  el.reveal.addEventListener('click', () => { showValues = !showValues; el.reveal.textContent = showValues ? 'Hide values' : 'Show values'; renderVars(); });

  // Tab inserts two spaces in the input instead of leaving it (Shift+Tab still leaves).
  el.input.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault(); document.execCommand('insertText', false, '  ');
    }
  });

  const actions = { open, save, copy, swap, clear };
  if (rt() && rt().EventsOn) {
    rt().EventsOn('menu', (name) => actions[name] && actions[name]());
  } else {
    document.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      const name = k === 'o' ? 'open' : k === 's' ? 'save' : k === 'e' ? 'swap' : k === 'k' ? 'clear' : (k === 'c' && e.shiftKey) ? 'copy' : null;
      if (name) { e.preventDefault(); actions[name](); }
    });
  }

  // Dropping a file: native drop in the app (gives paths), HTML drop in a browser.
  if (rt() && rt().OnFileDrop) {
    rt().OnFileDrop(async (_x, _y, paths) => {
      if (!paths || !paths.length) return;
      try { load(await api().ReadPath(paths[0])); } catch (e) { toast(String(e), true); }
    }, false);
  } else {
    let depth = 0;
    const isFile = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    window.addEventListener('dragenter', (e) => { if (isFile(e)) { depth++; el.drop.hidden = false; } });
    window.addEventListener('dragleave', (e) => { if (isFile(e) && --depth <= 0) { depth = 0; el.drop.hidden = true; } });
    window.addEventListener('dragover', (e) => { if (isFile(e)) e.preventDefault(); });
    window.addEventListener('drop', (e) => {
      if (!isFile(e)) return;
      e.preventDefault(); depth = 0; el.drop.hidden = true;
      if (e.dataTransfer.files[0]) readBrowserFile(e.dataTransfer.files[0]);
    });
  }

  renderOptions();
  update();
  el.input.focus();
  if (api()) api().Version().then((v) => { $('ver').textContent = 'v' + v; }, () => {});
  else $('ver').textContent = 'web version';
})();
