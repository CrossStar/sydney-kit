import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { matchesKey } from '@earendil-works/pi-tui';
import { context as config } from '../../config';
import { analyzeContext, reserveFor, type ContextReport, type ToolDecl } from './analyze';
import { renderPlain, renderReport } from './view';

/** Entries written by earlier versions; still rendered so old sessions display. */
export const ENTRY_TYPE = 'sydney-kit-context';
export const WIDGET_KEY = 'sydney-kit-context';

/** Collect inputs from Pi's public API and build a report. */
export function buildReport(pi: ExtensionAPI, ctx: ExtensionCommandContext): ContextReport {
  const all = pi.getAllTools();
  const builtinToolNames = new Set(all.filter(t => t.sourceInfo?.path?.startsWith('builtin:')).map(t => t.name));
  const active = new Set(pi.getActiveTools());
  const currentTools: ToolDecl[] = all.filter(t => active.has(t.name)).map(t => ({ name: t.name, description: t.description, parameters: t.parameters }));
  const options = ctx.getSystemPromptOptions();
  const usage = ctx.getContextUsage();
  const model = ctx.model;
  return analyzeContext({
    messages: ctx.sessionManager.buildSessionProjection().messages,
    currentPrompt: ctx.getSystemPrompt(),
    currentTools,
    builtinToolNames,
    contextFiles: options.contextFiles,
    skills: options.skills,
    model: model ? `${model.provider}/${model.id}` : undefined,
    contextWindow: usage?.contextWindow ?? model?.contextWindow ?? 0,
    actualTokens: usage?.tokens ?? null,
    reserveTokens: reserveFor(pi.getSettings(), model?.provider, model?.id),
  });
}

export default function contextCommand(pi: ExtensionAPI) {
  let shown: ExtensionContext | undefined;
  let stopListening: (() => void) | undefined;
  let overlayOpen: () => boolean = () => false;
  const close = () => {
    stopListening?.(); stopListening = undefined;
    shown?.ui.setWidget(WIDGET_KEY, undefined); shown = undefined;
  };
  // Esc closes the panel. Terminal input listeners run before the focused component, so the key is consumed only
  // when idle, with no overlay and an empty editor: then it does not also count toward Pi's double-Esc action.
  // Otherwise it passes through, so Esc still interrupts the agent, closes a dialog or dismisses autocomplete.
  const listen = (ctx: ExtensionContext) => {
    if (stopListening || typeof ctx.ui.onTerminalInput !== 'function') return;
    stopListening = ctx.ui.onTerminalInput(data => {
      if (!matchesKey(data, 'escape')) return undefined;
      const consume = (ctx.isIdle?.() ?? true) && !overlayOpen() && !(ctx.ui.getEditorText?.() ?? '');
      close();
      return consume ? { consume: true } : undefined;
    });
  };

  pi.registerEntryRenderer<ContextReport>(ENTRY_TYPE, (entry, options, theme) => {
    const report = entry.data;
    if (!report?.categories) return undefined;
    return { invalidate() {}, render: (width: number) => renderReport(report, theme as any, width, config, options.expanded, options.keyHint('app.tools.expand', '展开')) };
  });

  // A widget above the editor: no scrolling, and not part of the transcript or the model context.
  pi.registerCommand('context', {
    description: '显示上下文占用（Esc 或再次执行关闭；/context all 显示全部明细）',
    getArgumentCompletions: prefix => 'all'.startsWith(prefix) ? [{ value: 'all', label: 'all', description: '显示全部明细' }] : null,
    handler: async (args, ctx) => {
      const all = args.trim() === 'all';
      if (ctx.mode !== 'tui') { ctx.ui.notify(renderPlain(buildReport(pi, ctx)), 'info'); return; }
      if (shown && !all) { close(); return; }
      const report = buildReport(pi, ctx);
      shown = ctx;
      listen(ctx);
      ctx.ui.setWidget(WIDGET_KEY, (tui, theme) => (overlayOpen = () => tui.hasOverlay?.() ?? false, {
        invalidate() {},
        // Leave room for the editor and footer so the whole report stays on screen without scrolling.
        render: (width: number) => renderReport(report, theme as any, width - 2, config, all, '/context all', 'Esc 关闭',
          Math.max(12, (tui.terminal?.rows ?? 40) - config.reservedRows)).map(line => ' ' + line),
      }));
    },
  });
  // Sending a message closes the report; it describes the context before that message.
  pi.on('input', (event) => { if (event.source === 'interactive' && !event.text.trim().startsWith('/context')) close(); });
  pi.on('session_start', () => { stopListening = undefined; shown = undefined; }); // Pi drops widgets and input listeners on reload/switch
}
