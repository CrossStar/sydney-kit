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
  const keys = { matches: (data, action) => ({ 'tui.select.up': '\x1b[A', 'tui.select.down': '\x1b[B', 'tui.select.confirm': '\r', 'tui.select.cancel': '\x1b', 'tui.select.pageUp': '\x1b[5~', 'tui.select.pageDown': '\x1b[6~' })[action] === data };
  const items = [{ key: 'gpt-a', label: 'gpt-a' }, { key: 'claude-b', label: 'claude-b', section: 'S' }, { key: 'claude-c', label: 'claude-c', section: 'S' }];
  let result = 'unset';
  const single = new Picker({ title: 'T', items }, theme, keys, () => {}, r => result = r);
  for (const ch of 'cla') single.handleInput(ch);
  assert.equal(single.filtered.length, 2);
  single.handleInput('\x1b[B'); single.handleInput('\r');
  assert.deepEqual(result, { key: 'claude-c', keys: ['claude-c'] });
  const lines = single.render(40);
  assert.ok(lines.some(l => l.includes('── S')) && lines.every(l => l.length <= 40));
  single.handleInput('\x1b'); assert.equal(single.query, '', 'Esc clears the query first');
  single.handleInput('\x1b'); assert.equal(result, undefined, 'second Esc cancels');
  const multi = new Picker({ title: 'T', items, multi: true }, theme, keys, () => {}, r => result = r);
  multi.handleInput(' '); multi.handleInput('\x1b[B'); multi.handleInput(' ');
  multi.handleInput('\r'); assert.deepEqual(result.keys, ['gpt-a', 'claude-b']);
  multi.handleInput('\x01'); multi.handleInput('\r'); assert.deepEqual(result.keys, ['gpt-a', 'claude-b', 'claude-c'], 'Ctrl+A selects all');
  let tabbed;
  const tab = new Picker({ title: 'T', items, onTab: i => { tabbed = i.key; return items.map(x => ({ ...x, label: x.key === i.key ? '★ ' + x.label : x.label })); } }, theme, keys, () => {}, () => {});
  tab.handleInput('\t'); await new Promise(r => setTimeout(r, 5));
  assert.equal(tabbed, 'gpt-a'); assert.ok(tab.render(60).some(l => l.includes('★ gpt-a')));

  // ---- command flow: /provider add with mocked UI and network ----
  await fs.writeFile(file, JSON.stringify({ providers: {} }));
  await fs.writeFile(path.join(temp, 'settings.json'), JSON.stringify({ enabledModels: ['old/m'] }));
  const commands = {}, shortcuts = {}, events = {};
  let setModelArg;
  register({ on: (n, f) => events[n] = f, registerCommand: (n, o) => commands[n] = o, registerShortcut: (k, o) => shortcuts[k] = o, setModel: async model => { setModelArg = model; return true; } });
  assert.ok(commands.provider && shortcuts['alt+m'] && events.model_select);
  assert.deepEqual((await commands.provider.getArgumentCompletions('sy')).map(i => i.value), ['sync']);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ id: 'claude-x' }, { id: 'other' }] }));
  const inputs = ['relay1', 'https://relay.example/v1', 'sk-test'];
  const notes = [];
  let registryModels = [...catalog];
  const ctx = {
    mode: 'tui', cwd: temp, model: undefined,
    ui: {
      input: async () => inputs.shift(),
      select: async (title, options) => title === '接口协议' ? options[0] : options.find(o => o === 'claude-x'),
      confirm: async () => true,
      notify: (msg, level) => notes.push([level, msg]),
      custom: async factory => {
        let out; const picker = factory({ requestRender() {} }, theme, keys, r => out = r);
        picker.handleInput('\x1b[B'); picker.handleInput(' '); picker.handleInput('\r'); return out; // ≤3 preselected; uncheck 'other'
      },
    },
    modelRegistry: {
      getAll: () => registryModels, getAvailable: () => registryModels, getError: () => undefined,
      refresh: async () => { const d = JSON.parse(await fs.readFile(file, 'utf8')); registryModels = [...catalog, ...Object.entries(d.providers).flatMap(([prov, e]) => e.models.map(mm => ({ ...mm, provider: prov, api: e.api })))]; },
      find: (prov, id) => registryModels.find(x => x.provider === prov && x.id === id),
      complete: async () => ({ stopReason: 'stop', content: [] }),
    },
  };
  await commands.provider.handler('add', ctx);
  globalThis.fetch = realFetch;
  const written = JSON.parse(await fs.readFile(file, 'utf8')).providers.relay1;
  assert.equal(written.api, 'anthropic-messages'); assert.equal(written.baseUrl, 'https://relay.example/v1'); assert.equal(written.apiKey, 'sk-test');
  assert.deepEqual(written.models.map(x => x.id), ['claude-x']); assert.equal(written.models[0].contextWindow, 1e6, 'metadata copied from catalog');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(temp, 'settings.json'), 'utf8')).enabledModels, ['old/m', 'relay1/claude-x']);
  assert.equal(setModelArg?.provider, 'relay1');
  assert.ok(!notes.some(([l]) => l === 'error'), JSON.stringify(notes));

  // remove cleans enabledModels too
  ctx.ui.custom = async () => ({ key: 'relay1', keys: ['relay1'] });
  await commands.provider.handler('remove relay1', ctx);
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).providers.relay1, undefined);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(temp, 'settings.json'), 'utf8')).enabledModels, ['old/m']);

  // edit API key defers to auth.json when /login stored the key
  await store.updateModelsFile(file, d => { store.providersOf(d).authp = { baseUrl: 'https://a', api: 'openai-completions', models: [{ id: 'm' }] }; });
  await fs.writeFile(path.join(temp, 'auth.json'), JSON.stringify({ authp: { type: 'api_key', key: 'stored' } }));
  ctx.ui.select = async (_t, options) => options[1];
  ctx.ui.input = async () => { throw new Error('must not prompt for a shadowed key'); };
  notes.length = 0;
  await commands.provider.handler('edit authp', ctx);
  assert.ok(notes.some(([l, msg]) => l === 'warning' && msg.includes('/login')), JSON.stringify(notes));
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).providers.authp.apiKey, undefined);

  // model_select records recent
  await events.model_select({ model: { provider: 'a', id: 'x' } });
  assert.deepEqual((await prefsMod.loadPrefs(path.join(temp, 'sydney-kit', 'model-prefs.json'))).recent, ['a/x']);
  console.log('PASS models: store, discovery, metadata, prefs, picker, /provider add/remove');
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
