import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { join } from 'node:path';
import { models as cfg } from '../../config';
import { overlayOptions } from './frame';
import { Picker, type Keybindings, type PickerItem } from './picker';
import { buildRows, keyOf, loadPrefs, pushRecent, savePrefs, toggleFavorite, type Prefs, type Section } from './prefs';
import { createService, type Probe } from './service';
import { readModelsFile, providersOf } from './store';
import { probeKey, ProviderWindow, QuickWindow, type Action } from './window';

const subcommands = ['add', 'list', 'sync', 'test', 'edit', 'remove', 'switch'] as const;
const sectionNames: Record<Section, string> = { route: '⇄ 换线路 · 同一模型的其他中转', favorite: '★ 收藏', recent: '最近使用', all: '全部可用' };

export default function models(pi: ExtensionAPI) {
  const agentDir = getAgentDir();
  const modelsPath = join(agentDir, 'models.json');
  const kitDir = join(agentDir, 'sydney-kit');
  const prefsPath = join(kitDir, 'model-prefs.json');
  const service = createService(pi, {
    agentDir, modelsPath, authPath: join(agentDir, 'auth.json'),
    write: { backupDir: join(kitDir, 'backups'), keepBackups: cfg.keepBackups },
    fetchTimeoutMs: cfg.fetchTimeoutMs, probeTimeoutMs: cfg.probeTimeoutMs,
  });
  // Probe results survive window reopen within this Pi process.
  const probes = new Map<string, Probe>();
  let prefs: Prefs | undefined;
  const getPrefs = async () => prefs ??= await loadPrefs(prefsPath);

  pi.on('model_select', async event => {
    try { await savePrefs(prefsPath, pushRecent(await getPrefs(), keyOf(event.model), cfg.recentLimit)); } catch {}
  });

  async function openManager(ctx: ExtensionContext, action?: Action, name?: string) {
    let window: ProviderWindow | undefined;
    const notice = await ctx.ui.custom<{ text: string; level: 'info' | 'warning' | 'error' } | undefined>((tui: any, theme: any, keybindings: Keybindings, done) => {
      window = new ProviderWindow({ ctx, service, theme, keys: keybindings, probes, requestRender: () => tui.requestRender(), close: done });
      void window.start(action, name);
      return window as any;
    }, { overlay: true, overlayOptions: overlayOptions as any, blocked: { kind: 'question', message: '中转管理' } });
    window?.dispose();
    if (notice) ctx.ui.notify(notice.text, notice.level);
  }

  async function quickPick(ctx: ExtensionContext) {
    if (ctx.mode !== 'tui') return;
    const current = ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined;
    const available = ctx.modelRegistry.getAvailable().map(m => ({ provider: m.provider, id: m.id, name: m.name }));
    const p = await getPrefs();
    const probeText = (m: { provider: string; id: string }) => {
      const r = probes.get(probeKey(m.provider, m.id));
      return !r ? '' : r.ok ? `✓ ${r.ms}ms` : '✗';
    };
    const toItems = (): PickerItem[] => buildRows(current, available, p).map(({ model: m, section }) => ({
      key: keyOf(m),
      label: `${p.favorites.includes(keyOf(m)) ? '★ ' : ''}${m.id}`,
      detail: [m.provider, probeText(m)].filter(Boolean).join(' · '),
      section: sectionNames[section],
    }));
    const key = await ctx.ui.custom<string | undefined>((tui: any, theme: any, keybindings: Keybindings, done) => {
      const picker = new Picker({
        items: toItems(),
        onSubmit: r => done(r.key),
        onCancel: () => done(undefined),
        onChange: () => tui.requestRender(),
        onTab: async item => { toggleFavorite(p, item.key); await savePrefs(prefsPath, p).catch(() => {}); return toItems(); },
      }, keybindings);
      return new QuickWindow(picker, theme, current ? `当前 ${current.provider}/${current.id}` : '未选择模型') as any;
    }, { overlay: true, overlayOptions: overlayOptions as any, blocked: { kind: 'question', message: '切换模型' } });
    if (!key) return;
    const slash = key.indexOf('/');
    const error = await service.switchTo(ctx, key.slice(0, slash), key.slice(slash + 1));
    if (error) ctx.ui.notify(error, 'error');
  }

  pi.registerCommand('provider', {
    description: '中转管理窗口：add / sync / test / edit / remove <名称>，switch 快速切换模型',
    getArgumentCompletions: async (prefix: string) => {
      const [sub, rest] = prefix.split(/\s+/, 2);
      if (rest === undefined) {
        const items = subcommands.filter(s => s.startsWith(sub)).map(s => ({ value: s, label: s }));
        return items.length ? items : null;
      }
      if (!['sync', 'test', 'edit', 'remove'].includes(sub)) return null;
      const names = Object.keys(providersOf(await readModelsFile(modelsPath).catch(() => ({})))).filter(n => n.startsWith(rest));
      return names.length ? names.map(n => ({ value: `${sub} ${n}`, label: n })) : null;
    },
    handler: async (args, ctx) => {
      if (ctx.mode !== 'tui') { ctx.ui.notify('/provider 需要交互界面', 'error'); return; }
      const [sub, arg] = args.trim().split(/\s+/, 2);
      try {
        if (sub === 'switch') return await quickPick(ctx);
        if (!sub || sub === 'list') return await openManager(ctx);
        if (!(subcommands as readonly string[]).includes(sub)) { ctx.ui.notify(`未知子命令 ${sub}；可用：${subcommands.join(' / ')}`, 'warning'); return; }
        await openManager(ctx, sub as Action, arg);
      } catch (error: any) {
        ctx.ui.notify(`/provider 失败：${String(error?.message ?? error).slice(0, 400)}`, 'error');
      }
    },
  });

  pi.registerShortcut(cfg.shortcut, {
    description: '快速切换模型（换线路 / 收藏 / 最近）',
    handler: async ctx => { try { await quickPick(ctx); } catch (error) { ctx.ui.notify(`切换失败：${String(error).slice(0, 200)}`, 'error'); } },
  });
}
