import { projectRoot, hostPath, hostImport } from './helpers/paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'models-test-'));
process.env.PI_CODING_AGENT_DIR = temp;
const { createJiti } = await hostImport('pi-coding-agent/dist/core/extensions/jiti-loader.js');
const jiti = createJiti(import.meta.url, { alias: {
  '@earendil-works/pi-coding-agent': hostPath('pi-coding-agent/dist/index.js'),
  '@earendil-works/pi-tui': hostPath('pi-tui/dist/index.js'),
} });
const store = await jiti.import(projectRoot + '/src/models/store.ts');
const discovery = await jiti.import(projectRoot + '/src/models/discovery.ts');
const metadata = await jiti.import(projectRoot + '/src/models/metadata.ts');
const prefsMod = await jiti.import(projectRoot + '/src/models/prefs.ts');
const { Picker } = await jiti.import(projectRoot + '/src/models/picker.ts');
const { default: register } = await jiti.import(projectRoot + '/src/models/index.ts');

try {
  // ---- store ----
  const file = path.join(temp, 'models.json'), backups = path.join(temp, 'sydney-kit', 'backups');
  assert.deepEqual(await store.readModelsFile(file), {});
  await fs.writeFile(file, '{bad');
  await assert.rejects(store.updateModelsFile(file, () => {}, { backupDir: backups }));
  assert.equal(await fs.readFile(file, 'utf8'), '{bad', 'unparseable file is never overwritten');
  await fs.writeFile(file, JSON.stringify({ $schema: 'x', providers: { keep: { baseUrl: 'https://k', models: [{ id: 'a', custom: 1 }] } } }));
  for (let i = 0; i < 4; i++) await store.updateModelsFile(file, d => { store.providersOf(d).n = { i }; }, { backupDir: backups, keepBackups: 2 });
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(saved.$schema, 'x'); assert.deepEqual(saved.providers.keep.models, [{ id: 'a', custom: 1 }]); assert.deepEqual(saved.providers.n, { i: 3 });
  assert.equal((await fs.readdir(backups)).length, 2, 'backups pruned');
  if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal(await store.updateModelsFile(file, () => false), false);
  const entry = { models: [{ id: 'a', custom: 1 }, { id: 'b' }] };
  store.selectModels(entry, ['a', 'c', 'c'], id => ({ id, t: true }));
  assert.deepEqual(entry.models, [{ id: 'a', custom: 1 }, { id: 'c', t: true }], 'keeps user edits, adds templates, drops unselected');
  assert.deepEqual(store.diffIds(['a', 'b'], ['b', 'c']), { added: ['c'], removed: ['a'], kept: ['b'] });
  assert.ok(store.validProviderName('shuai-api.v2')); assert.ok(!store.validProviderName('a/b')); assert.ok(!store.validProviderName(''));

  // ---- discovery ----
  const urls = (api, base) => discovery.listRequests(api, base, 'k').map(r => r.url);
  assert.deepEqual(urls('openai-completions', 'https://x/v1/'), ['https://x/v1/models']);
  assert.deepEqual(urls('anthropic-messages', 'https://x'), ['https://x/v1/models?limit=1000', 'https://x/models?limit=1000']);
  assert.deepEqual(urls('google-generative-ai', 'https://g'), ['https://g/v1beta/models?pageSize=1000', 'https://g/models?pageSize=1000']);
  assert.equal(discovery.listRequests('anthropic-messages', 'https://x', 'k')[0].headers['x-api-key'], 'k');
  assert.equal(discovery.listRequests('openai-responses', 'https://x', 'k')[0].headers.authorization, 'Bearer k');
  assert.deepEqual(discovery.parseModelList({ data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }] }), ['a', 'b']);
  assert.deepEqual(discovery.parseModelList({ models: [{ name: 'models/gemini-x' }] }), ['gemini-x']);
  assert.deepEqual(discovery.parseModelList(['m1', { id: 'm2' }, 3]), ['m1', 'm2']);
  assert.deepEqual(discovery.parseModelList({ nope: 1 }), []);
  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push(url);
    if (url.endsWith('/v1/models')) return new Response('denied secret-key', { status: 401 });
    return new Response(JSON.stringify({ data: [{ id: 'z' }] }));
  };
  assert.deepEqual(await discovery.fetchModelIds('openai-completions', 'https://r', 'secret-key', { fetch: fakeFetch }), { ids: ['z'], url: 'https://r/models' });
  await assert.rejects(discovery.fetchModelIds('openai-completions', 'https://r/v1', 'secret-key', { fetch: fakeFetch }),
    e => e.message.includes('401') && !e.message.includes('secret-key'), 'errors redact the key');
  const hang = (_u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
  await assert.rejects(discovery.fetchModelIds('openai-completions', 'https://r/v1', 'k', { fetch: hang, timeoutMs: 20 }), /超时/);

  // ---- metadata ----
  const catalog = [
    { id: 'claude-x', provider: 'anthropic', api: 'anthropic-messages', name: 'Claude X', reasoning: true, input: ['text', 'image'], contextWindow: 1e6, maxTokens: 64000, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, compat: { a: 1 }, promptCache: { short: 300 } },
    { id: 'claude-x', provider: 'relay', api: 'openai-completions', name: 'Relay X', contextWindow: 5 },
  ];
  const same = metadata.modelEntry('claude-x', 'anthropic-messages', catalog, 'new');
  assert.equal(same.name, 'Claude X'); assert.deepEqual(same.compat, { a: 1 }); assert.equal(same.contextWindow, 1e6);
  same.compat.a = 2; assert.equal(catalog[0].compat.a, 1, 'deep copy');
  const other = metadata.modelEntry('claude-x', 'openai-responses', catalog, 'new');
  assert.equal(other.compat, undefined, 'compat only copied for the same API'); assert.equal(other.reasoning, true);
  assert.deepEqual(metadata.modelEntry('unknown', 'openai-completions', catalog), { id: 'unknown' });

  // ---- prefs ----
  const m = (provider, id) => ({ provider, id });
  const models = [m('a', 'x'), m('b', 'x'), m('a', 'y'), m('c', 'z'), m('c', 'w')];
  const p = { favorites: ['c/z', 'b/x'], recent: ['a/y', 'a/x'] };
  const rows = prefsMod.buildRows(m('a', 'x'), models, p).map(r => `${r.section}:${r.model.provider}/${r.model.id}`);
  assert.deepEqual(rows, ['route:b/x', 'favorite:c/z', 'recent:a/y', 'all:c/w'], 'unique, prioritized, current excluded');
  prefsMod.pushRecent(p, 'c/w', 2); assert.deepEqual(p.recent, ['c/w', 'a/y']);
  assert.equal(prefsMod.toggleFavorite(p, 'c/z'), false); assert.deepEqual(p.favorites, ['b/x']);
  const prefsFile = path.join(temp, 'p', 'prefs.json');
  await prefsMod.savePrefs(prefsFile, p); assert.deepEqual(await prefsMod.loadPrefs(prefsFile), p);
  assert.deepEqual(await prefsMod.loadPrefs(path.join(temp, 'missing.json')), { favorites: [], recent: [] });

  // ---- picker ----
  const theme = { fg: (_c, t) => t, bold: t => t };
  const keymap = { 'tui.select.up': '\x1b[A', 'tui.select.down': '\x1b[B', 'tui.select.confirm': '\r', 'tui.select.cancel': '\x1b', 'tui.select.pageUp': '\x1b[5~', 'tui.select.pageDown': '\x1b[6~' };
  const keys = { matches: (data, action) => keymap[action] === data };
  const items = [{ key: 'gpt-a', label: 'gpt-a' }, { key: 'claude-b', label: 'claude-b', section: 'S' }, { key: 'claude-c', label: 'claude-c', section: 'S' }];
  let result = 'unset';
  const handlers = { onSubmit: r => result = r, onCancel: () => result = undefined };
  const single = new Picker({ items, ...handlers }, keys);
  for (const ch of 'cla') single.handleInput(ch);
  assert.equal(single.filtered.length, 2);
  single.handleInput('\x1b[B'); single.handleInput('\r');
  assert.deepEqual(result, { key: 'claude-c', keys: ['claude-c'] });
  const body = single.render(theme, 40, 8);
  assert.ok(body.some(l => l.trim() === 'S') && body.length <= 8, JSON.stringify(body));
  single.handleInput('\x1b'); assert.equal(single.query, '', 'Esc clears the query first');
  single.handleInput('\x1b'); assert.equal(result, undefined, 'second Esc cancels');
  const multi = new Picker({ items, multi: true, ...handlers }, keys);
  multi.handleInput(' '); multi.handleInput('\x1b[B'); multi.handleInput(' ');
  multi.handleInput('\r'); assert.deepEqual(result.keys, ['gpt-a', 'claude-b']);
  multi.handleInput('\x01'); multi.handleInput('\r'); assert.deepEqual(result.keys, ['gpt-a', 'claude-b', 'claude-c'], 'Ctrl+A selects all');
  const many = new Picker({ items: Array.from({ length: 50 }, (_, i) => ({ key: `m${i}`, label: `m${i}`, section: i < 25 ? 'A' : 'B' })), ...handlers }, keys);
  for (let i = 0; i < 30; i++) many.handleInput('\x1b[B');
  const scrolled = many.render(theme, 40, 10);
  assert.ok(scrolled.length <= 10 && scrolled.some(l => l.includes('› m30')), 'cursor stays visible while scrolling');
  let tabbed;
  const tab = new Picker({ items, ...handlers, onTab: i => { tabbed = i.key; return items.map(x => ({ ...x, label: x.key === i.key ? '★ ' + x.label : x.label })); } }, keys);
  tab.handleInput('\t'); await new Promise(r => setTimeout(r, 5));
  assert.equal(tabbed, 'gpt-a'); assert.ok(tab.render(theme, 60, 8).some(l => l.includes('★ gpt-a')));

  // ---- frame ----
  const { frame } = await jiti.import(projectRoot + '/src/models/frame.ts');
  const { visibleWidth } = await hostImport('pi-tui/dist/index.js');
  const framed = frame(theme, 50, { title: '中转管理', summary: 's', body: ['一二三四五六七八九十'.repeat(5)], height: 4, status: { text: 'ok', level: 'success' }, hints: 'h' });
  assert.equal(framed.length, 4 + 8); assert.ok(framed.every(l => visibleWidth(l) === 50), 'every frame row has the window width');

  // ---- window flow: /provider add → fetch → pick → write → test → switch ----
  await fs.writeFile(file, JSON.stringify({ providers: {} }));
  await fs.writeFile(path.join(temp, 'settings.json'), JSON.stringify({ enabledModels: ['old/m'] }));
  const commands = {}, shortcuts = {}, events = {};
  let setModelArg;
  register({ on: (n, f) => events[n] = f, registerCommand: (n, o) => commands[n] = o, registerShortcut: (k, o) => shortcuts[k] = o, setModel: async model => { setModelArg = model; return true; } });
  assert.ok(commands.provider && shortcuts['alt+m'] && events.model_select);
  assert.deepEqual((await commands.provider.getArgumentCompletions('sy')).map(i => i.value), ['sync']);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ id: 'claude-x' }, { id: 'other' }] }));
  const notes = [];
  let registryModels = [...catalog];
  let win, frames = 0;
  const until = async (cond, what) => { for (let i = 0; i < 200 && !cond(); i++) await new Promise(r => setTimeout(r, 5)); assert.ok(cond(), 'timeout waiting for ' + what); };
  const type = text => { for (const ch of text) win.handleInput(ch); };
  const ctx = {
    mode: 'tui', cwd: temp, model: undefined,
    ui: {
      notify: (msg, level) => notes.push([level, msg]),
      custom: (factory, options) => { assert.equal(options.overlay, true); return new Promise(res => { win = factory({ requestRender() { frames++; } }, theme, keys, res); }); },
    },
    modelRegistry: {
      getAll: () => registryModels, getAvailable: () => registryModels, getError: () => undefined,
      getApiKeyForProvider: async () => undefined,
      refresh: async () => { const d = JSON.parse(await fs.readFile(file, 'utf8')); registryModels = [...catalog, ...Object.entries(d.providers).flatMap(([prov, e]) => (e.models ?? []).map(mm => ({ ...mm, provider: prov, api: e.api })))]; },
      find: (prov, id) => registryModels.find(x => x.provider === prov && x.id === id),
      complete: async () => ({ stopReason: 'stop', content: [] }),
    },
  };
  const addDone = commands.provider.handler('add', ctx);
  await until(() => win?.screen.kind === 'form', 'add form');
  const screenText = () => win.render(80).join('\n');
  assert.ok(screenText().includes('添加中转') && screenText().includes('┌'));
  type('bad/name'); win.handleInput('\r'); win.handleInput('\r'); type('https://relay.example/v1'); win.handleInput('\r'); type('sk-test'); win.handleInput('\r');
  await until(() => win.screen.error, 'validation error');
  assert.match(win.screen.error, /名称/); assert.equal(win.screen.focus, 0);
  for (let i = 0; i < 8; i++) win.handleInput('\x7f');
  type('relay1'); win.handleInput('\x1b[A'); // wrap to API Key, then submit from the last field
  assert.equal(win.screen.focus, 3);
  assert.ok(!screenText().includes('sk-test') || win.screen.focus === 3);
  win.handleInput('\r');
  await until(() => win.screen.kind === 'pick', 'model picker');
  assert.ok(screenText().includes('claude-x') && screenText().includes('参照 anthropic'));
  win.handleInput('\x1b[B'); win.handleInput(' '); win.handleInput('\r'); // ≤3 preselected; uncheck 'other'
  await until(() => win.screen.kind === 'pick' && win.screen.title.includes('切换'), 'switch picker');
  const written = JSON.parse(await fs.readFile(file, 'utf8')).providers.relay1;
  assert.equal(written.api, 'anthropic-messages'); assert.equal(written.baseUrl, 'https://relay.example/v1'); assert.equal(written.apiKey, undefined, 'key is not in models.json');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(temp, 'auth.json'), 'utf8')).relay1, { type: 'api_key', key: 'sk-test' });
  assert.deepEqual(written.models.map(x => x.id), ['claude-x']); assert.equal(written.models[0].contextWindow, 1e6, 'metadata copied from catalog');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(temp, 'settings.json'), 'utf8')).enabledModels, ['old/m', 'relay1/claude-x']);
  assert.match(win.status.text, /已添加 relay1/);
  win.handleInput('\r');
  await addDone;
  globalThis.fetch = realFetch;
  assert.equal(setModelArg?.provider, 'relay1');
  assert.ok(notes.some(([, m]) => m.includes('已切换到 relay1/claude-x')), JSON.stringify(notes));

  // list: test shows per-model results, d removes and cleans enabledModels
  const listDone = commands.provider.handler('', ctx);
  await until(() => win?.rows.length === 1, 'list');
  assert.ok(screenText().includes('relay1') && screenText().includes('+ 添加中转'));
  win.handleInput('t');
  await until(() => win.status?.text.includes('1/1 可用'), 'test result');
  assert.match(screenText(), /✓ \d+ms/);
  win.handleInput('d'); assert.equal(win.screen.kind, 'confirm');
  win.handleInput('y');
  await until(() => win.rows.length === 0, 'removed');
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).providers.relay1, undefined);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(temp, 'settings.json'), 'utf8')).enabledModels, ['old/m']);
  assert.equal(JSON.parse(await fs.readFile(path.join(temp, 'auth.json'), 'utf8')).relay1, undefined, 'remove deletes the stored key');
  win.handleInput('\x1b'); await listDone;

  // edit: a typed key goes to auth.json and replaces a models.json apiKey
  await store.updateModelsFile(file, d => { store.providersOf(d).authp = { baseUrl: 'https://a', api: 'openai-completions', apiKey: 'old-plain', models: [{ id: 'm' }] }; });
  await fs.writeFile(path.join(temp, 'auth.json'), JSON.stringify({ authp: { type: 'api_key', key: 'stored' }, other: { type: 'oauth', access: 'x' } }));
  const editDone = commands.provider.handler('edit authp', ctx);
  await until(() => win?.screen.kind === 'form', 'edit form');
  assert.ok(screenText().includes('auth.json'));
  win.handleInput('\x1b[B'); win.handleInput('\x1b[B'); type('sk-new'); win.handleInput('\r');
  await until(() => win.screen.kind === 'list' && win.status, 'edit submitted');
  assert.match(win.status.text, /apiKey/);
  const auth = JSON.parse(await fs.readFile(path.join(temp, 'auth.json'), 'utf8'));
  assert.deepEqual(auth, { authp: { type: 'api_key', key: 'sk-new' }, other: { type: 'oauth', access: 'x' } });
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).providers.authp.apiKey, undefined);
  win.handleInput('e'); await until(() => win.screen.kind === 'form', 'edit again');
  win.handleInput('\x1b[B'); win.handleInput('\x1b[B'); win.handleInput('\r');
  await until(() => win.screen.kind === 'list' && /没有修改/.test(win.status?.text ?? ''), 'empty key leaves it unchanged');
  win.handleInput('\x1b'); await editDone;

  // auth.json writer: Pi-compatible lock, stale lock recovery, oauth protection
  const { setStoredKey } = await jiti.import(projectRoot + '/src/models/auth.ts');
  const authFile = path.join(temp, 'auth2', 'auth.json');
  assert.equal(await setStoredKey(authFile, 'p', 'k1'), true);
  assert.equal(await setStoredKey(authFile, 'p', 'k1'), false, 'unchanged key is not rewritten');
  if (process.platform !== 'win32') assert.equal((await fs.stat(authFile)).mode & 0o777, 0o600);
  await fs.mkdir(authFile + '.lock');
  let released = false;
  const waiting = setStoredKey(authFile, 'q', 'k2').then(() => assert.ok(released, 'waits for the lock'));
  await new Promise(r => setTimeout(r, 60)); released = true; await fs.rmdir(authFile + '.lock'); await waiting;
  await fs.mkdir(authFile + '.lock'); const old = new Date(Date.now() - 60_000); await fs.utimes(authFile + '.lock', old, old);
  await setStoredKey(authFile, 'r', 'k3');
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(authFile, 'utf8'))), ['p', 'q', 'r'], 'stale lock is broken');
  await fs.writeFile(authFile, JSON.stringify({ o: { type: 'oauth' } }));
  await assert.rejects(setStoredKey(authFile, 'o', 'k'), /oauth/);
  assert.equal(await setStoredKey(authFile, 'missing', undefined), false);

  // model_select records recent
  await events.model_select({ model: { provider: 'a', id: 'x' } });
  assert.deepEqual((await prefsMod.loadPrefs(path.join(temp, 'sydney-kit', 'model-prefs.json'))).recent, ['a/x']);
  console.log('PASS models: store, discovery, metadata, prefs, picker, frame, provider window add/test/remove/edit, auth.json writer');
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
