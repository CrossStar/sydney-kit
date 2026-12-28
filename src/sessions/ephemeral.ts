// Ephemeral sessions: delete the session file when Pi exits or moves to another session.
// Adapted from pi-ephemeral 0.1.6 by Warren Winter (MIT, see vendor/pi-ephemeral-LICENSE.txt).
// Differences: the file is not deleted on /reload (the session continues), and deletion
// only touches .jsonl files inside the session directory.
import { SessionManager, type ExtensionAPI, type ExtensionContext, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { existsSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ephemeral as config } from '../../config';

export const ENTRY_TYPE = 'ephemeral-mode';
const STATUS_KEY = 'ephemeral';

/** Last ephemeral-mode entry on the branch wins, so /tree restores the branch's own state. */
export function isEphemeral(entries: readonly SessionEntry[]): boolean {
  let enabled = false;
  for (const entry of entries) {
    if (entry.type === 'custom' && entry.customType === ENTRY_TYPE) enabled = (entry.data as { enabled?: boolean } | undefined)?.enabled === true;
  }
  return enabled;
}

export default function ephemeral(pi: ExtensionAPI) {
  let enabled = false;

  const show = (ctx: ExtensionContext) => {
    if (!ctx.hasUI) return;
    ctx.ui.setStatus(STATUS_KEY, enabled ? ctx.ui.theme.fg('warning', config.indicator) : undefined);
  };
  const restore = (ctx: ExtensionContext) => { enabled = isEphemeral(ctx.sessionManager.getBranch()); show(ctx); };
  const hide = (ctx: ExtensionContext) => { if (ctx.hasUI) ctx.ui.setStatus(STATUS_KEY, undefined); };

  async function remove(file: string, sessionDir: string | undefined) {
    // Never delete anything outside the session directory.
    if (!file.endsWith('.jsonl') || (sessionDir && dirname(resolve(file)) !== resolve(sessionDir))) return;
    if (!existsSync(file)) return;
    try {
      const { code } = await pi.exec('trash', [file], { timeout: 5000 });
      if (code === 0 && !existsSync(file)) return;
    } catch { /* trash not available */ }
    try { if (existsSync(file)) unlinkSync(file); } catch { /* best effort */ }
  }

  async function toggle(ctx: ExtensionContext) {
    enabled = !enabled;
    pi.appendEntry(ENTRY_TYPE, { enabled });
    show(ctx);
    if (!ctx.hasUI) return;
    if (!ctx.sessionManager.getSessionFile()) ctx.ui.notify('当前会话本来就不写文件，无需删除', 'info');
    else ctx.ui.notify(enabled ? '临时会话：退出或切换会话时删除本会话文件' : '已取消临时会话：会话文件会保留', enabled ? 'warning' : 'info');
  }

  pi.on('session_start', async (event, ctx) => {
    // After /new, /resume or /fork the previous session's file is no longer in use.
    const previous = (event as { previousSessionFile?: string }).previousSessionFile;
    const current = ctx.sessionManager.getSessionFile();
    if ((event.reason === 'new' || event.reason === 'resume' || event.reason === 'fork') && previous && previous !== current) {
      let wasEphemeral = false;
      try { wasEphemeral = isEphemeral(SessionManager.open(previous).getBranch()); } catch { /* unreadable: keep it */ }
      if (wasEphemeral) await remove(previous, dirname(previous));
    }
    restore(ctx);
  });
  pi.on('session_tree', async (_event, ctx) => restore(ctx));
  pi.on('session_before_switch', async (_event, ctx) => hide(ctx));
  pi.on('session_before_fork', async (_event, ctx) => hide(ctx));
  pi.on('session_shutdown', async (event, ctx) => {
    // Only on quit: /reload keeps the same session, and new/resume/fork are handled
    // by the next session_start, which can still read the old file's state.
    if (!enabled || event.reason !== 'quit') return;
    const file = ctx.sessionManager.getSessionFile();
    if (file) await remove(file, ctx.sessionManager.getSessionDir());
  });

  pi.registerCommand('ephemeral', {
    description: '切换临时会话：开启后退出或切换会话时删除本会话文件',
    handler: async (_args, ctx) => toggle(ctx),
  });
  pi.registerShortcut(config.shortcut, { description: '切换临时会话', handler: async ctx => toggle(ctx) });
}
