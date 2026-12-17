import { readStoredCredential, SettingsManager, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { setStoredKey } from './auth';
import { fetchModelIds } from './discovery';
import { findTemplate, modelEntry } from './metadata';
import { diffIds, modelIds, providersOf, readModelsFile, selectModels, updateModelsFile, type ProviderEntry, type WriteOptions } from './store';

export type Probe = { ok: boolean; ms: number; error?: string };
export type ProviderRow = { name: string; api: string; baseUrl?: string; models: string[]; keySource: string };
export type Conn = { api: string; baseUrl: string; apiKey: string };
export type ServiceOptions = { agentDir: string; modelsPath: string; authPath: string; write: WriteOptions; fetchTimeoutMs: number; probeTimeoutMs: number };

const short = (text: string, n = 200) => text.replace(/\s+/g, ' ').slice(0, n);

/** All provider operations, without UI. Every method takes the live ctx because registries change across sessions. */
export function createService(pi: ExtensionAPI, o: ServiceOptions) {
  const file = async () => providersOf(await readModelsFile(o.modelsPath));
  const catalog = (ctx: ExtensionContext) => ctx.modelRegistry.getAll() as any[];
  const apiOf = (ctx: ExtensionContext, name: string, entry: ProviderEntry) =>
    entry.api ?? (entry.models?.find(m => typeof m.api === 'string')?.api as string | undefined)
    ?? ctx.modelRegistry.getAll().find(m => m.provider === name)?.api ?? 'openai-completions';
  const keySource = (name: string, entry: ProviderEntry) =>
    readStoredCredential(name) ? 'auth.json'
      : typeof entry.apiKey !== 'string' ? '未设置'
      : entry.apiKey.startsWith('!') ? '命令' : entry.apiKey.startsWith('$') ? '环境变量' : 'models.json';

  async function refresh(ctx: ExtensionContext) {
    try { await ctx.modelRegistry.refresh(); } catch {}
    return ctx.modelRegistry.getError?.();
  }

  const service = {
    async list(ctx: ExtensionContext): Promise<ProviderRow[]> {
      const providers = await file();
      return Object.entries(providers).map(([name, e]) => ({ name, api: apiOf(ctx, name, e), baseUrl: e.baseUrl, models: modelIds(e), keySource: keySource(name, e) }));
    },
    async exists(name: string) { return !!(await file())[name]; },
    isBuiltin(ctx: ExtensionContext, name: string) { return ctx.modelRegistry.getAll().some(m => m.provider === name); },
    hasStoredKey(name: string) { return !!readStoredCredential(name); },

    /** Endpoint, protocol and resolved key for an existing provider. */
    async connection(ctx: ExtensionContext, name: string): Promise<Conn> {
      const entry = (await file())[name];
      if (!entry) throw new Error(`${name} 不在 models.json 中`);
      const api = apiOf(ctx, name, entry);
      const baseUrl = entry.baseUrl ?? ctx.modelRegistry.getAll().find(m => m.provider === name)?.baseUrl;
      let apiKey: string | undefined;
      try { apiKey = await ctx.modelRegistry.getApiKeyForProvider(name); } catch {}
      if (!apiKey && typeof entry.apiKey === 'string' && !/^[$!]/.test(entry.apiKey)) apiKey = entry.apiKey;
      if (!baseUrl || !apiKey) throw new Error(`${name} 缺少 Base URL 或 API Key`);
      return { api, baseUrl, apiKey };
    },

    async fetch(conn: Conn, signal?: AbortSignal) {
      return (await fetchModelIds(conn.api, conn.baseUrl, conn.apiKey, { timeoutMs: o.fetchTimeoutMs, signal })).ids;
    },

    describe(ctx: ExtensionContext, id: string, api: string, provider: string): string {
      const t = findTemplate(id, api, catalog(ctx), provider);
      if (!t) return '无内置元数据';
      const k = typeof t.contextWindow === 'number' ? `${t.contextWindow >= 1e6 ? t.contextWindow / 1e6 + 'M' : Math.round(t.contextWindow / 1000) + 'k'}` : '';
      return [k, t.reasoning ? '推理' : '', (t.input as string[] | undefined)?.includes('image') ? '图像' : '', `参照 ${t.provider}`].filter(Boolean).join(' · ');
    },

    /** Endpoint and models go to models.json; the key goes to auth.json like /login. */
    async create(ctx: ExtensionContext, name: string, conn: Conn, ids: string[]) {
      const cat = catalog(ctx);
      await setStoredKey(o.authPath, name, conn.apiKey, o.write);
      await updateModelsFile(o.modelsPath, data => {
        providersOf(data)[name] = selectModels({ baseUrl: conn.baseUrl, api: conn.api }, ids, id => modelEntry(id, conn.api, cat, name));
      }, o.write);
      return refresh(ctx);
    },

    /** Stores the key in auth.json and drops any models.json apiKey so there is one source. */
    async setKey(ctx: ExtensionContext, name: string, key: string) {
      await setStoredKey(o.authPath, name, key, o.write);
      await updateModelsFile(o.modelsPath, data => {
        const target = providersOf(data)[name];
        if (!target || !('apiKey' in target)) return false;
        delete target.apiKey;
      }, o.write);
      return refresh(ctx);
    },

    async setModels(ctx: ExtensionContext, name: string, ids: string[]) {
      const entry = (await file())[name];
      if (!entry) throw new Error(`${name} 不在 models.json 中`);
      const api = apiOf(ctx, name, entry), cat = catalog(ctx);
      const diff = diffIds(modelIds(entry), ids);
      if (diff.added.length || diff.removed.length) {
        await updateModelsFile(o.modelsPath, data => {
          const target = providersOf(data)[name];
          if (!target) return false;
          selectModels(target, ids, id => modelEntry(id, api, cat, name));
        }, o.write);
        await refresh(ctx);
      }
      return diff;
    },

    async patch(ctx: ExtensionContext, name: string, patch: Partial<ProviderEntry>) {
      await updateModelsFile(o.modelsPath, data => {
        const target = providersOf(data)[name];
        if (!target) return false;
        Object.assign(target, patch);
        // A model-level api would override the new provider api.
        if (patch.api) for (const m of target.models ?? []) delete m.api;
      }, o.write);
      return refresh(ctx);
    },

    async remove(ctx: ExtensionContext, name: string) {
      await updateModelsFile(o.modelsPath, data => { const p = providersOf(data); if (!p[name]) return false; delete p[name]; }, o.write);
      if (readStoredCredential(name)?.type === 'api_key') await setStoredKey(o.authPath, name, undefined, o.write);
      await service.disable(ctx, name);
      return refresh(ctx);
    },

    async probe(ctx: ExtensionContext, provider: string, id: string): Promise<Probe> {
      const model = ctx.modelRegistry.find(provider, id);
      if (!model) return { ok: false, ms: 0, error: '模型未加载' };
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), o.probeTimeoutMs);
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
    },

    /** Adds patterns when enabledModels is set; unset means every model already cycles. Returns the number added. */
    async enable(ctx: ExtensionContext, patterns: string[]) {
      const settings = SettingsManager.create(ctx.cwd, o.agentDir);
      const current = settings.getEnabledModels();
      if (!current?.length) return 0;
      const added = patterns.filter(p => !current.includes(p));
      if (added.length) { settings.setEnabledModels([...current, ...added]); await settings.flush(); }
      return added.length;
    },

    async disable(ctx: ExtensionContext, provider: string) {
      try {
        const settings = SettingsManager.create(ctx.cwd, o.agentDir);
        const current = settings.getEnabledModels();
        if (!current?.length) return;
        const next = current.filter(p => !p.startsWith(`${provider}/`));
        if (next.length !== current.length) { settings.setEnabledModels(next); await settings.flush(); }
      } catch {}
    },

    async switchTo(ctx: ExtensionContext, provider: string, id: string): Promise<string | undefined> {
      const model = ctx.modelRegistry.find(provider, id);
      if (!model) return `找不到 ${provider}/${id}`;
      return await pi.setModel(model) ? undefined : `${provider} 没有可用的认证信息`;
    },
  };
  return service;
}

export type Service = ReturnType<typeof createService>;
