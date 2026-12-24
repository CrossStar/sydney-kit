import { getAgentDir, sessionEntryToContextMessages, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { compactStyle as cfg } from '../../config';
import { toolBase } from './catalog';

/**
 * Optional agy-like transcript style, built only on public extension APIs:
 * - consecutive tool calls form a group; only the newest member draws the whole group,
 *   the others render nothing (Pi then drops their leading blank line too);
 * - each member is one header line (plus one error line on failure);
 * - long groups fold their middle into one "… N more actions …" line;
 * - thinking blocks collapse into a single "○ Thought (…)" line.
 * Ctrl+O (expanded tool output) shows the normal per-tool view.
 */

type Slot = { type: 'break' } | { type: 'assistant'; message: any };
export type Member = { render(width: number): string[]; failed(): boolean; name: string; args: any };

export type Owns = (name: string, args: any) => boolean;
/** Default: tools drawn by sydney-kit's compact renderer; remote management actions use their own renderer. */
export const ownsTool: Owns = (name, args) => !(name === 'remote' && args?.action !== 'exec');

const visible = (b: any) => (b?.type === 'text' && !!b.text?.trim()) || (b?.type === 'thinking' && !!b.thinking?.trim());

/** Maps every grouped tool-call id to its group (shared array). Visible text/thinking, user turns and foreign tools split groups. */
export function computeGroups(slots: Slot[], owns: Owns = ownsTool): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let current: string[] = [];
  const close = () => { if (current.length) for (const id of current) out.set(id, current); current = []; };
  for (const slot of slots) {
    if (slot.type === 'break') { close(); continue; }
    const content: any[] = Array.isArray(slot.message?.content) ? slot.message.content : [];
    for (const block of content) {
      if (block?.type === 'toolCall') { if (owns(block.name, block.arguments)) current.push(block.id); else close(); }
      else if (visible(block)) close();
    }
    const stop = slot.message?.stopReason;
    if (stop === 'length' || ((stop === 'error' || stop === 'aborted') && !content.some(b => b?.type === 'toolCall'))) close();
  }
  close();
  return out;
}

const signature = (message: any, ownsTool: Owns) => (Array.isArray(message?.content) ? message.content : [])
  .map((b: any) => b?.type === 'toolCall' ? `c${b.id}${ownsTool(b.name, b.arguments) ? '' : 'x'}` : visible(b) ? b.type[0] : '').join(',') + `|${message?.stopReason ?? ''}`;

const kind = (name: string): string => {
  const base = toolBase(name);
  if (base === 'bash' || base === 'powershell' || name === 'remote') return '条命令';
  if (base === 'read') return '次读取';
  if (['edit', 'write', 'apply_patch'].includes(base)) return '次编辑';
  if (['grep', 'find', 'ls'].includes(base)) return '次搜索';
  return '个其他操作';
};

export function gapLine(members: Member[]): string {
  const counts = new Map<string, number>();
  for (const m of members) counts.set(kind(m.name), (counts.get(kind(m.name)) ?? 0) + 1);
  return `… 另有 ${members.length} 个操作（${[...counts].map(([k, n]) => `${n} ${k}`).join('、')}）…`;
}

