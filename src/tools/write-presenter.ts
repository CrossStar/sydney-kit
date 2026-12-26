import { getLanguageFromPath, highlightCode } from '@earendil-works/pi-coding-agent';
import { visibleWidth } from '@earendil-works/pi-tui';
import { relative, isAbsolute } from 'node:path';
import { compact as cfg } from '../../config';
import { headerLine, lineWriter } from './layout';
import { clean, lineCount } from './utils';

/**
 * Write-specific presentation. A diff appears only when the tool returns the host's
 * `details.patch` convention (Pi's built-in write does not); otherwise the content is previewed.
 */
export function renderWrite(theme: any, width: number, args: any, result: any, ctx: any, output: string, rich: any): string[] {
  const failed = !!(ctx.isError || result?.isError);
  const pending = !result || ctx.isPartial;
  const patch = result?.details?.patch;
  const unchanged = patch === '';
  const content = typeof args.content === 'string' ? args.content : '';
  const count = content ? lineCount(content) : 0;
  let stat = pending ? (ctx.executionStarted ? 'writing' : ctx.argsComplete ? 'queued' : `drafting · ${count} lines`) : failed ? (/EACCES|permission denied/i.test(output) ? 'permission denied' : 'failed') : unchanged ? 'unchanged' : rich ? `updated · +${rich.added} −${rich.removed}` : content ? `written · ${count} lines` : 'written · empty';
  if (!pending && !unchanged && (content || output || rich)) stat += ctx.expanded ? ' ▾' : ' ▸';
  const path = String(args.path ?? '');
  const description = clean(ctx.cwd && isAbsolute(path) ? relative(ctx.cwd, path) || path : path);
  const status = { stat, failed, running: pending, cancelled: false, mutation: !unchanged };
  const narrow = width < visibleWidth(description) + visibleWidth(stat) + 16;
  const displayPath = narrow && description.includes('/') ? '…/' + description.split('/').pop() : description;
  const lines = [headerLine(theme, width, 'write', displayPath, { ...status, stat: narrow ? '' : stat })];
  const add = lineWriter(lines, theme, width);
  if (narrow) add(stat, 'dim');
  if (!pending && !failed && !content) return lines;
  if (ctx.expanded) {
    add(path, 'dim', true);
    if (cfg.showExpandedArgs) {
      const { content: _content, ...other } = args;
      add(JSON.stringify({ ...other, contentPreview: 'See bounded content preview below' }, null, 2), 'dim', true);
    }
  }
  if (failed) { for (const line of output.split('\n').slice(0, ctx.expanded ? 200 : cfg.errorLines)) add(line, 'error'); return lines; }
  if (unchanged && !pending) return lines;
  if (!pending && rich) { for (const line of rich.lines) add(line, undefined, false, true); return lines; }
  if (pending) add(ctx.executionStarted ? 'Writing file' : ctx.argsComplete ? 'Waiting to execute' : 'Not written yet', 'dim');
  const all = content.split('\n');
  if (content.endsWith('\n')) all.pop();
  const limit = Math.max(1, ctx.expanded && !pending ? 200 : cfg.editPreviewLines);
  const start = pending ? Math.max(0, all.length - limit) : 0;
  const preview = all.slice(start, start + limit).map(line => clean(line).slice(0, 4000));
  const highlighted = highlightCode(preview.join('\n'), getLanguageFromPath(path));
  for (let i = 0; i < highlighted.length; i++) if (preview.length) add(`${start + i + 1}  ${highlighted[i]}`, undefined, false, true);
  if (all.length > limit) add(`… ${all.length - limit} ${pending ? 'earlier' : 'more'} lines`, 'dim');
  return lines;
}
