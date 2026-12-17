import { getAgentDir, readStoredCredential, SettingsManager, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { join } from 'node:path';
import { models as cfg } from '../../config';
import { fetchModelIds, protocols, trimBaseUrl } from './discovery';
import { findTemplate, modelEntry } from './metadata';
import { pick, type PickerItem } from './picker';
import { buildRows, keyOf, loadPrefs, pushRecent, savePrefs, toggleFavorite, type Prefs, type Section } from './prefs';
import { diffIds, modelIds, providersOf, readModelsFile, selectModels, updateModelsFile, validProviderName, type ProviderEntry } from './store';

type Ctx = ExtensionContext | ExtensionCommandContext;
type Probe = { ok: boolean; ms: number; error?: string };
const subcommands = ['add', 'list', 'sync', 'test', 'edit', 'remove', 'switch'] as const;
const sectionNames: Record<Section, string> = { route: '⇄ 换线路（同模型的其他中转）', favorite: '★ 收藏', recent: '最近使用', all: '全部可用' };

export default function models(pi: ExtensionAPI) {
  const agentDir = getAgentDir();
  const modelsPath = join(agentDir, 'models.json');
  const kitDir = join(agentDir, 'sydney-kit');
  const prefsPath = join(kitDir, 'model-prefs.json');
  const writeOpts = { backupDir: join(kitDir, 'backups'), keepBackups: cfg.keepBackups };
  const status = new Map<string, Probe>();
  let prefs: Prefs | undefined;
  const getPrefs = async () => prefs ??= await loadPrefs(prefsPath);

  pi.on('model_select', async event => {
    try { await savePrefs(prefsPath, pushRecent(await getPrefs(), keyOf(event.model), cfg.recentLimit)); } catch {}
  });

  // ---------- helpers ----------
  const short = (text: string, n = 160) => text.replace(/\s+/g, ' ').slice(0, n);
  const host = (url?: string) => { try { return new URL(url ?? '').host; } catch { return url ?? '?'; } };
  const apiOf = (ctx: Ctx, name: string, entry: ProviderEntry) =>
    entry.api ?? (entry.models?.find(m => typeof m.api === 'string')?.api as string | undefined)
    ?? ctx.modelRegistry.getAll().find(m => m.provider === name)?.api ?? 'openai-completions';

  async function probe(ctx: Ctx, provider: string, id: string): Promise<Probe> {
    const model = ctx.modelRegistry.find(provider, id);
    if (!model) return { ok: false, ms: 0, error: '模型未加载（检查 models.json）' };
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.probeTimeoutMs);
    try {
      const reply = await ctx.modelRegistry.complete(model, {
        systemPrompt: 'Reply with the single word OK.',
        messages: [{ role: 'user', content: 'ping', timestamp: Date.now() }],
      } as any, { signal: controller.signal, maxTokens: 256 } as any);
      const ms = Date.now() - started;
      if (reply.stopReason === 'error' || reply.stopReason === 'aborted') return { ok: false, ms, error: short(reply.errorMessage ?? (controller.signal.aborted ? '超时' : reply.stopReason)) };
      return { ok: true, ms };
    } catch (error: any) {
      return { ok: false, ms: Date.now() - started, error: short(controller.signal.aborted ? '超时' : String(error?.message ?? error)) };
    } finally { clearTimeout(timer); }
  }
  const probeText = (p?: Probe) => !p ? '' : p.ok ? `✓ ${p.ms}ms` : `✗ ${p.error ?? ''}`;

  async function refresh(ctx: Ctx) {
    try { await ctx.modelRegistry.refresh(); } catch {}
    const error = ctx.modelRegistry.getError?.();
    if (error) ctx.ui.notify(`models.json 加载报错：${short(error, 300)}`, 'warning');
  }

  async function enabledModelsAdd(ctx: Ctx, patterns: string[]) {
    try {
      const settings = SettingsManager.create(ctx.cwd, agentDir);
      const current = settings.getEnabledModels();
      if (!current?.length) return; // unset = every model already cycles
      if (!await ctx.ui.confirm('加入 Ctrl+P 循环列表？', `将 ${patterns.length} 个模型加入 settings.json 的 enabledModels（新会话生效）。`)) return;
      settings.setEnabledModels([...current, ...patterns.filter(p => !current.includes(p))]);
      await settings.flush();
    } catch (error) { ctx.ui.notify(`更新 enabledModels 失败：${short(String(error))}`, 'warning'); }
  }

  async function enabledModelsRemove(ctx: Ctx, provider: string) {
    try {
      const settings = SettingsManager.create(ctx.cwd, agentDir);
      const current = settings.getEnabledModels();
      if (!current?.length) return;
      const next = current.filter(p => !p.startsWith(`${provider}/`));
      if (next.length !== current.length) { settings.setEnabledModels(next); await settings.flush(); }
    } catch {}
  }

  async function switchTo(ctx: Ctx, provider: string, id: string) {
    const model = ctx.modelRegistry.find(provider, id);
    if (!model) { ctx.ui.notify(`找不到 ${provider}/${id}`, 'error'); return false; }
    const ok = await pi.setModel(model);
    if (!ok) ctx.ui.notify(`${provider} 没有可用的认证信息`, 'error');
    return ok;
  }

  /** Multi-select model ids; detail shows whether Pi's catalog knows the model. */
  async function chooseModels(ctx: Ctx, title: string, api: string, provider: string, fresh: string[], configured: string[]) {
    const catalog = ctx.modelRegistry.getAll() as any[];
    const have = new Set(configured), remote = new Set(fresh);
    const describe = (id: string) => {
      const t = findTemplate(id, api, catalog, provider);
      if (!t) return '无内置元数据，使用默认值';
      const ctxw = typeof t.contextWindow === 'number' ? `${Math.round(t.contextWindow / 1000)}k ctx` : '';
      return ['参照 ' + t.provider, ctxw, t.reasoning ? 'reasoning' : '', (t.input as string[] | undefined)?.includes('image') ? 'image' : ''].filter(Boolean).join(' · ');
    };
    const items: PickerItem[] = [
      ...fresh.filter(id => have.has(id)).map(id => ({ key: id, label: id, detail: describe(id), section: '已配置', checked: true })),
      ...fresh.filter(id => !have.has(id)).map(id => ({ key: id, label: id, detail: describe(id), section: configured.length ? '新增' : '可用模型', checked: fresh.length <= 3 })),
      ...configured.filter(id => !remote.has(id)).map(id => ({ key: id, label: id, detail: '远端列表中没有（可能已下线或被隐藏）', section: '远端已无', checked: true })),
    ];
    const result = await pick(ctx, { title, subtitle: provider, items, multi: true, maxVisible: cfg.maxVisible });
    return result?.keys;
  }

  async function manualIds(ctx: Ctx, reason: string) {
    ctx.ui.notify(`拉取模型列表失败：\n${reason}`, 'warning');
    const text = await ctx.ui.input('手动输入模型 id（空格或逗号分隔，留空取消）');
    return (text ?? '').split(/[\s,，]+/).map(s => s.trim()).filter(Boolean);
  }

  async function fetchIds(ctx: Ctx, api: string, baseUrl: string, apiKey: string) {
    ctx.ui.notify('正在拉取模型列表…', 'info');
    try { return (await fetchModelIds(api, baseUrl, apiKey, { timeoutMs: cfg.fetchTimeoutMs, signal: (ctx as any).signal })).ids; }
    catch (error: any) { return manualIds(ctx, String(error?.message ?? error)); }
  }

  async function fileProviders() {
    return providersOf(await readModelsFile(modelsPath));
  }

  async function chooseProvider(ctx: Ctx, title: string, arg?: string) {
    const providers = await fileProviders();
    if (arg && providers[arg]) return arg;
    const names = Object.keys(providers);
    if (!names.length) { ctx.ui.notify('models.json 里还没有中转，先用 /provider add 添加。', 'info'); return; }
    const result = await pick(ctx, { title, items: names.map(n => providerItem(ctx, n, providers[n])), maxVisible: cfg.maxVisible });
    return result?.key;
  }

  function providerItem(ctx: Ctx, name: string, entry: ProviderEntry): PickerItem {
    const n = modelIds(entry).length;
    const base = entry.baseUrl ? host(entry.baseUrl) : '内置地址';
    return { key: name, label: name, detail: [apiOf(ctx, name, entry), `${n} 个模型`, base, probeText(status.get(name))].filter(Boolean).join(' · ') };
  }

  async function resolveKey(ctx: Ctx, name: string, entry: ProviderEntry) {
    try { const key = await ctx.modelRegistry.getApiKeyForProvider(name); if (key) return key; } catch {}
    return typeof entry.apiKey === 'string' && !/^[$!]/.test(entry.apiKey) ? entry.apiKey : undefined;
  }

  // ---------- actions ----------
  async function add(ctx: Ctx) {
    const providers = await fileProviders();
    const name = (await ctx.ui.input('中转名称（字母、数字、. _ -，例如 shuaiapi）'))?.trim();
    if (!name) return;
    if (!validProviderName(name)) { ctx.ui.notify('名称只能包含字母、数字、. _ -，且不超过 64 个字符。', 'error'); return; }
    if (providers[name]) { ctx.ui.notify(`${name} 已存在，请用 /provider edit ${name} 或 /provider sync ${name}。`, 'warning'); return; }
    if (ctx.modelRegistry.getAll().some(m => m.provider === name)
      && !await ctx.ui.confirm(`${name} 是已有的 provider`, '写入同名配置会覆盖它的地址与模型列表。继续？')) return;
    const labels = protocols.map(p => p.label);
    const label = await ctx.ui.select('接口协议', labels);
    if (!label) return;
    const api = protocols[labels.indexOf(label)].api;
    const baseUrl = trimBaseUrl((await ctx.ui.input('Base URL（例如 https://api.example.com 或 …/v1）')) ?? '');
    if (!baseUrl) return;
    if (!/^https?:\/\/\S+$/.test(baseUrl)) { ctx.ui.notify('Base URL 需以 http:// 或 https:// 开头。', 'error'); return; }
    const apiKey = (await ctx.ui.input('API Key（明文保存在 models.json）'))?.trim();
    if (!apiKey) return;
    if (readStoredCredential(name)) ctx.ui.notify(`auth.json 里已有 ${name} 的凭据，它会优先于这里填写的 key；如需使用新 key 请先 /logout ${name}。`, 'warning');
    const fresh = await fetchIds(ctx, api, baseUrl, apiKey);
    if (!fresh.length) return;
    const ids = await chooseModels(ctx, '选择要添加的模型', api, name, fresh, []);
    if (!ids?.length) { ctx.ui.notify('未选择模型，已取消。', 'info'); return; }
    const catalog = ctx.modelRegistry.getAll() as any[];
    await updateModelsFile(modelsPath, data => {
      const entry: ProviderEntry = { baseUrl, api, apiKey };
      providersOf(data)[name] = selectModels(entry, ids, id => modelEntry(id, api, catalog, name));
    }, writeOpts);
    await refresh(ctx);
    ctx.ui.notify(`已写入 ${name}（${ids.length} 个模型），正在测试 ${ids[0]}…`, 'info');
    const result = await probe(ctx, name, ids[0]);
    status.set(name, result);
    if (!result.ok) {
      if (!await ctx.ui.confirm('连通测试失败', `${ids[0]}：${result.error}\n\n仍然保留这个中转？`)) {
        await updateModelsFile(modelsPath, data => { delete providersOf(data)[name]; }, writeOpts);
        await refresh(ctx);
        ctx.ui.notify(`已撤销 ${name}。`, 'info');
        return;
      }
    } else ctx.ui.notify(`${name}/${ids[0]} 可用（${result.ms}ms）`, 'info');
    await enabledModelsAdd(ctx, ids.map(id => `${name}/${id}`));
    const skip = '暂不切换';
    const target = ids.length === 1 ? (await ctx.ui.confirm('切换模型？', `立即切换到 ${name}/${ids[0]}？`) ? ids[0] : skip)
      : await ctx.ui.select('切换到哪个模型？', [skip, ...ids]);
    if (target && target !== skip) await switchTo(ctx, name, target);
  }

  async function sync(ctx: Ctx, arg?: string) {
    const name = await chooseProvider(ctx, '同步哪个中转的模型列表？', arg);
    if (!name) return;
    const entry = (await fileProviders())[name];
    const api = apiOf(ctx, name, entry);
    const baseUrl = entry.baseUrl ?? ctx.modelRegistry.getAll().find(m => m.provider === name)?.baseUrl;
    const apiKey = await resolveKey(ctx, name, entry);
    if (!baseUrl || !apiKey) { ctx.ui.notify(`${name} 缺少 baseUrl 或 API key，无法拉取。`, 'error'); return; }
    const before = modelIds(entry);
    const fresh = await fetchIds(ctx, api, baseUrl, apiKey);
    if (!fresh.length) return;
    const ids = await chooseModels(ctx, '勾选要保留的模型', api, name, fresh, before);
    if (!ids) return;
    const diff = diffIds(before, ids);
    if (!diff.added.length && !diff.removed.length) { ctx.ui.notify(`${name} 没有变化。`, 'info'); return; }
    if (!ids.length && !await ctx.ui.confirm('清空模型列表？', `${name} 将不再有任何模型。`)) return;
    const catalog = ctx.modelRegistry.getAll() as any[];
    await updateModelsFile(modelsPath, data => {
      const target = providersOf(data)[name];
      if (!target) return false;
      selectModels(target, ids, id => modelEntry(id, api, catalog, name));
    }, writeOpts);
    await refresh(ctx);
    ctx.ui.notify(`${name}：新增 ${diff.added.length}（${diff.added.join(', ') || '无'}），移除 ${diff.removed.length}（${diff.removed.join(', ') || '无'}）`, 'info');
    if (diff.added.length) await enabledModelsAdd(ctx, diff.added.map(id => `${name}/${id}`));
  }

  async function test(ctx: Ctx, arg?: string) {
    const providers = await fileProviders();
    const all = '全部中转（每个测第一个模型）';
    let names: string[];
    if (arg && providers[arg]) names = [arg];
    else {
      const choice = await pick(ctx, { title: '测试哪个中转？', items: [{ key: all, label: all }, ...Object.keys(providers).map(n => providerItem(ctx, n, providers[n]))], maxVisible: cfg.maxVisible });
      if (!choice) return;
      names = choice.key === all ? Object.keys(providers) : [choice.key];
    }
    const single = names.length === 1;
    const jobs = names.flatMap(n => (single ? modelIds(providers[n]) : modelIds(providers[n]).slice(0, 1)).map(id => ({ n, id })));
    if (!jobs.length) { ctx.ui.notify('没有可测试的模型。', 'info'); return; }
    ctx.ui.notify(`正在测试 ${jobs.length} 个模型…`, 'info');
    const results = await Promise.all(jobs.map(async j => ({ ...j, r: await probe(ctx, j.n, j.id) })));
    for (const n of names) {
      const first = results.find(x => x.n === n);
      if (first) status.set(n, results.filter(x => x.n === n).some(x => x.r.ok) ? results.find(x => x.n === n && x.r.ok)!.r : first.r);
    }
    const bad = results.filter(x => !x.r.ok).length;
    ctx.ui.notify(results.map(x => `${x.r.ok ? '✓' : '✗'} ${x.n}/${x.id}  ${x.r.ok ? x.r.ms + 'ms' : x.r.error}`).join('\n'), bad ? 'warning' : 'info');
  }

  async function edit(ctx: Ctx, arg?: string) {
    const name = await chooseProvider(ctx, '编辑哪个中转？', arg);
    if (!name) return;
    const entry = (await fileProviders())[name];
    const fields = ['Base URL', 'API Key', '接口协议', '模型列表（重新拉取）'];
    const field = await ctx.ui.select(`编辑 ${name}`, fields);
    if (!field) return;
    if (field === fields[3]) return sync(ctx, name);
    let patch: Partial<ProviderEntry> = {};
    if (field === fields[0]) {
      const v = trimBaseUrl((await ctx.ui.input(`新的 Base URL（当前 ${entry.baseUrl ?? '未设置'}）`)) ?? '');
      if (!v) return;
      if (!/^https?:\/\/\S+$/.test(v)) { ctx.ui.notify('Base URL 需以 http:// 或 https:// 开头。', 'error'); return; }
      patch.baseUrl = v;
    } else if (field === fields[1]) {
      if (readStoredCredential(name)) {
        ctx.ui.notify(`${name} 的 key 保存在 auth.json（/login 写入），它优先于 models.json。请用 /login 更新这个 key。`, 'warning');
        return;
      }
      const v = (await ctx.ui.input('新的 API Key'))?.trim();
      if (!v) return;
      patch.apiKey = v;
    } else {
      const labels = protocols.map(p => p.label);
      const label = await ctx.ui.select(`接口协议（当前 ${apiOf(ctx, name, entry)}）`, labels);
      if (!label) return;
      patch.api = protocols[labels.indexOf(label)].api;
    }
    await updateModelsFile(modelsPath, data => {
      const target = providersOf(data)[name];
      if (!target) return false;
      Object.assign(target, patch);
      // Model-level api would override the new provider api.
      if (patch.api) for (const m of target.models ?? []) delete m.api;
    }, writeOpts);
    await refresh(ctx);
    status.delete(name);
    ctx.ui.notify(`已更新 ${name} 的 ${field}。可用 /provider test ${name} 验证。`, 'info');
  }

  async function remove(ctx: Ctx, arg?: string) {
    const name = await chooseProvider(ctx, '删除哪个中转？', arg);
    if (!name) return;
    const inUse = ctx.model?.provider === name ? '\n当前会话正在使用它，删除后请切换模型。' : '';
    if (!await ctx.ui.confirm(`删除 ${name}？`, `从 models.json 移除（已自动备份到 sydney-kit/backups），并清理 enabledModels 中的对应条目。${inUse}`)) return;
    await updateModelsFile(modelsPath, data => { const p = providersOf(data); if (!p[name]) return false; delete p[name]; }, writeOpts);
    await enabledModelsRemove(ctx, name);
    status.delete(name);
    await refresh(ctx);
    ctx.ui.notify(`已删除 ${name}。`, 'info');
  }

  async function list(ctx: Ctx) {
    const providers = await fileProviders();
    const addKey = '\u0000add';
    const items: PickerItem[] = [{ key: addKey, label: '+ 添加中转' }, ...Object.keys(providers).map(n => ({ ...providerItem(ctx, n, providers[n]), section: 'models.json' }))];
    const choice = await pick(ctx, { title: '中转管理', items, maxVisible: cfg.maxVisible });
    if (!choice) return;
    if (choice.key === addKey) return add(ctx);
    const actions = ['测试连通', '同步模型列表', '编辑', '删除'];
    const action = await ctx.ui.select(choice.key, actions);
    if (action === actions[0]) return test(ctx, choice.key);
    if (action === actions[1]) return sync(ctx, choice.key);
    if (action === actions[2]) return edit(ctx, choice.key);
    if (action === actions[3]) return remove(ctx, choice.key);
  }

  async function quickPick(ctx: Ctx) {
    if (ctx.mode !== 'tui') return;
    const current = ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined;
    const available = ctx.modelRegistry.getAvailable().map(m => ({ provider: m.provider, id: m.id, name: m.name }));
    const p = await getPrefs();
    const toItems = (): PickerItem[] => buildRows(current, available, p).map(({ model: m, section }) => ({
      key: keyOf(m),
      label: `${p.favorites.includes(keyOf(m)) ? '★ ' : ''}${m.id}`,
      detail: [m.provider, m.name && m.name !== m.id ? m.name : '', probeText(status.get(m.provider))].filter(Boolean).join(' · '),
      section: sectionNames[section],
    }));
    const result = await pick(ctx, {
      title: '切换模型',
      subtitle: current ? `当前 ${current.provider}/${current.id}` : undefined,
      items: toItems(),
      maxVisible: cfg.maxVisible,
      hint: 'Enter 切换 · Tab 收藏 · Esc 取消',
      onTab: async item => { toggleFavorite(p, item.key); await savePrefs(prefsPath, p).catch(() => {}); return toItems(); },
    });
    if (!result) return;
    const slash = result.key.indexOf('/');
    await switchTo(ctx, result.key.slice(0, slash), result.key.slice(slash + 1));
  }

  // ---------- registration ----------
  pi.registerCommand('provider', {
    description: '管理模型中转：add / list / sync / test / edit / remove / switch',
    getArgumentCompletions: async (prefix: string) => {
      const [sub, rest] = prefix.split(/\s+/, 2);
      if (rest === undefined) {
        const items = subcommands.filter(s => s.startsWith(sub)).map(s => ({ value: s, label: s }));
        return items.length ? items : null;
      }
      if (!['sync', 'test', 'edit', 'remove'].includes(sub)) return null;
      const names = Object.keys(await fileProviders().catch(() => ({}))).filter(n => n.startsWith(rest));
      return names.length ? names.map(n => ({ value: `${sub} ${n}`, label: n })) : null;
    },
    handler: async (args, ctx) => {
      if (ctx.mode !== 'tui') { ctx.ui.notify('/provider 需要交互界面', 'error'); return; }
      const [sub, arg] = args.trim().split(/\s+/, 2);
      try {
        switch (sub || 'list') {
          case 'add': return await add(ctx);
          case 'list': return await list(ctx);
          case 'sync': return await sync(ctx, arg);
          case 'test': return await test(ctx, arg);
          case 'edit': return await edit(ctx, arg);
          case 'remove': return await remove(ctx, arg);
          case 'switch': return await quickPick(ctx);
          default: ctx.ui.notify(`未知子命令 ${sub}；可用：${subcommands.join(' / ')}`, 'warning');
        }
      } catch (error: any) {
        ctx.ui.notify(`/provider 失败：${short(String(error?.message ?? error), 400)}`, 'error');
      }
    },
  });

  pi.registerShortcut(cfg.shortcut, {
    description: '快速切换模型（换线路 / 收藏 / 最近）',
    handler: async ctx => { try { await quickPick(ctx); } catch (error) { ctx.ui.notify(`切换失败：${short(String(error))}`, 'error'); } },
  });
}
