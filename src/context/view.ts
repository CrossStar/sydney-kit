import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { allocateCells, categoryOrder, estimatedTotal, messageOrder, type CategoryKey, type ContextReport, type Item, type MessageKey } from './analyze';

export type Theme = { fg(color: string, text: string): string; bold(text: string): string; getFgAnsi?(color: string): string };
export type Style = { cols: number; rows: number; used: string; free: string; reserve: string; detailLimit: number };

export const labels: Record<CategoryKey, string> = {
  system: '系统提示词', builtinTools: '内置工具', extensionTools: '扩展工具', contextFiles: '上下文文件', skills: '技能', messages: '消息',
};
// Themes may map several tokens to one color; each category takes its first candidate whose color is still unused.
const candidates: Record<CategoryKey, string[]> = {
  system: ['muted'],
  builtinTools: ['syntaxFunction', 'mdHeading', 'syntaxNumber'],
  extensionTools: ['syntaxVariable', 'mdLink', 'syntaxKeyword'],
  contextFiles: ['syntaxString', 'success', 'toolDiffAdded'],
  skills: ['syntaxKeyword', 'thinkingHigh', 'syntaxType'],
  messages: ['accent', 'borderAccent', 'syntaxType'],
};
const fallback = ['syntaxNumber', 'syntaxType', 'mdLink', 'error', 'thinkingHigh', 'success', 'accent'];
const reserved = ['dim', 'warning'];
/** Not cached: Pi's theme object keeps its identity when the user switches themes. */
export function palette(theme: Theme): Record<CategoryKey, string> {
  const ansi = (token: string) => theme.getFgAnsi?.(token) ?? token;
  const used = new Set(reserved.map(ansi));
  const out = {} as Record<CategoryKey, string>;
  for (const key of categoryOrder) {
    const pick = [...candidates[key], ...fallback].find(t => !used.has(ansi(t))) ?? candidates[key][0];
    used.add(ansi(pick));
    out[key] = pick;
  }
  return out;
}
const messageLabels: Record<MessageKey, string> = { user: '用户', assistant: '助手正文', thinking: '思考', toolCalls: '工具调用', toolResults: '工具结果', other: '其他' };

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  if (n < 1_000_000) return Math.round(n / 1000) + 'k';
  return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
}
const percent = (n: number, of: number) => of > 0 ? `${(n / of * 100).toFixed(1)}%` : '';

/** Grid cells in category order, then free, then the compaction reserve at the end. */
function gridCells(r: ContextReport, cells: number): Array<CategoryKey | 'free' | 'reserve'> {
  const used = categoryOrder.map(k => r.categories[k]);
  const reserve = Math.min(r.reserveTokens, Math.max(0, r.contextWindow - used.reduce((a, b) => a + b, 0)));
  const free = Math.max(0, r.contextWindow - used.reduce((a, b) => a + b, 0) - reserve);
  const counts = allocateCells([...used, free, reserve], r.contextWindow, cells);
  const keys = [...categoryOrder, 'free', 'reserve'] as const;
  const out: Array<CategoryKey | 'free' | 'reserve'> = [];
  counts.forEach((n, i) => { for (let j = 0; j < n; j++) out.push(keys[i]); });
  while (out.length < cells) out.push('free');
  return out.slice(0, cells);
}

function legend(r: ContextReport, theme: Theme, style: Style): string[] {
  const colors = palette(theme);
  const total = estimatedTotal(r);
  const window = r.contextWindow;
  const head = r.actualTokens != null
    ? `${formatTokens(r.actualTokens)} / ${formatTokens(window)} tokens（${percent(r.actualTokens, window)}）`
    : window > 0 ? `约 ${formatTokens(total)} / ${formatTokens(window)} tokens（${percent(total, window)}）` : `约 ${formatTokens(total)} tokens`;
  const lines = [theme.bold(r.model ?? '未选择模型'), theme.fg('muted', head)];
  if (r.actualTokens != null) lines.push(theme.fg('dim', `分类估算合计 ${formatTokens(total)}`));
  lines.push('');
  for (const key of categoryOrder) {
    const n = r.categories[key];
    if (!n && key !== 'messages') continue;
    lines.push(`${theme.fg(colors[key], style.used)} ${labels[key]}：${formatTokens(n)}${window ? theme.fg('dim', ` (${percent(n, window)})`) : ''}`);
  }
  if (window > 0) {
    const reserve = Math.min(r.reserveTokens, Math.max(0, window - total));
    const free = Math.max(0, window - total - reserve);
    lines.push(`${theme.fg('dim', style.free)} 空闲：${formatTokens(free)}${theme.fg('dim', ` (${percent(free, window)})`)}`);
    if (reserve) lines.push(`${theme.fg('warning', style.reserve)} 压缩预留：${formatTokens(reserve)}${theme.fg('dim', ` (${percent(reserve, window)})`)}`);
  }
  return lines;
}

function section(title: string, items: Item[], theme: Theme, limit: number, note = ''): string[] {
  if (!items.length) return [];
  const out = [theme.bold(title) + theme.fg('dim', note)];
  const shown = items.slice(0, limit);
  for (const item of shown) out.push(`  ${theme.fg('muted', '└')} ${item.label}：${formatTokens(item.tokens)}`);
  const rest = items.slice(limit);
  if (rest.length) out.push(theme.fg('dim', `  … 另外 ${rest.length} 项，共 ${formatTokens(rest.reduce((n, i) => n + i.tokens, 0))}`));
  return out;
}

