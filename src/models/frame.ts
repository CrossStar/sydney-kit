import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';

export type Theme = { fg(color: string, text: string): string; bold(text: string): string };
export type Level = 'info' | 'success' | 'warning' | 'error';
export type Status = { text: string; level: Level } | undefined;

/** Rows outside the body: top, title, summary, rule, rule, status, hints, bottom. */
export const chromeRows = 8;

export function dialogHeight(rows = process.stdout.rows ?? 30): number {
  return Math.max(16, Math.min(34, Math.floor(rows * 0.78)));
}

export const overlayOptions = { width: '78%', minWidth: 64, maxHeight: '78%', anchor: 'top-center', margin: { top: 1, left: 2, right: 2 } } as const;

export function fit(text: string, width: number): string {
  const t = visibleWidth(text) > width ? truncateToWidth(text, width, '…') : text;
  return t + ' '.repeat(Math.max(0, width - visibleWidth(t)));
}

/** Two columns: left text padded, right text flush right; left is truncated first. */
export function spread(left: string, right: string, width: number): string {
  const r = visibleWidth(right);
  if (r + 2 >= width) return fit(left, width);
  return fit(left, width - r - 1) + ' ' + right;
}

const levelColor: Record<Level, string> = { info: 'dim', success: 'success', warning: 'warning', error: 'error' };

/** btw-style framed window. Body is padded or clipped to exactly `height` rows. */
export function frame(theme: Theme, width: number, parts: { title: string; summary?: string; body: string[]; height: number; status?: Status; hints: string }): string[] {
  const inner = Math.max(20, width - 2);
  const b = (s: string) => theme.fg('border', s);
  const line = (s: string) => b('│') + fit(s, inner) + b('│');
  const rule = b('├' + '─'.repeat(inner) + '┤');
  const body = parts.body.slice(0, parts.height);
  while (body.length < parts.height) body.push('');
  const status = parts.status ? theme.fg(levelColor[parts.status.level], parts.status.text.replace(/\s*\n\s*/g, ' · ')) : '';
  return [
    b('┌' + '─'.repeat(inner) + '┐'),
    line(' ' + theme.fg('accent', theme.bold(parts.title))),
    line(' ' + theme.fg('dim', parts.summary ?? '')),
    rule,
    ...body.map(s => line(' ' + s)),
    rule,
    line(' ' + status),
    line(' ' + theme.fg('dim', parts.hints)),
    b('└' + '─'.repeat(inner) + '┘'),
  ].map(s => visibleWidth(s) > width ? truncateToWidth(s, width, '') : s);
}
