// /context: estimate what occupies the model context, by category.
// Pure functions only; inputs come from Pi's public extension API (see ./index.ts).

/** chars/4, the same heuristic Pi's own estimateTokens uses. */
export const tokensOf = (chars: number) => Math.ceil(Math.max(0, chars) / 4);
/** Pi counts an image as 4800 characters. */
const IMAGE_CHARS = 4800;

export type CategoryKey = 'system' | 'builtinTools' | 'extensionTools' | 'contextFiles' | 'skills' | 'messages';
export const categoryOrder: CategoryKey[] = ['system', 'builtinTools', 'extensionTools', 'contextFiles', 'skills', 'messages'];

export type Item = { label: string; tokens: number };
export type MessageKey = 'user' | 'assistant' | 'thinking' | 'toolCalls' | 'toolResults' | 'other';
export const messageOrder: MessageKey[] = ['user', 'assistant', 'thinking', 'toolCalls', 'toolResults', 'other'];

export interface ContextReport {
  model?: string;
  contextWindow: number;
  /** Token count reported by Pi (last API usage + estimated trailing messages); null when unknown. */
  actualTokens: number | null;
  /** Free tokens kept for auto-compaction; 0 when auto-compaction is off. */
  reserveTokens: number;
  categories: Record<CategoryKey, number>;
  /** Where the system prompt came from: the transcript's system messages, or Pi's current prompt before the first request. */
  source: 'transcript' | 'current';
  details: {
    systemSections: Item[];
    contextFiles: Item[];
    skills: Item[];
    skillCount: number;
    extensionTools: Item[];
    builtinTools: Item[];
    messages: Record<MessageKey, number>;
    toolResultsByTool: Item[];
    messageCount: number;
  };
}

type Content = string | Array<{ type: string; text?: string }> | undefined;
const contentChars = (content: Content): number => {
  if (typeof content === 'string') return content.length;
  let chars = 0;
  for (const block of content ?? []) chars += block.type === 'image' ? IMAGE_CHARS : (block.text?.length ?? 0);
  return chars;
};
const toolChars = (tool: { name: string; description?: string; parameters?: unknown }) =>
  JSON.stringify({ name: tool.name, description: tool.description ?? '', parameters: tool.parameters ?? {} }).length;

export type ToolDecl = { name: string; description?: string; parameters?: unknown };
export interface SystemState { content: string; sections: Record<string, string>; tools: ToolDecl[] }

/** Replay system messages in order: content appends, sections patch by name (null removes), tools add/remove. */
export function replaySystem(messages: readonly any[]): SystemState | undefined {
  const content: string[] = [];
  const sections = new Map<string, string>();
  const tools = new Map<string, ToolDecl>();
  let seen = false;
  for (const m of messages) {
    if (m?.role !== 'system') continue;
    seen = true;
    const text = typeof m.content === 'string' ? m.content : (m.content ?? []).map((b: any) => b.text ?? '').join('');
    if (text) content.push(text);
    for (const [name, value] of Object.entries(m.sections ?? {})) value === null ? sections.delete(name) : sections.set(name, value as string);
    for (const t of m.toolsRemoved ?? []) tools.delete(t.name);
    for (const t of m.toolsAdded ?? []) tools.set(t.name, t);
  }
  return seen ? { content: content.join('\n\n'), sections: Object.fromEntries(sections), tools: [...tools.values()] } : undefined;
}

/** Split a rendered prompt back into `<name>…</name>` sections; untagged text becomes `preamble`. */
export function splitPrompt(prompt: string): Record<string, string> {
  const sections: Record<string, string> = {};
  const pattern = /^<([A-Za-z_][\w-]*)>\n[\s\S]*?\n<\/\1>$/gm;
  let rest = prompt;
  for (const match of prompt.matchAll(pattern)) {
    sections[match[1]] = match[0];
    rest = rest.replace(match[0], '');
  }
  if (rest.trim()) sections.preamble = rest.trim();
  return sections;
}

export interface AnalyzeInput {
  /** Model-visible messages of the active branch (SessionProjection.messages). */
  messages: readonly any[];
  /** Used when the transcript has no system message yet (before the first request). */
  currentPrompt?: string;
  currentTools?: ToolDecl[];
  /** Tool names that Pi itself provides (sourceInfo path `builtin:*`). */
  builtinToolNames: ReadonlySet<string>;
  contextFiles?: ReadonlyArray<{ path: string; content: string }>;
  skills?: ReadonlyArray<{ name: string; description: string; filePath: string; disableModelInvocation?: boolean }>;
  model?: string;
  contextWindow: number;
  actualTokens: number | null;
  reserveTokens: number;
}

const byTokens = (a: Item, b: Item) => b.tokens - a.tokens || a.label.localeCompare(b.label);

