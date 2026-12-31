// Secrets: the user types a key once into a masked prompt; it is stored encrypted (store.ts). The agent sees only
// names. A bash command that mentions $NAME gets that value exported for that one command, fetched from this
// process with a one-time token, and any value printed back is masked before the model sees the output.
import { getAgentDir, isToolCallEventType, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import { overlayOptions } from '../models/frame';
import { SecretPrompt } from './prompt';
import { SecretStore, validName } from './store';
import { secrets as config } from '../../config';

const fetchScript = fileURLToPath(new URL('./fetch.mjs', import.meta.url));

/** `$NAME` and `${NAME}` references to stored secrets, in order of first use. */
export function referencedSecrets(command: string, names: Iterable<string>): string[] {
  const known = new Set(names), found: string[] = [];
  for (const m of command.matchAll(/\$\{?([A-Z_][A-Z0-9_]*)\}?/g)) if (known.has(m[1]) && !found.includes(m[1])) found.push(m[1]);
  return found;
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export const exportLines = (values: Map<string, string>) => [...values].map(([k, v]) => `export ${k}=${shQuote(v)}\n`).join('');

/** Shell prefix that loads the values before the user's command runs; a failed fetch stops the command. */
export function injectionPrefix(node: string, script: string, socket: string, token: string): string {
  return `__sk_env="$(${shQuote(node)} ${shQuote(script)} ${shQuote(socket)} ${shQuote(token)})" || exit 97; eval "$__sk_env"; unset __sk_env\n`;
}

/** Replace every revealed value (longest first, at least 4 characters) with a marker. */
export function redact(text: string, revealed: Map<string, string>): string {
  let out = text;
  for (const [name, value] of [...revealed].sort((a, b) => b[1].length - a[1].length)) {
    if (value.length >= 4) out = out.split(value).join(`[secret:${name}]`);
  }
  return out;
}

function socketPath(): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\sydney-kit-secrets-${process.pid}-${randomBytes(4).toString('hex')}`;
  const dir = join(process.env.XDG_RUNTIME_DIR || tmpdir(), `sydney-kit-${process.getuid?.() ?? 'u'}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, `secrets-${process.pid}-${randomBytes(4).toString('hex')}.sock`);
}

