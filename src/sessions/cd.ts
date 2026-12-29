// /cd: move the current session to another working directory.
// Pi has no API to change a running session's cwd, so the session is copied into the target directory's
// session store (same entries, new header cwd) and Pi switches to the copy, the same way Pi itself forks a
// session whose directory is gone. The old file then goes to the trash, so the session exists once.
import { SessionManager, type ExtensionAPI, type ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import type { AutocompleteItem } from '@earendil-works/pi-tui';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { cd as config } from '../../config';

/** Expand `~` and resolve against the session's cwd. */
export function resolveTarget(input: string, cwd: string, home = homedir()): string {
  let path = input.trim();
  if (path.length > 1 && /^(["']).*\1$/.test(path)) path = path.slice(1, -1);
  if (path === '~') return home;
  if (path.startsWith('~/') || path.startsWith('~\\')) path = join(home, path.slice(2));
  return isAbsolute(path) ? resolve(path) : resolve(cwd, path);
}

/** Subdirectories completing `prefix`, relative to cwd (or absolute / ~ when the prefix is). */
export function completeDirectories(prefix: string, cwd: string, limit = config.completionLimit, home = homedir()): AutocompleteItem[] {
  const cut = Math.max(prefix.lastIndexOf('/'), prefix.lastIndexOf('\\'));
  const typedDir = cut >= 0 ? prefix.slice(0, cut + 1) : '';
  const partial = cut >= 0 ? prefix.slice(cut + 1) : prefix;
  let names: string[];
  try {
    names = readdirSync(typedDir ? resolveTarget(typedDir, cwd, home) : cwd, { withFileTypes: true })
      .filter(d => d.isDirectory() || (d.isSymbolicLink() && isDirectory(join(typedDir ? resolveTarget(typedDir, cwd, home) : cwd, d.name))))
      .map(d => d.name);
  } catch { return []; }
  const showHidden = partial.startsWith('.');
  return names
    .filter(n => n.startsWith(partial) && (showHidden || !n.startsWith('.')))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, limit)
    .map(n => ({ value: `${typedDir}${n}/`, label: `${n}/` }));
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/**
 * Write a copy of the current session whose header names `target` as its cwd. Returns the new file.
 * Uses the in-memory entries, so a session not yet written to disk (no conversation) moves too.
 */
export function copySession(sm: Pick<SessionManager, 'getHeader' | 'getEntries' | 'getSessionDir' | 'getCwd' | 'getSessionFile'>, target: string): string {
  const source = sm.getSessionFile();
  // Keep a custom session directory (--session-dir); otherwise use the target's default directory.
  const defaultDir = SessionManager.create(sm.getCwd()).getSessionDir();
  const customDir = resolve(sm.getSessionDir()) === resolve(defaultDir) ? undefined : sm.getSessionDir();
  // A fresh manager supplies a valid id, file name and header; it writes nothing itself.
  const fresh = SessionManager.create(target, customDir);
  const file = fresh.getSessionFile();
  const header = fresh.getHeader();
  if (!file || !header) throw new Error('cannot create the session file');
  // parentSession names the file this copy replaces, as Pi's own /fork does; other extensions use it to
  // recognise the new session as the continuation of the old one.
  const lines = [{ ...header, ...(source ? { parentSession: resolve(source) } : {}) }, ...sm.getEntries()].map(e => JSON.stringify(e));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines.join('\n') + '\n', { flag: 'wx' });
  return file;
}

export default function cdCommand(pi: ExtensionAPI) {
  let cwd = process.cwd();
  pi.on('session_start', (_event, ctx) => { cwd = ctx.cwd; });

  // Runs after the switch, when this extension's pi and ctx are stale, so it uses Node directly.
  async function trash(file: string) {
    if (!file.endsWith('.jsonl') || !existsSync(file)) return;
    await new Promise<void>(done => execFile('trash', [file], { timeout: 5000 }, () => done()));
    try { if (existsSync(file)) unlinkSync(file); } catch { /* best effort */ }
  }

  pi.registerCommand('cd', {
    description: '切换当前会话的工作目录（会话移到新目录，历史保留）',
    getArgumentCompletions: prefix => {
      const items = completeDirectories(prefix, cwd);
      return items.length ? items : null;
    },
    handler: async (args, ctx: ExtensionCommandContext) => {
      const notify = (msg: string, type: 'info' | 'warning' | 'error' = 'info') => ctx.hasUI ? ctx.ui.notify(msg, type) : console.log(msg);
      if (!args.trim()) { notify(`当前目录：${ctx.cwd}\n用法：/cd <目录>（相对当前目录，支持 ~）`); return; }
      const target = resolveTarget(args, ctx.cwd);
      if (!isDirectory(target)) { notify(`不是目录：${target}`, 'error'); return; }
      if (resolve(target) === resolve(ctx.cwd)) { notify(`已在 ${target}`); return; }
      const oldFile = ctx.sessionManager.getSessionFile();
      if (!oldFile) { notify('内存会话（--no-session）无法切换目录', 'warning'); return; }

      await ctx.waitForIdle();
      let newFile: string;
      try { newFile = copySession(ctx.sessionManager as any, target); }
      catch (error) { notify(`无法复制会话：${(error as Error).message}`, 'error'); return; }

      let moved = false;
      const result = await ctx.switchSession(newFile, {
        withSession: async next => {
          moved = resolve(next.cwd) === resolve(target);
          if (next.hasUI) next.ui.notify(moved ? `工作目录：${target}` : `未能切换到 ${target}，当前目录：${next.cwd}`, moved ? 'info' : 'warning');
        },
      });
      // Cancelled (an extension vetoed the switch): drop the copy, keep the original.
      if (result.cancelled) { try { unlinkSync(newFile); } catch { /* already gone */ } return; }
      // The copy is live; trash the original so the session exists once.
      if (moved) await trash(oldFile);
    },
  });
}