/** Detail blocks, one per category; `limit` caps the items listed in each. */
export function detailBlocks(r: ContextReport, theme: Theme, limit: number): string[][] {
  const d = r.details;
  const messages: Item[] = messageOrder.filter(k => d.messages[k] > 0).map(k => ({ label: messageLabels[k], tokens: d.messages[k] }))
    .sort((a, b) => b.tokens - a.tokens); // largest first, so a shortened list keeps what matters
  return [
    section('系统提示词分段', d.systemSections, theme, limit, r.source === 'current' ? '（尚未发送）' : ''),
    section('上下文文件', d.contextFiles, theme, limit),
    section('技能', d.skills, theme, limit, `（${d.skillCount} 个）`),
    section('扩展工具', d.extensionTools, theme, limit),
    section('内置工具', d.builtinTools, theme, limit),
    section('消息', messages, theme, limit, `（${d.messageCount} 条）`),
    section('工具结果（按工具）', d.toolResultsByTool, theme, limit),
  ].filter(b => b.length);
}

const pad = (text: string, width: number) => {
  const t = visibleWidth(text) > width ? truncateToWidth(text, width, '…') : text;
  return t + ' '.repeat(Math.max(0, width - visibleWidth(t)));
};
const COLUMN_GAP = 3;

/** Pack blocks into side-by-side columns (each block goes to the shortest column) to use the terminal width. */
export function packColumns(blocks: string[][], width: number, minColumn = 26, maxColumn = 44): string[] {
  if (!blocks.length) return [];
  const natural = Math.max(...blocks.flat().map(l => visibleWidth(l)));
  const column = Math.max(minColumn, Math.min(maxColumn, natural));
  const count = Math.max(1, Math.min(blocks.length, Math.floor((width + COLUMN_GAP) / (column + COLUMN_GAP))));
  if (count === 1) return blocks.flatMap((b, i) => i ? ['', ...b] : b);
  const columnWidth = Math.floor((width - COLUMN_GAP * (count - 1)) / count);
  const columns: string[][] = Array.from({ length: count }, () => []);
  for (const block of blocks) {
    const target = columns.reduce((best, c) => c.length < best.length ? c : best, columns[0]);
    if (target.length) target.push('');
    target.push(...block);
  }
  const height = Math.max(...columns.map(c => c.length));
  const out: string[] = [];
  for (let row = 0; row < height; row++) out.push(columns.map(c => pad(c[row] ?? '', columnWidth)).join(' '.repeat(COLUMN_GAP)).trimEnd());
  return out;
}

/**
 * `hint` names the way to show everything (omitted when expanded); `note` is an extra dim line at the end.
 * `maxRows`, when set and not expanded, shrinks the per-category item count until the report fits.
 */
export function renderReport(r: ContextReport, theme: Theme, width: number, style: Style, expanded: boolean, hint: string, note = '', maxRows = Infinity): string[] {
  const grid: string[] = [];
  if (r.contextWindow > 0 && style.cols > 0 && style.rows > 0) {
    const cells = gridCells(r, style.cols * style.rows);
    const colors = palette(theme);
    const glyph = (k: CategoryKey | 'free' | 'reserve') => k === 'free' ? theme.fg('dim', style.free) : k === 'reserve' ? theme.fg('warning', style.reserve) : theme.fg(colors[k], style.used);
    for (let row = 0; row < style.rows; row++) grid.push(cells.slice(row * style.cols, (row + 1) * style.cols).map(glyph).join(' '));
  }
  const side = legend(r, theme, style);
  const gridWidth = grid.length ? visibleWidth(grid[0]) : 0;
  const head = [theme.fg('accent', theme.bold('上下文用量'))];
  if (grid.length && width >= gridWidth + 3 + 30) {
    const rows = Math.max(grid.length, side.length);
    for (let i = 0; i < rows; i++) head.push((grid[i] ?? ' '.repeat(gridWidth)) + '   ' + (side[i] ?? ''));
  } else if (grid.length && grid.length + side.length + 5 <= maxRows) head.push(...grid, '', ...side);
  else head.push(...side); // narrow and short: the legend carries the same numbers
  const footer = theme.fg('dim', '按 chars/4 估算，与模型实际分词有出入。' + (note ? ' ' + note + '。' : ''));

  let details: string[];
  let truncated = false;
  if (expanded) details = packColumns(detailBlocks(r, theme, Infinity), width);
  else {
    const room = maxRows - head.length - 4; // blank, details, blank + hint, footer
    let limit = style.detailLimit;
    // detailLimit 0: summary only (grid and legend); details need the expanded view.
    details = limit > 0 ? packColumns(detailBlocks(r, theme, limit), width) : [];
    while (details.length > room && limit > 1) details = packColumns(detailBlocks(r, theme, --limit), width);
    if (details.length > room) details = details.slice(0, Math.max(0, room));
    const all = packColumns(detailBlocks(r, theme, Infinity), width);
    truncated = all.length !== details.length || all.some((l, i) => l !== details[i]);
  }
  const lines = [...head, ''];
  if (details.length) lines.push(...details, '');
  if (truncated && hint) lines.push(theme.fg('dim', `${hint}：${details.length ? '显示全部明细' : '查看按文件、技能、工具和消息的明细'}`));
  lines.push(footer);
  // Last resort for tiny terminals: keep the top, which holds the totals.
  if (lines.length > maxRows) lines.splice(Math.max(1, maxRows - 1), lines.length - Math.max(1, maxRows - 1), footer);
  return lines.map(line => visibleWidth(line) > width ? truncateToWidth(line, width, '…') : line);
}

/** Plain text for non-TUI modes. */
export function renderPlain(r: ContextReport): string {
  const plain: Theme = { fg: (_c, t) => t, bold: t => t };
  return renderReport(r, plain, 100, { cols: 0, rows: 0, used: '■', free: '□', reserve: '▨', detailLimit: Infinity }, true, '').join('\n');
}
