import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { context as config } from '../../config';
import { analyzeContext, reserveFor, type ContextReport, type ToolDecl } from './analyze';
import { renderPlain, renderReport } from './view';

export const ENTRY_TYPE = 'sydney-kit-context';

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
  // The report is a TUI-only transcript entry: kept in the session file, never sent to the model.
  pi.registerEntryRenderer<ContextReport>(ENTRY_TYPE, (entry, options, theme) => {
    const report = entry.data;
    if (!report?.categories) return undefined;
    return {
      invalidate() {},
      render: (width: number) => renderReport(report, theme as any, width, config, options.expanded, options.keyHint('app.tools.expand', '展开')),
    };
  });
  pi.registerCommand('context', {
    description: '显示当前上下文的占用情况（系统提示词、工具、上下文文件、技能、消息）',
    handler: async (_args, ctx) => {
      const report = buildReport(pi, ctx);
      if (ctx.mode === 'tui') pi.appendEntry<ContextReport>(ENTRY_TYPE, report);
      else ctx.ui.notify(renderPlain(report), 'info');
    },
  });
}
