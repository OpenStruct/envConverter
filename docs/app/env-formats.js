/*!
 * DNEEnv — platform environment-variable format engine for DevNoEngine Studio.
 *
 * Paste environment config in any common platform format; detect what it is,
 * parse it to a canonical ordered map of KEY -> string, and re-render it as
 * any other platform's format.
 *
 * Dependency-free ES2020. Works as a plain browser script (window.DNEEnv)
 * and as a CommonJS module (require('./env-formats.js')).
 */

/* =========================================================================
 * 0. format table
 * ========================================================================= */

/**
 * Every supported format id, in dropdown order, with its human label.
 * `renderOnly` formats cannot be parsed losslessly (best-effort parse only).
 */
const FORMATS = [
  { id: 'dotenv',        label: 'dotenv (.env)' },
  { id: 'shell',         label: 'Shell (export)' },
  { id: 'json',          label: 'JSON (flat object)' },
  { id: 'azure',         label: 'Azure App Service (Advanced Edit)' },
  { id: 'azurecli',      label: 'Azure CLI (az webapp appsettings)' },
  { id: 'ecs',           label: 'AWS ECS task definition' },
  { id: 'lambda',        label: 'AWS Lambda (Variables)' },
  { id: 'k8s',           label: 'Kubernetes container env' },
  { id: 'configmap',     label: 'Kubernetes ConfigMap' },
  { id: 'compose',       label: 'Docker Compose (environment:)' },
  { id: 'gcloud',        label: 'gcloud / Cloud Run (--set-env-vars)' },
  { id: 'githubactions', label: 'GitHub Actions (env:)' },
  { id: 'terraform',     label: 'Terraform (environment block)' },
  { id: 'systemd',       label: 'systemd (Environment=)' },
  { id: 'heroku',        label: 'Heroku CLI (config:set)' }
];

const LABELS = {};
for (const f of FORMATS) LABELS[f.id] = f.label;
LABELS.unknown = 'Unknown';

/* =========================================================================
 * 1. small shared helpers
 * ========================================================================= */

function str(v) {
  if (v === null || v === undefined) return '';
  return typeof v === 'string' ? v : String(v);
}

function text(v) {
  return String(v == null ? '' : v).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/** Ordered canonical map builder that records duplicate-key collisions. */
function Collector() {
  this.vars = {};
  this.warnings = [];
  this.dupes = [];
}
Collector.prototype.put = function (key, value) {
  const k = String(key);
  if (Object.prototype.hasOwnProperty.call(this.vars, k) && this.dupes.indexOf(k) < 0) this.dupes.push(k);
  this.vars[k] = str(value);
};
Collector.prototype.warn = function (msg) {
  if (msg && this.warnings.indexOf(msg) < 0) this.warnings.push(msg);
};
Collector.prototype.done = function () {
  if (this.dupes.length) {
    this.warnings.push('duplicate key' + (this.dupes.length > 1 ? 's' : '') + ' ' +
      this.dupes.join(', ') + ' — the last value wins');
  }
  return this;
};

function plural(n, one, many) { return n === 1 ? one : (many || one + 's'); }

function nameList(keys, max) {
  const m = max || 6;
  return keys.length > m ? keys.slice(0, m).join(', ') + ', … (' + keys.length + ' total)' : keys.join(', ');
}

/* ------------------------------------------------------- C-style escaping */

function escapeC(v) {
  return v
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

function unescapeC(v) {
  let out = '';
  for (let i = 0; i < v.length; i++) {
    if (v[i] !== '\\' || i + 1 >= v.length) { out += v[i]; continue; }
    const c = v[++i];
    if (c === 'n') out += '\n';
    else if (c === 'r') out += '\r';
    else if (c === 't') out += '\t';
    else if (c === '0') out += '\0';
    else if (c === 'u') { out += String.fromCharCode(parseInt(v.substr(i + 1, 4), 16) || 0); i += 4; }
    else out += c;
  }
  return out;
}

/* ------------------------------------------------------------ shell words */

const SHELL_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** POSIX-safe quoting: prefer bare, else single quotes with '\'' escaping. */
function shellQuote(v) {
  if (v === '') return "''";
  if (SHELL_SAFE.test(v)) return v;
  return "'" + v.replace(/'/g, "'\\''") + "'";
}

/** Scan one shell word starting at `i`; understands '…', "…" and backslashes. */
function scanShellWord(s, i) {
  let out = '', any = false;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\n') break;
    any = true;
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) { out += s.slice(i + 1); i = s.length; } else { out += s.slice(i + 1, j); i = j + 1; }
      continue;
    }
    if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length && '"\\$`\n'.indexOf(s[i + 1]) >= 0) {
          if (s[i + 1] !== '\n') out += s[i + 1];
          i += 2;
          continue;
        }
        out += s[i++];
      }
      i++;
      continue;
    }
    if (c === '\\' && i + 1 < s.length) {
      if (s[i + 1] !== '\n') out += s[i + 1];
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return { value: out, end: i, any };
}

