import type { ExtensionAPI, ToolRenderContext } from '@earendil-works/pi-coding-agent';
import { visibleWidth } from '@earendil-works/pi-tui';
import { compact as cfg, features } from '../../config';
import { enhancedDiff } from '../rendering/diff/index';
import { collapsedBody, expandedBody } from './body';
import { headerLine, lineWriter } from './layout';
import { present } from './presenters';
import { ToolRenderCache } from './render-cache';
import { BUILTIN_TOOLS } from './catalog';
import { toolStatus } from './status';
import { renderShellCommand } from './shell-command';
import { renderWrite } from './write-presenter';
import { summary, textOutput } from './utils';
import type { CompactStyle } from './compact-style';

export default function registerCompact(pi: ExtensionAPI, style?: CompactStyle) {
  // Tools of other extensions that ship their own renderer keep it: sydney-kit only fills in where none exists.
  const foreign = new Set<string>();
  style?.setOwnership((name, args) => !foreign.has(name) && !(name === 'remote' && args?.action !== 'exec'));
  pi.registerToolRenderer((name, next) => {
    // next() is the tool's own definition (or a later resolver's). Pi built-ins are restyled on purpose.
    const downstream = BUILTIN_TOOLS.has(name) ? undefined : next();
    if (downstream?.renderCall && name !== 'remote') { if (!foreign.has(name)) { foreign.add(name); style?.regroup(); } return downstream; }
    if (foreign.delete(name)) style?.regroup();
    return ({
    renderShell: 'self',
    renderCall(args, theme, context) {
      const state = context.state;
      state.shellSelected = name === 'bash' || name === 'powershell' || (name === 'remote' && args.action === 'exec');
      if (name === 'remote' && !state.shellSelected) return downstream!.renderCall!(args, theme, context);
      state.args = args;
      state.argsSignature = JSON.stringify(args);
      const cache: ToolRenderCache = state.renderCache ??= new ToolRenderCache();
      state.context = context;
      state.diffReady ??= () => { state.diffRevision = (state.diffRevision ?? 0) + 1; cache.clearLayout(); state.context?.invalidate?.(); };
      const failed = () => {
        const c = state.context, r = state.result, code = r?.details?.exitCode;
        return !!(c?.isError || r?.isError || state.presentationError || (typeof code === 'number' && code !== 0));
      };
      const own = (width: number): string[] => {
          if (width <= 0) return [];
          const ctx: ToolRenderContext = state.context;
          if (state.shellSelected) {
            // Args/results are snapshotted by the update callbacks, never by scrolling.
            // Retained execution metadata can outlive a partial result that supplied it.
            const m = state.result?.details?.sydneyShell ?? state.shellMetadata;
            const shellKey = [width, theme.colors ?? theme, process.env.NO_COLOR,
              cfg.nameWidth, cfg.indent, cfg.ellipsis, cfg.errorLines, cfg.showExpandedArgs,
              state.argsSignature, state.resultSignature, m?.command, m?.cwd, m?.host, m?.exitCode,
              ctx.expanded, ctx.executionStarted, ctx.isPartial, ctx.isError, ctx.durationMs, ctx.cwd];
            return cache.get('layout', shellKey, () =>
              renderShellCommand(theme, width, state.args, state.result, ctx, state.shellMetadata)).slice();
          }
          // Theme is a live proxy in Pi; its resolved colors identify the actual palette.
          const palette = theme.colors ?? theme;
          const layoutKey = [width, palette, cfg.showExpandedArgs, state.diffRevision, state.argsSignature, state.resultSignature, ctx.expanded, ctx.executionStarted, ctx.argsComplete, ctx.isPartial, ctx.isError, ctx.durationMs, ctx.cwd];
          return cache.get('layout', layoutKey, () => {
            const { args, result } = state;
            const output: string = cache.get('text', [state.resultSignature], () => textOutput(result));
            const presentation = cache.get('presentation', [state.argsSignature, state.resultSignature, ctx.cwd], () => present(name, args, result, output, ctx.cwd));
            const [short, defaultDescription] = presentation ? [presentation.short, presentation.description] : summary(name, args, ctx.cwd);
            const details = result?.details;
            state.presentationError = !!presentation?.error;
            const failed = !!(ctx.isError || presentation?.error || (typeof details?.exitCode === 'number' && details.exitCode !== 0));

            const hostDiff: string = typeof details?.diff === 'string' ? details.diff : typeof details?.patch === 'string' ? details.patch : '';
            const hostChanges = hostDiff.split('\n').filter(l => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l));
            const patch = details?.sydneyDiffPatch ?? details?.patch;
            const rich = features.diff && (name === 'edit' || name === 'write') && typeof patch === 'string'
              ? enhancedDiff(patch, String(args.path ?? ''), theme, {
                expanded: ctx.expanded, previewLines: cfg.editPreviewLines, onReady: state.diffReady,
                width: Math.max(0, width - visibleWidth(cfg.indent)),
                highlightCache: state.diffHighlights ??= new Map(), modelCache: state.diffModelCache ??= {},
              })
              : undefined;
            const changes = rich ?? (name === 'edit' && hostDiff
              ? { added: hostChanges.filter(l => l[0] === '+').length, removed: hostChanges.filter(l => l[0] === '-').length }
              : undefined);

            if (name === 'write' && (!result || typeof args.content === 'string')) return renderWrite(theme, width, args, result, ctx, output, rich);
            const status = toolStatus({ name, args, result, output, presentation, changes, failed, expanded: ctx.expanded, isPartial: ctx.isPartial, durationMs: ctx.durationMs });
            const lines = [headerLine(theme, width, short, defaultDescription, status)];
            const body = { name, args, argsSignature: state.argsSignature, result, output, failed, presentation, rich, hostDiff, hostChanges, cache, palette };
            (ctx.expanded ? expandedBody : collapsedBody)(lineWriter(lines, theme, width), body);
            return lines;
          }).slice(); // Host containers may modify their returned array; protect the cache.
      };
      style?.register(context.toolCallId, { render: own, failed, name, get args() { return state.args; } });
      return {
        invalidate() { cache.clearLayout(); },
        render(width: number) {
          if (!style) return own(width);
          return style.compose(context.toolCallId, width, !!state.context?.expanded, theme, () => own(width));
        },
      };
    },
    renderResult(result, options, _theme, context) {
      if (name === 'remote' && !context.state.shellSelected) return downstream!.renderResult!(result, options, _theme, context);
      if (result.details?.sydneyShell) context.state.shellMetadata = result.details.sydneyShell;
      context.state.result = result;
      // Snapshot at update time, not on scroll. Also catches in-place streaming mutations.
      context.state.resultSignature = JSON.stringify(result);
      context.state.context = { ...context, expanded: options.expanded, isPartial: options.isPartial };
      return { render: () => [], invalidate() {} };
    },
    });
  });
}