export function analyzeContext(input: AnalyzeInput): ContextReport {
  const replayed = replaySystem(input.messages);
  const system: SystemState = replayed ?? {
    content: '',
    sections: splitPrompt(input.currentPrompt ?? ''),
    tools: input.currentTools ?? [],
  };

  // ---- system prompt sections ----
  const sectionTokens = (name: string) => tokensOf(system.sections[name]?.length ?? 0);
  const systemSections: Item[] = [];
  for (const [name, text] of Object.entries(system.sections)) {
    if (name === 'project_context' || name === 'skills') continue;
    systemSections.push({ label: name, tokens: tokensOf(text.length) });
  }
  if (system.content) systemSections.push({ label: '(content)', tokens: tokensOf(system.content.length) });
  systemSections.sort(byTokens);

  const contextFiles = (input.contextFiles ?? []).map(f => ({ label: f.path, tokens: tokensOf(f.content.length) })).sort(byTokens);
  const visibleSkills = (input.skills ?? []).filter(s => !s.disableModelInvocation);
  // Each skill renders as a <skill> block with name, description and location.
  const skills = visibleSkills.map(s => ({ label: s.name, tokens: tokensOf(s.name.length + s.description.length + s.filePath.length + 60) })).sort(byTokens);

  // ---- tools ----
  const builtinTools: Item[] = [];
  const extensionTools: Item[] = [];
  for (const tool of system.tools) (input.builtinToolNames.has(tool.name) ? builtinTools : extensionTools).push({ label: tool.name, tokens: tokensOf(toolChars(tool)) });
  builtinTools.sort(byTokens);
  extensionTools.sort(byTokens);

  // ---- conversation ----
  const msg: Record<MessageKey, number> = { user: 0, assistant: 0, thinking: 0, toolCalls: 0, toolResults: 0, other: 0 };
  const perTool = new Map<string, number>();
  let messageCount = 0;
  for (const m of input.messages) {
    if (!m || m.role === 'system') continue;
    messageCount++;
    switch (m.role) {
      case 'user': msg.user += tokensOf(contentChars(m.content)); break;
      case 'assistant':
        for (const block of m.content ?? []) {
          if (block.type === 'text') msg.assistant += tokensOf(block.text?.length ?? 0);
          else if (block.type === 'thinking') msg.thinking += tokensOf(block.thinking?.length ?? 0);
          else if (block.type === 'toolCall') msg.toolCalls += tokensOf((block.name?.length ?? 0) + JSON.stringify(block.arguments ?? {}).length);
        }
        break;
      case 'toolResult': {
        const t = tokensOf(contentChars(m.content));
        msg.toolResults += t;
        const name = m.toolName ?? '?';
        perTool.set(name, (perTool.get(name) ?? 0) + t);
        break;
      }
      case 'bashExecution': if (!m.excludeFromContext) msg.other += tokensOf((m.command?.length ?? 0) + (m.output?.length ?? 0)); break;
      case 'branchSummary': case 'compactionSummary': msg.other += tokensOf(m.summary?.length ?? 0); break;
      default: msg.other += tokensOf(contentChars(m.content));
    }
  }
  const toolResultsByTool = [...perTool].map(([label, tokens]) => ({ label, tokens })).sort(byTokens);

  const sum = (items: Item[]) => items.reduce((n, i) => n + i.tokens, 0);
  const categories: Record<CategoryKey, number> = {
    system: sum(systemSections),
    builtinTools: sum(builtinTools),
    extensionTools: sum(extensionTools),
    // Section totals include the surrounding tags and instructions. A missing section means the prompt does not carry them.
    contextFiles: sectionTokens('project_context'),
    skills: sectionTokens('skills'),
    messages: messageOrder.reduce((n, k) => n + msg[k], 0),
  };

  return {
    model: input.model,
    contextWindow: input.contextWindow,
    actualTokens: input.actualTokens,
    reserveTokens: input.reserveTokens,
    categories,
    source: replayed ? 'transcript' : 'current',
    details: { systemSections, contextFiles, skills, skillCount: visibleSkills.length, extensionTools, builtinTools, messages: msg, toolResultsByTool, messageCount },
  };
}

export const estimatedTotal = (r: ContextReport) => categoryOrder.reduce((n, k) => n + r.categories[k], 0);

/** Auto-compaction reserve for a model, following Pi's resolution: model override, then setting, then default. */
export function reserveFor(settings: any, provider?: string, id?: string): number {
  const c = settings?.compaction ?? {};
  if (c.enabled === false) return 0;
  const override = provider && id ? c.modelOverrides?.[`${provider}/${id}`]?.reserveTokens : undefined;
  return override ?? c.reserveTokens ?? 16384;
}

/**
 * Split `cells` grid cells among segments in proportion to tokens (largest remainder).
 * Any non-empty segment gets at least one cell while cells remain.
 */
export function allocateCells(segments: number[], total: number, cells: number): number[] {
  if (total <= 0 || cells <= 0) return segments.map(() => 0);
  const exact = segments.map(t => Math.max(0, t) / total * cells);
  const out = exact.map(Math.floor);
  for (let i = 0; i < out.length; i++) if (segments[i] > 0 && out[i] === 0) out[i] = 1;
  let used = out.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => ({ i, r: e - Math.floor(e) })).sort((a, b) => b.r - a.r);
  for (const { i } of order) { if (used >= cells) break; if (out[i] < Math.ceil(exact[i])) { out[i]++; used++; } }
  // Over-allocation from the one-cell minimum: take back from the largest segments.
  while (used > cells) {
    let max = 0;
    for (let i = 1; i < out.length; i++) if (out[i] > out[max]) max = i;
    if (out[max] <= 1) break;
    out[max]--; used--;
  }
  return out;
}