export default function secrets(pi: ExtensionAPI, store = new SecretStore(join(getAgentDir(), 'sydney-kit', 'secrets.json'),
  { dpapiBlob: join(getAgentDir(), 'sydney-kit', 'secrets.master.dpapi'), keyFile: join(getAgentDir(), 'sydney-kit', 'secrets.master.key') })) {
  const pending = new Map<string, { values: Map<string, string>; expires: number }>();
  /** Values revealed in this process: masked in every tool result. */
  const revealed = new Map<string, string>();
  let server: Server | undefined, serverPath: string | undefined;

  async function ensureServer(): Promise<string> {
    if (server && serverPath) return serverPath;
    const path = socketPath();
    const s = createServer(conn => {
      let buf = '';
      conn.setTimeout(5000, () => conn.destroy());
      conn.on('data', d => {
        buf += d;
        if (!buf.includes('\n')) { if (buf.length > 256) conn.destroy(); return; }
        const token = buf.trim(), entry = pending.get(token);
        pending.delete(token); // one use
        if (!entry || entry.expires < Date.now()) { conn.end('ERR token expired or unknown\n'); return; }
        conn.end('OK\n' + exportLines(entry.values));
      });
      conn.on('error', () => {});
    });
    await new Promise<void>((resolve, reject) => { s.once('error', reject); s.listen(path, () => resolve()); });
    s.unref(); // never keep Pi alive on its own
    server = s; serverPath = path;
    return path;
  }
  function stopServer() {
    pending.clear();
    server?.close(); server = undefined;
    if (serverPath && process.platform !== 'win32') rmSync(serverPath, { force: true });
    serverPath = undefined;
  }

  async function prompt(ctx: ExtensionContext, title: string, summary: string): Promise<string | undefined> {
    return ctx.ui.custom<string | undefined>((tui: any, theme: any, _kb, done) => new SecretPrompt(theme, title, summary, done, () => tui.requestRender()) as any,
      { overlay: true, overlayOptions: { ...overlayOptions, maxHeight: undefined } as any, blocked: { kind: 'question', message: title } } as any);
  }

  async function ask(ctx: ExtensionContext, name: string, note: string | undefined, by: 'user' | 'agent'): Promise<'saved' | 'cancelled'> {
    const where = await store.keyringLabel().catch(() => '系统钥匙串');
    const summary = `${by === 'agent' ? 'agent 请求' : ''}${note ? `${note} · ` : ''}加密保存，主密钥在 ${where}`;
    const value = await prompt(ctx, `密钥 ${name}`, summary);
    if (value === undefined) return 'cancelled';
    await store.set(name, value, note);
    return 'saved';
  }

  pi.on('tool_call', async (event) => {
    if (!isToolCallEventType('bash', event)) return;
    const names = referencedSecrets(event.input.command, (await store.list()).map(s => s.name));
    if (!names.length) return;
    let values: Map<string, string>;
    try { values = await store.reveal(names); }
    catch (error: any) { return { block: true, reason: `无法解密密钥 ${names.join(', ')}：${error?.message ?? error}` }; }
    for (const [k, v] of values) revealed.set(k, v);
    const token = randomBytes(24).toString('hex');
    pending.set(token, { values, expires: Date.now() + config.tokenTtlMs });
    event.input.command = injectionPrefix(process.execPath, fetchScript, await ensureServer(), token) + event.input.command;
  });

  // Mask any value that comes back in a tool's output (a command echoing $TOKEN, a file that contains it).
  pi.on('tool_result', async (event) => {
    if (!revealed.size) return;
    let changed = false;
    const content = event.content.map(c => {
      if (c.type !== 'text') return c;
      const text = redact(c.text, revealed);
      if (text !== c.text) changed = true;
      return text === c.text ? c : { ...c, text };
    });
    return changed ? { content } : undefined;
  });

  pi.on('session_shutdown', () => stopServer());

  pi.registerTool({
    name: 'secret',
    label: 'Secret',
    description: 'Stored secrets (API keys, tokens, passwords). action=list shows the names of stored secrets (never their values). action=request asks the user to type a secret into a masked prompt and stores it encrypted under name; the value is never shown to you. To use a secret, write $NAME in a bash command: the value is exported for that command only, and printed values are masked as [secret:NAME].',
    promptSnippet: 'List stored secrets by name, or ask the user to enter one into a masked prompt',
    promptGuidelines: [
      'Never ask the user to paste a key, token or password into the chat; call secret with action=request instead, then use $NAME in bash.',
      'Refer to a stored secret in bash as $NAME (e.g. curl -H "Authorization: Bearer $GITHUB_TOKEN"); do not echo, print or write secret values to files.',
    ],
    parameters: Type.Object({
      action: Type.Union([Type.Literal('list'), Type.Literal('request')]),
      name: Type.Optional(Type.String({ description: 'UPPER_SNAKE_CASE name, e.g. GITHUB_TOKEN (request only)' })),
      note: Type.Optional(Type.String({ description: 'What the secret is for, shown to the user (request only)' })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} });
      if (params.action === 'list') {
        const list = await store.list();
        return text(list.length ? list.map(s => `$${s.name}${s.note ? ` — ${s.note}` : ''}`).join('\n') : 'No secrets stored. Use action=request to ask the user for one.');
      }
      const name = params.name?.trim() ?? '';
      if (!validName(name)) throw new Error('name must be UPPER_SNAKE_CASE (A-Z, 0-9, _), e.g. GITHUB_TOKEN');
      if (await store.has(name)) return text(`$${name} is already stored. Use it in bash as $${name}.`);
      if (!ctx.hasUI) throw new Error('No interactive UI: ask the user to run /secret set ' + name);
      const r = await ask(ctx, name, params.note?.trim() || undefined, 'agent');
      if (r === 'cancelled') throw new Error(`The user cancelled entering $${name}.`);
      return text(`Stored $${name}. Use it in bash as $${name}; its value is masked in output.`);
    },
  });

  const subs = ['set', 'list', 'rm'] as const;
  pi.registerCommand('secret', {
    description: '密钥：set <NAME> [说明] 输入并加密保存，list 列出名称，rm <NAME> 删除；bash 中用 $NAME 引用',
    getArgumentCompletions: async (prefix: string) => {
      const [sub, rest] = prefix.split(/\s+/, 2);
      if (rest === undefined) { const items = subs.filter(s => s.startsWith(sub)).map(s => ({ value: s, label: s })); return items.length ? items : null; }
      if (sub !== 'rm' && sub !== 'set') return null;
      const names = (await store.list().catch(() => [])).map(s => s.name).filter(n => n.startsWith(rest));
      return names.length ? names.map(n => ({ value: `${sub} ${n}`, label: n })) : null;
    },
    handler: async (args, ctx) => {
      const [sub = 'list', name = '', ...noteParts] = args.trim().split(/\s+/).filter(Boolean);
      const note = noteParts.join(' ') || undefined;
      try {
        if (sub === 'list') {
          const list = await store.list();
          ctx.ui.notify(list.length ? list.map(s => `$${s.name}${s.note ? `  ${s.note}` : ''}  （${s.updatedAt.slice(0, 10)}）`).join('\n') : '还没有保存密钥。/secret set <NAME> 添加', 'info');
          return;
        }
        if (sub === 'set') {
          if (!validName(name)) { ctx.ui.notify('用法：/secret set <NAME> [说明]，NAME 用大写字母、数字和下划线，如 GITHUB_TOKEN', 'warning'); return; }
          if (!ctx.hasUI) { ctx.ui.notify('/secret set 需要交互界面', 'error'); return; }
          if (await ask(ctx, name, note, 'user') === 'saved') { revealed.delete(name); ctx.ui.notify(`已加密保存 $${name}；bash 中用 $${name} 引用`, 'info'); }
          return;
        }
        if (sub === 'rm') {
          if (!name) { ctx.ui.notify('用法：/secret rm <NAME>', 'warning'); return; }
          if (!await ctx.ui.confirm('删除密钥？', `$${name}`)) return;
          ctx.ui.notify(await store.remove(name) ? `已删除 $${name}` : `没有 $${name}`, 'info');
          return;
        }
        ctx.ui.notify(`未知子命令 ${sub}；可用：${subs.join(' / ')}`, 'warning');
      } catch (error: any) {
        ctx.ui.notify(`/secret 失败：${String(error?.message ?? error).slice(0, 400)}`, 'error');
      }
    },
  });
}