/** Split a (possibly multi-line, possibly continued) command into words. */
function shellWords(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\n') { i++; continue; }
    if (c === '\\' && s[i + 1] === '\n') { i += 2; continue; }
    if (c === '#' && (i === 0 || ' \t\n'.indexOf(s[i - 1]) >= 0)) {
      const nl = s.indexOf('\n', i);
      i = nl < 0 ? s.length : nl + 1;
      continue;
    }
    const w = scanShellWord(s, i);
    if (!w.any) { i++; continue; }
    out.push(w.value);
    i = w.end;
  }
  return out;
}

/* ------------------------------------------------------------ YAML scalars */

/**
 * Render a value as a YAML scalar. We always double-quote: a JSON string is a
 * valid YAML 1.2 double-quoted scalar, which keeps `#`, `:`, quotes, leading
 * whitespace and newlines unambiguous in every target.
 */
function yamlScalar(v) { return JSON.stringify(v); }

/** Parse a YAML scalar token (double-quoted, single-quoted, or plain). */
function parseYamlScalar(tok) {
  const t = tok.trim();
  if (t === '') return '';
  if (t[0] === '"') {
    try { return JSON.parse(t); } catch (e) { /* fall through */ }
    return unescapeC(t.replace(/^"/, '').replace(/"$/, ''));
  }
  if (t[0] === "'") return t.replace(/^'/, '').replace(/'$/, '').replace(/''/g, "'");
  if (t === '~' || t === 'null') return '';
  // plain scalar: a ` #` run starts a comment
  return t.replace(/\s+#.*$/, '').trim();
}

/* =========================================================================
 * 2. dotenv / shell
 * ========================================================================= */

const ASSIGN_RE = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*=/;

/**
 * Parse `KEY=value` style text (dotenv and `export KEY=value` share this).
 * Quoted values may span lines, so we scan the whole text, not line by line.
 */
function parseDotenvLike(src, col) {
  const s = text(src);
  let i = 0;
  while (i <= s.length) {
    const nl = s.indexOf('\n', i);
    const lineEnd = nl < 0 ? s.length : nl;
    const line = s.slice(i, lineEnd);
    if (line.trim() === '' || /^[ \t]*#/.test(line)) { i = lineEnd + 1; continue; }
    const m = ASSIGN_RE.exec(line);
    if (!m) { i = lineEnd + 1; continue; }
    const key = m[1];
    let p = i + m[0].length;
    while (s[p] === ' ' || s[p] === '\t') p++;
    const q = s[p];
    if (q === '"' || q === "'") {
      let j = p + 1, raw = '';
      while (j < s.length) {
        if (q === '"' && s[j] === '\\' && j + 1 < s.length) { raw += s[j] + s[j + 1]; j += 2; continue; }
        if (s[j] === q) break;
        raw += s[j++];
      }
      col.put(key, q === '"' ? unescapeC(raw) : raw);
      const after = s.indexOf('\n', j);
      i = after < 0 ? s.length + 1 : after + 1;
      continue;
    }
    col.put(key, s.slice(p, lineEnd).replace(/\s+#.*$/, '').trim());
    i = lineEnd + 1;
  }
  return col;
}

function parseDotenv(src) { return parseDotenvLike(src, new Collector()).done(); }

/**
 * Parse `export KEY=value` with real shell word semantics, so concatenated
 * quoting such as `'it'\''s'` resolves the way a shell would.
 */
function parseShell(src) {
  const s = text(src);
  const col = new Collector();
  let i = 0;
  while (i <= s.length) {
    const nl = s.indexOf('\n', i);
    const lineEnd = nl < 0 ? s.length : nl;
    const line = s.slice(i, lineEnd);
    if (line.trim() === '' || /^[ \t]*#/.test(line)) { i = lineEnd + 1; continue; }
    const m = ASSIGN_RE.exec(line);
    if (!m) { i = lineEnd + 1; continue; }
    const w = scanShellWord(s, i + m[0].length);
    col.put(m[1], w.value);
    const after = s.indexOf('\n', w.end);
    i = after < 0 ? s.length + 1 : after + 1;
  }
  return col.done();
}

function renderDotenv(vars) {
  return Object.keys(vars).map(k => {
    const v = str(vars[k]);
    return k + '=' + (dotenvNeedsQuote(v) ? '"' + escapeC(v) + '"' : v);
  }).join('\n');
}

function dotenvNeedsQuote(v) {
  if (v === '') return false;
  return /[\s"'`$\\!*?&|<>(){};#]/.test(v);
}

function renderShell(vars) {
  return Object.keys(vars).map(k => 'export ' + k + '=' + shellQuote(str(vars[k]))).join('\n');
}

/* =========================================================================
 * 3. JSON-shaped formats: json, azure, ecs, lambda
 * ========================================================================= */

function tryJson(src) {
  const t = text(src).trim();
  if (!t || (t[0] !== '{' && t[0] !== '[')) return undefined;
  try { return JSON.parse(t); } catch (e) { return undefined; }
}

function flatJsonInto(obj, col, where) {
  const skipped = [];
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v !== null && typeof v === 'object') { skipped.push(k); continue; }
    col.put(k, typeof v === 'boolean' || typeof v === 'number' ? String(v) : str(v));
  }
  if (skipped.length) {
    col.warn('nested object/array ' + plural(skipped.length, 'value', 'values') + ' cannot be ' +
      'represented as plain environment ' + plural(skipped.length, 'value', 'values') +
      ' and ' + plural(skipped.length, 'was', 'were') + ' skipped' + (where ? ' in ' + where : '') +
      ': ' + nameList(skipped));
  }
  return col;
}

function parseFlatJson(src) {
  const data = tryJson(src);
  const col = new Collector();
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    col.warn('input is not a flat JSON object');
    return col.done();
  }
  return flatJsonInto(data, col).done();
}

function renderFlatJson(vars) {
  const out = {};
  for (const k of Object.keys(vars)) out[k] = str(vars[k]);
  return JSON.stringify(out, null, 2);
}

/** Azure App Service "Advanced edit" / ECS container `environment` list. */
function parseNameValueList(src, opts) {
  const o = opts || {};
  const data = tryJson(src);
  const col = new Collector();
  if (!Array.isArray(data)) {
    col.warn('input is not a JSON array of {name, value} objects');
    return col.done();
  }
  const slotted = [];
  const skipped = [];
  for (const entry of data) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const name = entry.name !== undefined ? entry.name : entry.Name;
    if (name === undefined || name === null || name === '') continue;
    let value = entry.value !== undefined ? entry.value : entry.Value;
    if (value !== null && typeof value === 'object') { skipped.push(String(name)); continue; }
    if (value === undefined) value = '';
    if (entry.slotSetting === true || entry.SlotSetting === true) slotted.push(String(name));
    col.put(String(name), typeof value === 'boolean' || typeof value === 'number' ? String(value) : str(value));
  }
  if (slotted.length && o.slotSetting !== false) {
    col.warn('slotSetting:true was dropped for ' + slotted.length + ' ' +
      plural(slotted.length, 'key') + ': ' + nameList(slotted));
  }
  if (skipped.length) {
    col.warn('entries with a non-literal value (valueFrom / secretKeyRef style) cannot be ' +
      'represented as plain values and were skipped: ' + nameList(skipped));
  }
  return col.done();
}

function renderAzure(vars) {
  return JSON.stringify(Object.keys(vars).map(k => ({
    name: k, value: str(vars[k]), slotSetting: false
  })), null, 2);
}

function renderEcs(vars) {
  return JSON.stringify(Object.keys(vars).map(k => ({ name: k, value: str(vars[k]) })), null, 2);
}

function parseLambda(src) {
  const data = tryJson(src);
  const col = new Collector();
  const bag = data && typeof data === 'object' && !Array.isArray(data)
    ? (data.Variables || data.variables || (data.Environment && (data.Environment.Variables || data.Environment.variables)))
    : null;
  if (!bag || typeof bag !== 'object' || Array.isArray(bag)) {
    col.warn('input is not a Lambda environment object ({"Variables": {…}})');
    return col.done();
  }
  return flatJsonInto(bag, col, 'Variables').done();
}

function renderLambda(vars) {
  const out = {};
  for (const k of Object.keys(vars)) out[k] = str(vars[k]);
  return JSON.stringify({ Variables: out }, null, 2);
}

/* =========================================================================
 * 4. YAML-shaped formats: k8s, configmap, compose, githubactions
 * ========================================================================= */

/** Read an indented `KEY: value` / `- KEY=value` block that follows `header:`. */
function parseYamlMapBlock(src, headerRe, col) {
  const lines = text(src).split('\n');
  let start = -1, headerIndent = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = headerRe.exec(lines[i]);
    if (m) { start = i + 1; headerIndent = lines[i].match(/^\s*/)[0].replace(/\t/g, '  ').length; break; }
  }
  if (start < 0) {
    col.warn('no matching block header was found in the input');
    return col.done();
  }
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const indent = line.match(/^\s*/)[0].replace(/\t/g, '  ').length;
    if (indent <= headerIndent) break;
    const body = line.trim();
    if (body[0] === '#') continue;
    if (body[0] === '-') {
      // list style:  - KEY=value   or   - KEY
      const item = body.slice(1).trim();
      const eq = item.indexOf('=');
      if (eq < 0) col.put(item, '');
      else col.put(item.slice(0, eq).trim(), parseYamlScalar(item.slice(eq + 1)));
      continue;
    }
    const colon = body.indexOf(':');
    if (colon < 0) continue;
    const key = body.slice(0, colon).trim().replace(/^["']|["']$/g, '');
    const rest = body.slice(colon + 1).trim();
    const block = readBlockScalar(lines, i, indent, rest);
    if (block) { col.put(key, block.value); i = block.end; continue; }
    col.put(key, parseYamlScalar(rest));
  }
  return col.done();
}

/** Support `|`, `|-`, `>` block scalars so multi-line values survive. */
function readBlockScalar(lines, i, indent, head) {
  const m = /^([|>])([+-]?)\s*$/.exec(head);
  if (!m) return null;
  const keepNewline = m[2] !== '-';
  const fold = m[1] === '>';
  const parts = [];
  let j = i + 1;
  let inner = -1;
  for (; j < lines.length; j++) {
    const line = lines[j];
    if (line.trim() === '') { parts.push(''); continue; }
    const ind = line.match(/^\s*/)[0].replace(/\t/g, '  ').length;
    if (ind <= indent) break;
    if (inner < 0) inner = ind;
    parts.push(line.replace(new RegExp('^\\s{0,' + inner + '}'), ''));
  }
  while (parts.length && parts[parts.length - 1] === '') parts.pop();
  let value = parts.join(fold ? ' ' : '\n');
  if (keepNewline && value !== '') value += '\n';
  return { value, end: j - 1 };
}

function parseK8s(src) {
  const lines = text(src).split('\n');
  const col = new Collector();
  const skipped = [];
  let name = null, got = false, pending = false, itemIndent = -1;
  const flush = () => {
    if (name !== null) {
      if (pending) skipped.push(name);
      else if (!got) col.put(name, '');
    }
    name = null; got = false; pending = false;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    const indent = line.match(/^\s*/)[0].replace(/\t/g, '  ').length;
    const body = line.trim();
    const dash = /^-\s*(.*)$/.exec(body);
    const content = dash ? dash[1] : body;
    if (dash) {
      flush();
      // the item's own keys live where the text after "- " starts
      itemIndent = line.length - content.length;
    } else if (itemIndent >= 0 && indent > itemIndent) {
      continue;              // nested under valueFrom/resourceFieldRef/etc.
    } else if (itemIndent >= 0 && indent < itemIndent) {
      flush();
      itemIndent = -1;
    }
    const nm = /^name\s*:\s*(.*)$/.exec(content);
    if (nm) {
      if (!dash) { flush(); itemIndent = indent; }
      name = parseYamlScalar(nm[1]);
      continue;
    }
    if (name === null) continue;
    const vm = /^value\s*:\s*(.*)$/.exec(content);
    if (vm) {
      const block = readBlockScalar(lines, i, indent, vm[1].trim());
      if (block) { col.put(name, block.value); i = block.end; } else { col.put(name, parseYamlScalar(vm[1])); }
      got = true;
      continue;
    }
    if (/^valueFrom\s*:/.test(content)) { pending = true; continue; }
  }
  flush();
  if (skipped.length) {
    col.warn('valueFrom/secretKeyRef ' + plural(skipped.length, 'entry', 'entries') +
      ' cannot be represented as plain values and ' + plural(skipped.length, 'was', 'were') +
      ' skipped: ' + nameList(skipped));
  }
  return col.done();
}

function renderK8s(vars) {
  return Object.keys(vars).map(k => '- name: ' + k + '\n  value: ' + yamlScalar(str(vars[k]))).join('\n');
}

function renderConfigMap(vars, opts) {
  const name = (opts && opts.name) || 'app-config';
  const body = Object.keys(vars).map(k => '  ' + k + ': ' + yamlScalar(str(vars[k]))).join('\n');
  return 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ' + name + '\ndata:' +
    (body ? '\n' + body : ' {}');
}

function parseConfigMap(src) {
  return parseYamlMapBlock(src, /^\s*data\s*:\s*$/, new Collector());
}

function renderCompose(vars) {
  const body = Object.keys(vars).map(k => '  ' + k + ': ' + yamlScalar(str(vars[k]))).join('\n');
  return 'environment:' + (body ? '\n' + body : ' {}');
}

function parseCompose(src) {
  return parseYamlMapBlock(src, /^\s*environment\s*:\s*$/, new Collector());
}

function renderGithubActions(vars) {
  const body = Object.keys(vars).map(k => '  ' + k + ': ' + yamlScalar(str(vars[k]))).join('\n');
  return 'env:' + (body ? '\n' + body : ' {}');
}

function parseGithubActions(src) {
  return parseYamlMapBlock(src, /^\s*env\s*:\s*$/, new Collector());
}

/* =========================================================================
 * 5. CLI / config formats: gcloud, azurecli, heroku, systemd, terraform
 * ========================================================================= */

/**
 * Cloud Run / gcloud `--set-env-vars`.
 *
 * gcloud splits the list on commas, so a value containing a comma MUST use the
 * custom-delimiter form: a leading `^DELIM^` picks another separator. We use
 * `^@^` (i.e. `--set-env-vars ^@^A=a,b@B=c`). The whole argument is wrapped in
 * shell single quotes when it contains characters a shell would otherwise eat.
 */
function renderGcloud(vars, opts) {
  const keys = Object.keys(vars);
  const values = keys.map(k => str(vars[k]));
  const needsDelim = values.some(v => v.indexOf(',') >= 0);
  const delim = needsDelim ? '@' : ',';
  const usable = needsDelim && values.some(v => v.indexOf('@') >= 0);
  const d = usable ? '|' : delim;
  const body = keys.map((k, i) => k + '=' + values[i]).join(needsDelim ? d : ',');
  const arg = (needsDelim ? '^' + d + '^' : '') + body;
  const nl = keys.filter((k, i) => /[\n\r]/.test(values[i]));
  if (nl.length) {
    warnTo(opts, 'gcloud: ' + nl.length + ' ' + plural(nl.length, 'value') +
      ' ' + plural(nl.length, 'contains', 'contain') +
      ' newlines, which --set-env-vars cannot carry reliably: ' + nameList(nl) +
      '. Set those with a YAML env file (--env-vars-file) instead.');
  }
  const quoted = /[\s"'`$\\!*?&|<>(){};#]/.test(arg) ? shellQuote(arg) : arg;
  return '--set-env-vars ' + quoted;
}

function parseGcloud(src) {
  const col = new Collector();
  const words = shellWords(text(src));
  const payloads = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === '--set-env-vars' || w === '--update-env-vars' || w === '--set-build-env-vars') {
      if (i + 1 < words.length) payloads.push(words[++i]);
    } else if (/^--(?:set|update)(?:-build)?-env-vars=/.test(w)) {
      payloads.push(w.slice(w.indexOf('=') + 1));
    }
  }
  if (!payloads.length) {
    col.warn('no --set-env-vars argument was found in the input');
    return col.done();
  }
  for (let payload of payloads) {
    let sep = ',';
    const dm = /^\^(.+?)\^/.exec(payload);
    if (dm) { sep = dm[1]; payload = payload.slice(dm[0].length); }
    for (const piece of payload.split(sep)) {
      if (piece === '') continue;
      const eq = piece.indexOf('=');
      if (eq < 0) continue;
      col.put(piece.slice(0, eq).trim(), piece.slice(eq + 1));
    }
  }
  return col.done();
}

function renderAzureCli(vars, opts) {
  const o = opts || {};
  const head = ['az webapp config appsettings set'];
  if (o.name) head.push('--name ' + shellQuote(str(o.name)));
  if (o.resourceGroup) head.push('--resource-group ' + shellQuote(str(o.resourceGroup)));
  head.push('--settings');
  const pairs = Object.keys(vars).map(k => k + '=' + cliValue(str(vars[k])));
  return head.join(' ') + (pairs.length ? ' ' + pairs.join(' ') : '');
}

/** Prefer the familiar K="V" form, falling back to shell single quotes. */
function cliValue(v) {
  if (v === '') return '""';
  if (!/["`$\\\n\r!]/.test(v)) return '"' + v + '"';
  return shellQuote(v);
}

function parseCliSettings(src, flags) {
  const col = new Collector();
  const words = shellWords(text(src));
  let on = false, seen = false;
  for (const w of words) {
    if (flags.indexOf(w) >= 0) { on = true; seen = true; continue; }
    if (!on) continue;
    if (/^-/.test(w)) { on = false; continue; }
    const eq = w.indexOf('=');
    if (eq <= 0) continue;
    col.put(w.slice(0, eq).trim(), w.slice(eq + 1));
  }
  if (!seen) col.warn('no ' + flags[0] + ' argument was found in the input');
  return col.done();
}

function parseAzureCli(src) { return parseCliSettings(src, ['--settings', '--slot-settings']); }

function renderHeroku(vars, opts) {
  const o = opts || {};
  const pairs = Object.keys(vars).map(k => k + '=' + shellQuote(str(vars[k])));
  const app = o.app ? ' --app ' + shellQuote(str(o.app)) : '';
  return 'heroku config:set' + (pairs.length ? ' ' + pairs.join(' ') : '') + app;
}

function parseHeroku(src) {
  const col = new Collector();
  const words = shellWords(text(src));
  let on = false, seen = false;
  for (const w of words) {
    if (w === 'config:set' || w === 'config:add') { on = true; seen = true; continue; }
    if (!on) continue;
    if (/^-/.test(w)) { on = false; continue; }
    const eq = w.indexOf('=');
    if (eq <= 0) continue;
    col.put(w.slice(0, eq).trim(), w.slice(eq + 1));
  }
  if (!seen) col.warn('no `heroku config:set` command was found in the input');
  return col.done();
}

/**
 * systemd `Environment="KEY=value"`. systemd resolves C-style escapes inside
 * double-quoted values, so `\n` round-trips; we still flag it because unit
 * files are easy to mangle by hand.
 */
function renderSystemd(vars, opts) {
  const keys = Object.keys(vars);
  const nl = keys.filter(k => /[\n\r]/.test(str(vars[k])));
  if (nl.length) {
    warnTo(opts, 'systemd: ' + nl.length + ' ' + plural(nl.length, 'value') +
      ' ' + plural(nl.length, 'contains', 'contain') +
      ' newlines, rendered as \\n escapes inside the quoted value: ' + nameList(nl));
  }
  return keys.map(k => 'Environment="' + k + '=' + escapeC(str(vars[k])) + '"').join('\n');
}

function parseSystemd(src) {
  const col = new Collector();
  for (const line of text(src).split('\n')) {
    const m = /^\s*Environment(?:File)?\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    if (/^\s*EnvironmentFile/.test(line)) {
      col.warn('EnvironmentFile= references an external file and was ignored');
      continue;
    }
    let rest = m[1].trim();
    while (rest !== '') {
      const w = scanShellWord(rest, 0);
      if (!w.any) break;
      const eq = w.value.indexOf('=');
      if (eq > 0) col.put(w.value.slice(0, eq), unescapeC(w.value.slice(eq + 1)));
      rest = rest.slice(w.end).replace(/^[ \t]+/, '');
    }
  }
  if (!Object.keys(col.vars).length) col.warn('no Environment= lines were found in the input');
  return col.done();
}

/** Terraform/HCL strings interpolate `${…}` and `%{…}`, so those get doubled. */
function hclString(v) {
  // `$$` is special in String.replace replacements, so use function form
  return JSON.stringify(v).replace(/\$\{/g, () => '$${').replace(/%\{/g, () => '%%{');
}

function hclUnstring(tok) {
  const t = tok.trim();
  if (t[0] !== '"') return t;
  let body = t;
  try { body = JSON.parse(t); } catch (e) { body = unescapeC(t.replace(/^"/, '').replace(/"$/, '')); }
  return body.replace(/\$\$\{/g, '${').replace(/%%\{/g, '%{');
}

function renderTerraform(vars) {
  const body = Object.keys(vars).map(k => '    ' + k + ' = ' + hclString(str(vars[k]))).join('\n');
  return 'environment {\n  variables = {' + (body ? '\n' + body + '\n  ' : '') + '}\n}';
}

function parseTerraform(src) {
  const col = new Collector();
  const s = text(src);
  const start = /variables\s*=\s*\{/.exec(s);
  const region = start ? s.slice(start.index + start[0].length) : s;
  const re = /^\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(".*"|[^\s#]+)\s*$/;
  for (const line of region.split('\n')) {
    if (/^\s*[}\]]/.test(line) && start) break;
    const m = re.exec(line);
    if (!m) continue;
    col.put(m[1], hclUnstring(m[2]));
  }
  if (!Object.keys(col.vars).length) col.warn('no `variables = { … }` entries were found in the input');
  return col.done();
}

function warnTo(opts, msg) {
  if (opts && Array.isArray(opts.warnings) && opts.warnings.indexOf(msg) < 0) opts.warnings.push(msg);
}

/* =========================================================================
 * 6. detection
 * ========================================================================= */

function looksLikeNameValueArray(arr) {
  const objs = arr.filter(e => e && typeof e === 'object' && !Array.isArray(e));
  if (!objs.length || objs.length !== arr.length) return null;
  const named = objs.filter(e => typeof (e.name !== undefined ? e.name : e.Name) === 'string');
  if (named.length !== objs.length) return null;
  const slot = objs.some(e => e.slotSetting !== undefined || e.SlotSetting !== undefined);
  return slot ? 'azure' : 'ecs';
}

/**
 * Best-guess the source format of `text` using structural signals.
 * @param {string} src
 * @returns {{id:string, label:string, confidence:number}}
 */
function detectFormat(src) {
  const s = text(src);
  const t = s.trim();
  if (t === '') return hit('unknown', 0);

  // ---- structured JSON first: unambiguous shapes
  const data = tryJson(t);
  if (data !== undefined) {
    if (Array.isArray(data)) {
      const kind = looksLikeNameValueArray(data);
      if (kind) return hit(kind, 0.98);
      return hit('unknown', 0);
    }
    if (data && typeof data === 'object') {
      const keys = Object.keys(data);
      if ((keys.length === 1 && (keys[0] === 'Variables' || keys[0] === 'variables')) ||
          (data.Environment && typeof data.Environment === 'object' &&
           (data.Environment.Variables || data.Environment.variables))) {
        return hit('lambda', 0.98);
      }
      if (keys.length && keys.every(k => data[k] === null || typeof data[k] !== 'object')) {
        return hit('json', 0.9);
      }
      return hit('json', 0.6);
    }
    return hit('unknown', 0);
  }

  // ---- CLI invocations
  if (/--(?:set|update)(?:-build)?-env-vars\b/.test(s)) return hit('gcloud', 0.97);
  if (/\bheroku\s+config:(?:set|add)\b/.test(s)) return hit('heroku', 0.97);
  if (/\bconfig:(?:set|add)\b/.test(s)) return hit('heroku', 0.8);
  if (/\baz\s+webapp\b[\s\S]*--settings\b/.test(s) || /\baz\b[\s\S]*appsettings\s+set\b/.test(s)) {
    return hit('azurecli', 0.95);
  }

  // ---- unit / HCL files
  if (/^\s*Environment\s*=/m.test(s)) return hit('systemd', 0.95);
  if (/variables\s*=\s*\{/.test(s) && /^\s*[A-Za-z_][\w.-]*\s*=\s*"/m.test(s)) return hit('terraform', 0.95);

  // ---- YAML shapes
  if (/^\s*kind\s*:\s*ConfigMap\s*$/m.test(s) || (/^\s*data\s*:\s*$/m.test(s) && /apiVersion\s*:/.test(s))) {
    return hit('configmap', 0.96);
  }
  if (/^\s*-\s*name\s*:/m.test(s) && /^\s*(?:value|valueFrom)\s*:/m.test(s)) return hit('k8s', 0.94);
  if (/^\s*environment\s*:\s*$/m.test(s)) return hit('compose', 0.9);
  if (/^\s*env\s*:\s*$/m.test(s)) return hit('githubactions', 0.88);

  // ---- line-based KEY=VALUE
  const lines = s.split('\n').filter(l => l.trim() !== '' && !/^\s*#/.test(l));
  if (!lines.length) return hit('unknown', 0);
  const assigns = lines.filter(l => ASSIGN_RE.test(l));
  const exports = lines.filter(l => /^\s*export\s+[A-Za-z_][A-Za-z0-9_.-]*\s*=/.test(l));
  // quoted values may wrap, so require only that assignments lead
  if (assigns.length && assigns.length * 2 >= lines.length) {
    if (exports.length && exports.length === assigns.length) return hit('shell', 0.95);
    if (exports.length) return hit('shell', 0.7);
    return hit('dotenv', assigns.length === lines.length ? 0.9 : 0.6);
  }
  return hit('unknown', 0);
}

function hit(id, confidence) {
  return { id, label: LABELS[id] || id, confidence };
}

/* =========================================================================
 * 7. registry + public API
 * ========================================================================= */

const PARSERS = {
  dotenv: parseDotenv,
  shell: parseShell,
  json: parseFlatJson,
  azure: parseNameValueList,
  azurecli: parseAzureCli,
  ecs: src => parseNameValueList(src, { slotSetting: false }),
  lambda: parseLambda,
  k8s: parseK8s,
  configmap: parseConfigMap,
  compose: parseCompose,
  gcloud: parseGcloud,
  githubactions: parseGithubActions,
  terraform: parseTerraform,
  systemd: parseSystemd,
  heroku: parseHeroku
};

const RENDERERS = {
  dotenv: renderDotenv,
  shell: renderShell,
  json: renderFlatJson,
  azure: renderAzure,
  azurecli: renderAzureCli,
  ecs: renderEcs,
  lambda: renderLambda,
  k8s: renderK8s,
  configmap: renderConfigMap,
  compose: renderCompose,
  gcloud: renderGcloud,
  githubactions: renderGithubActions,
  terraform: renderTerraform,
  systemd: renderSystemd,
  heroku: renderHeroku
};

/**
 * Parse environment config into a canonical ordered map.
 * @param {string} src
 * @param {string} [formatId] skip detection and parse as this format
 * @returns {{vars:Object<string,string>, format:string, warnings:string[]}}
 */
function parseEnv(src, formatId) {
  let id = formatId;
  if (!id) id = detectFormat(src).id;
  if (id === 'unknown' || !PARSERS[id]) {
    if (formatId && !PARSERS[formatId]) throw new Error('unknown env format id: ' + formatId);
    return { vars: {}, format: 'unknown', warnings: ['could not detect the input format'] };
  }
  const r = PARSERS[id](src);
  return { vars: r.vars, format: id, warnings: r.warnings };
}

/**
 * Render a canonical map as a platform format.
 * @param {Object<string,*>} vars
 * @param {string} formatId
 * @param {{name?:string, app?:string, resourceGroup?:string, warnings?:string[]}} [opts]
 *   `opts.warnings`, when an array, collects lossiness notes from the renderer.
 * @returns {string}
 */
function renderEnv(vars, formatId, opts) {
  const fn = RENDERERS[formatId];
  if (!fn) throw new Error('unknown env format id: ' + formatId);
  return fn(vars || {}, opts || {});
}

/* =========================================================================
 * exports
 * ========================================================================= */

const DNEEnv = { detectFormat, parseEnv, renderEnv, FORMATS };
if (typeof window !== 'undefined') window.DNEEnv = DNEEnv;
if (typeof module !== 'undefined' && module.exports) module.exports = DNEEnv;