export function thinkingLine(markdown: string, width: number): string {
  // The line stays valid Markdown without escapes: markup characters are dropped (\( would start inline math).
  const plain = markdown.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_#>|~\\\[\]<$]/g, '').replace(/\s+/g, ' ').trim();
  const label = 'Thought';
  const room = Math.max(0, width - visibleWidth(`○ ${label} ()`) - 1);
  const summary = room >= 8 && plain ? truncateToWidth(plain, room, '…').replace(/\x1b\[[0-9;]*m/g, '') : '';
  return `○ ${label}` + (summary ? ` (${summary})` : '');
}

export class CompactStyle {
  enabled: boolean;
  private slots: Slot[] = [];
  private live?: number;
  private liveSig?: string;
  private groups = new Map<string, string[]>();
  private members = new Map<string, Member>();
  private owns: Owns = ownsTool;
  constructor(private file?: string, initial: boolean = cfg.enabled) {
    this.enabled = initial;
    if (!file) return;
    try { const v = JSON.parse(readFileSync(file, 'utf8')).enabled; if (typeof v === 'boolean') this.enabled = v; } catch {}
  }

  /** The compact renderer reports which tools it draws (others keep their own renderer and split groups). */
  setOwnership(owns: Owns) { this.owns = owns; this.regroup(); }
  /** Ownership can change once a tool's renderer is resolved; recompute so foreign tools split groups. */
  regroup() { this.liveSig = undefined; this.groups = computeGroups(this.slots, this.owns); }

  set(on: boolean) {
    this.enabled = on;
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ enabled: on }) + '\n');
    renameSync(temp, this.file);
  }

  // ---- transcript sequence ----
  rebuild(entries: any[]) {
    this.slots = [];
    this.live = undefined;
    for (const entry of entries) {
      let messages: any[] = [];
      try { messages = sessionEntryToContextMessages(entry); } catch {}
      for (const m of messages) this.push(m);
    }
    this.groups = computeGroups(this.slots, this.owns);
  }
  private push(message: any) {
    const role = message?.role;
    if (role === 'assistant') this.slots.push({ type: 'assistant', message });
    else if (role === 'user' || role === 'bashExecution' || role === 'compactionSummary' || role === 'branchSummary' || (role === 'custom' && message.display)) {
      if (this.slots.at(-1)?.type !== 'break') this.slots.push({ type: 'break' });
    }
  }
  messageStart(message: any) {
    this.push(message);
    if (message?.role === 'assistant') { this.live = this.slots.length - 1; this.liveSig = undefined; this.update(message); }
    else this.groups = computeGroups(this.slots, this.owns);
  }
  update(message: any, end = false) {
    if (message?.role !== 'assistant' || this.live === undefined) return;
    this.slots[this.live] = { type: 'assistant', message };
    const sig = signature(message, this.owns);
    if (sig !== this.liveSig) { this.liveSig = sig; this.groups = computeGroups(this.slots, this.owns); }
    if (end) this.live = undefined;
  }
  groupOf(id: string) { return this.groups.get(id); }

  // ---- rendering ----
  register(id: string | undefined, member: Member) {
    if (!id) return;
    this.members.delete(id);
    this.members.set(id, member);
    if (this.members.size > cfg.memberLimit) this.members.delete(this.members.keys().next().value!);
  }

  compose(id: string | undefined, width: number, expanded: boolean, theme: any, own: () => string[]): string[] {
    if (!this.enabled || expanded || !id) return own();
    const group = this.groups.get(id) ?? [id];
    const drawn = group.filter(m => m === id || this.members.has(m));
    // Members whose component does not exist yet are skipped, so the group never disappears for a frame.
    const owner = drawn.filter(m => this.members.has(m)).at(-1) ?? id;
    if (owner !== id) return [];
    const list = drawn.map(m => ({ id: m, member: this.members.get(m) })).filter(x => x.member) as { id: string; member: Member }[];
    if (!list.some(x => x.id === id)) return own().slice(0, 1);
    const shown = new Set<number>();
    if (list.length <= cfg.maxGroup) list.forEach((_, i) => shown.add(i));
    else {
      for (let i = 0; i < cfg.groupHead; i++) shown.add(i);
      for (let i = list.length - cfg.groupTail; i < list.length; i++) shown.add(i);
      list.forEach((x, i) => { if (x.member.failed()) shown.add(i); });
    }
    const lines: string[] = [];
    let gap: Member[] = [];
    const flush = () => { if (gap.length) lines.push(truncateToWidth(theme.fg('dim', gapLine(gap)), width, '…')); gap = []; };
    list.forEach((x, i) => {
      if (!shown.has(i)) { gap.push(x.member); return; }
      flush();
      const rendered = x.id === id ? own() : x.member.render(width);
      if (rendered[0] !== undefined) lines.push(rendered[0]);
      if (x.member.failed() && rendered[1] !== undefined) lines.push(rendered[1]);
    });
    flush();
    return lines;
  }
}

export default function registerCompactStyle(pi: ExtensionAPI): CompactStyle {
  const style = new CompactStyle(join(getAgentDir(), 'sydney-kit', 'compact-style.json'));
  const rebuild = (ctx: ExtensionContext) => { try { style.rebuild(ctx.sessionManager.buildContextEntries()); } catch {} };
  pi.on('session_start', (_e, ctx) => rebuild(ctx));
  pi.on('session_tree', (_e, ctx) => rebuild(ctx));
  pi.on('session_compact', (_e, ctx) => rebuild(ctx));
  pi.on('message_start', e => style.messageStart(e.message));
  pi.on('message_update', e => style.update(e.message));
  pi.on('message_end', e => style.update(e.message, true));

  pi.registerMarkdownTransformer((markdown, c) => style.enabled && c.messageType === 'assistant-thinking' ? thinkingLine(markdown, c.availableWidth) : markdown,
    { messageTypes: ['assistant-thinking'] });

  pi.registerCommand('compact-style', {
    description: '紧凑输出样式：on / off（不带参数为切换）',
    getArgumentCompletions: (prefix: string) => ['on', 'off'].filter(s => s.startsWith(prefix)).map(s => ({ value: s, label: s })),
    handler: async (args, ctx) => {
      const arg = args.trim();
      const next = arg === 'on' ? true : arg === 'off' ? false : arg ? undefined : !style.enabled;
      if (next === undefined) { ctx.ui.notify('用法：/compact-style [on|off]', 'warning'); return; }
      try { style.set(next); } catch (error) { ctx.ui.notify(`保存设置失败：${String(error)}`, 'warning'); }
      // Re-runs Markdown transforms on existing assistant messages; tool rows recompose on the next frame.
      ctx.ui.setHiddenThinkingLabel();
      ctx.ui.notify(`紧凑样式：${next ? '开' : '关'}`, 'info');
    },
  });
  return style;
}
