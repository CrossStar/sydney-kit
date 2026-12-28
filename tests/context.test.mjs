import { projectRoot, hostPath, hostImport } from './helpers/paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'context-test-'));
process.env.PI_CODING_AGENT_DIR = temp;
const { createJiti } = await hostImport('pi-coding-agent/dist/core/extensions/jiti-loader.js');
const jiti = createJiti(import.meta.url, { alias: {
  '@earendil-works/pi-coding-agent': hostPath('pi-coding-agent/dist/index.js'),
  '@earendil-works/pi-tui': hostPath('pi-tui/dist/index.js'),
} });
const host = await hostImport('pi-coding-agent/dist/index.js');
const { SessionManager, initTheme, estimateTokens } = host;
const { buildSystemPromptSections } = await hostImport('pi-coding-agent/dist/core/system-prompt.js');
initTheme('dark');
const { theme } = await hostImport('pi-coding-agent/dist/modes/interactive/theme/theme.js');
const { visibleWidth } = await hostImport('pi-tui/dist/index.js');
const A = await jiti.import(projectRoot + '/src/context/analyze.ts');
const V = await jiti.import(projectRoot + '/src/context/view.ts');
const { default: register, ENTRY_TYPE, WIDGET_KEY } = await jiti.import(projectRoot + '/src/context/index.ts');
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '').replace(/\x1b\][^\x07]*\x07/g, '');

try {
  // ---- a real system prompt built by Pi ----
  const tool = (name, description) => ({ name, description, parameters: { type: 'object', properties: { x: { type: 'string' } } } });
  const contextFiles = [{ path: '/p/AGENTS.md', content: 'rule '.repeat(400) }];
  const skills = [{ name: 'demo', description: 'd'.repeat(200), filePath: '/s/demo/SKILL.md', baseDir: '/s/demo', disableModelInvocation: false }];
  const sections = buildSystemPromptSections({ cwd: '/p', selectedTools: ['read', 'ext_tool'], toolSnippets: { read: 'Read', ext_tool: 'Ext' }, contextFiles, skills });
  const tools = [tool('read', 'Read files'), tool('ext_tool', 'x'.repeat(800))];
  const messages = [
    { role: 'system', content: '', sections, toolsAdded: tools, timestamp: 1 },
    { role: 'user', content: 'u'.repeat(400), timestamp: 2 },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 't'.repeat(80) }, { type: 'text', text: 'a'.repeat(40) }, { type: 'toolCall', id: '1', name: 'read', arguments: { path: '/f' } }], stopReason: 'toolUse', usage: {}, timestamp: 3 },
    { role: 'toolResult', toolCallId: '1', toolName: 'read', content: [{ type: 'text', text: 'r'.repeat(2000) }], isError: false, timestamp: 4 },
    // A later patch: drops docs, removes ext_tool.
    { role: 'system', content: '', sections: { docs: null }, toolsRemoved: [{ name: 'ext_tool' }], timestamp: 5 },
    { role: 'bashExecution', command: 'ls', output: 'x', excludeFromContext: true, timestamp: 6 },
  ];
  const input = { messages, builtinToolNames: new Set(['read']), contextFiles, skills, model: 'p/m', contextWindow: 200000, actualTokens: 5000, reserveTokens: 16384 };
  const r = A.analyzeContext(input);
  assert.equal(r.source, 'transcript');
  assert.ok(!r.details.systemSections.some(s => s.label === 'docs'), 'null section removed');
  assert.ok(!r.details.systemSections.some(s => s.label === 'project_context' || s.label === 'skills'), 'files and skills are their own categories');
  assert.deepEqual(r.details.extensionTools, [], 'removed tool gone');
  assert.deepEqual(r.details.builtinTools.map(t => t.label), ['read']);
  assert.equal(r.categories.contextFiles, A.tokensOf(sections.project_context.length));
  assert.equal(r.categories.skills, A.tokensOf(sections.skills.length));
  assert.ok(r.categories.contextFiles > A.tokensOf(contextFiles[0].content.length), 'section total includes wrapper');
  assert.equal(r.details.messages.thinking, 20);
  assert.equal(r.details.messages.toolResults, 500);
  assert.equal(r.details.messages.other, 0, '!! output excluded');
  assert.deepEqual(r.details.toolResultsByTool, [{ label: 'read', tokens: 500 }]);
  // Conversation total agrees with Pi's own per-message estimate.
  const piMessages = messages.filter(m => m.role !== 'system').reduce((n, m) => n + estimateTokens(m), 0);
  const ours = r.categories.messages;
  assert.ok(Math.abs(ours - piMessages) <= 3, `messages ${ours} vs Pi ${piMessages}`);

  // ---- before the first request: split Pi's current prompt ----
  const prompt = Object.entries(sections).map(([, v]) => v).join('\n\n');
  const fresh = A.analyzeContext({ ...input, messages: [], currentPrompt: prompt, currentTools: tools, actualTokens: null });
  assert.equal(fresh.source, 'current');
  assert.equal(fresh.categories.contextFiles, r.categories.contextFiles);
  assert.ok(fresh.details.systemSections.some(s => s.label === 'preamble'));
  assert.ok(fresh.details.systemSections.some(s => s.label === 'docs'));
  assert.deepEqual(fresh.details.extensionTools.map(t => t.label), ['ext_tool']);

  // ---- reserve resolution ----
  assert.equal(A.reserveFor({}, 'p', 'm'), 16384);
  assert.equal(A.reserveFor({ compaction: { reserveTokens: 1000, modelOverrides: { 'p/m': { reserveTokens: 7 } } } }, 'p', 'm'), 7);
  assert.equal(A.reserveFor({ compaction: { enabled: false } }, 'p', 'm'), 0);

  // ---- cell allocation ----
  for (const [segs, cells] of [[[1, 0, 50, 49], 100], [[1, 1, 1, 197], 10], [[0, 0, 0], 5], [[3, 3, 3], 200]]) {
    const out = A.allocateCells(segs, segs.reduce((a, b) => a + b, 0), cells);
    const total = segs.reduce((a, b) => a + b, 0);
    if (total) assert.equal(out.reduce((a, b) => a + b, 0), cells, `${segs} fills ${cells}`);
    segs.forEach((s, i) => { if (s > 0) assert.ok(out[i] >= 1, 'non-empty visible'); if (!s) assert.equal(out[i], 0); });
  }

  // ---- rendering ----
  const style = { cols: 20, rows: 10, used: '■', free: '□', reserve: '▨', detailLimit: 1 };
  for (const width of [120, 60, 30]) {
    const lines = V.renderReport(r, theme, width, style, false, 'ctrl+o 展开');
    assert.ok(lines.every(l => visibleWidth(l) <= width), `fits ${width}`);
  }
  const wide = V.renderReport(r, theme, 120, style, false, 'ctrl+o 展开').map(strip);
  assert.equal(wide.filter(l => l.startsWith('■') || l.startsWith('□')).length, 10, 'grid beside legend');
  assert.ok(wide.some(l => l.includes('5k / 200k tokens（2.5%）')));
  assert.ok(wide.some(l => l.includes('压缩预留：16k')));
  assert.ok(wide.some(l => l.includes('另外')), 'collapsed view truncates lists');
  const full = V.renderReport(r, theme, 120, style, true, '/context all').map(strip);
  assert.ok(!full.some(l => l.includes('另外') || l.includes('/context all')), 'expanded: no truncation, no hint');
  // Details pack into side-by-side columns when wide, one column when narrow.
  const blocks = [['A', ' a1'], ['B', ' b1', ' b2'], ['C', ' c1']];
  const packed = V.packColumns(blocks, 100, 10, 20);
  assert.equal(packed.length, 3, 'three columns, height of the tallest block');
  assert.ok(packed[0].startsWith('A') && packed[0].includes('B') && packed[0].includes('C'));
  assert.equal(V.packColumns(blocks, 15, 10, 20).length, 3 + 1 + 2 + 1 + 2, 'single column with blank separators');
  assert.ok(V.packColumns(blocks, 100, 10, 20).every(l => visibleWidth(l) <= 100));
  // Height cap: shrink per-category lists to fit the terminal; never exceed maxRows.
  const big = A.analyzeContext({ ...input, messages: [messages[0], ...Array.from({ length: 30 }, (_, i) => ({ role: 'toolResult', toolName: 'tool' + i, content: 'x'.repeat(100 + i) }))] });
  for (const maxRows of [40, 26, 20]) for (const width of [60, 100, 160]) {
    const lines = V.renderReport(big, theme, width, { ...style, detailLimit: 5 }, false, '/context all', 'note', maxRows);
    assert.ok(lines.length <= maxRows, `rows ${lines.length} <= ${maxRows} at width ${width}`);
    assert.ok(lines.map(strip).some(l => l.includes('/context all')), 'hint when truncated');
    assert.ok(lines.every(l => visibleWidth(l) <= width));
  }
  const summary = V.renderReport(r, theme, 120, { ...style, detailLimit: 0 }, false, '/context all', '', 200).map(strip);
  assert.ok(!summary.some(l => l.includes('└')) && summary.some(l => l.includes('/context all：查看')), 'detailLimit 0: no details');
  const roomy = V.renderReport(r, theme, 160, { ...style, detailLimit: 99 }, false, '/context all', '', 200).map(strip);
  assert.ok(!roomy.some(l => l.includes('/context all')), 'no hint when nothing is hidden');
  assert.equal(V.formatTokens(999), '999'); assert.equal(V.formatTokens(1500), '1.5k'); assert.equal(V.formatTokens(16384), '16k'); assert.equal(V.formatTokens(1_000_000), '1M');
  assert.ok(V.renderPlain({ ...r, contextWindow: 0, actualTokens: null }).includes('约'));
  // Categories get distinct colors in every built-in theme, also distinct from free/reserve cells.
  for (const name of ['dark', 'light']) {
    initTheme(name);
    const { theme: t } = await hostImport('pi-coding-agent/dist/modes/interactive/theme/theme.js');
    const p = V.palette(t);
    const ansi = [...Object.values(p), 'dim', 'warning'].map(c => t.getFgAnsi(c));
    assert.equal(new Set(ansi).size, ansi.length, `${name}: distinct colors ${JSON.stringify(p)}`);
  }
  initTheme('dark');

  // ---- command wiring with a real SessionManager ----
  const sm = SessionManager.inMemory('/p');
  for (const m of messages.slice(0, 4)) sm.appendMessage(m);
  const registered = {};
  const handlers = {};
  const pi = {
    on: (name, f) => handlers[name] = f,
    registerEntryRenderer: (type, f) => registered.renderer = [type, f],
    registerCommand: (name, c) => registered.command = [name, c],
    getAllTools: () => [{ ...tools[0], sourceInfo: { path: 'builtin:read' } }, { ...tools[1], sourceInfo: { path: '/ext/index.ts' } }],
    getActiveTools: () => ['read', 'ext_tool'],
    getSettings: () => ({}),
    appendEntry: (type, data) => sm.appendCustomEntry(type, data),
  };
  register(pi);
  assert.equal(registered.command[0], 'context');
  assert.equal(registered.renderer[0], ENTRY_TYPE);
  const ctx = {
    mode: 'tui', sessionManager: sm, model: { provider: 'p', id: 'm', contextWindow: 200000 },
    getSystemPromptOptions: () => ({ contextFiles, skills }), getSystemPrompt: () => prompt,
    getContextUsage: () => ({ tokens: 4321, contextWindow: 200000, percent: 2 }), ui: { notify() { throw Error('tui uses entry'); } },
  };
  let widget, widgetKey;
  let inputHandlers = [];
  const ui = { notify() { throw Error('tui uses a widget'); }, setWidget: (key, content) => { widgetKey = key; widget = content; },
    onTerminalInput: h => { inputHandlers.push(h); return () => { inputHandlers = inputHandlers.filter(x => x !== h); }; } };
  const press = data => inputHandlers.map(h => h(data)).find(Boolean);
  let overlay = false;
  const tui = { terminal: { rows: 30 }, hasOverlay: () => overlay };
  await registered.command[1].handler('', { ...ctx, ui });
  assert.equal(widgetKey, WIDGET_KEY);
  assert.equal(typeof widget, 'function', 'component factory: not limited to 10 lines like string arrays');
  assert.equal(sm.getEntries().filter(e => e.type === 'custom').length, 0, 'nothing written to the session');
  let lines = widget(tui, theme).render(120).map(strip);
  assert.ok(lines.length > 10 && lines.length <= 30 - 8, `fits terminal: ${lines.length}`);
  assert.ok(lines.some(l => l.includes('4.3k / 200k')), 'uses Pi usage');
  assert.ok(!lines.some(l => l.includes('ext_tool') || l.includes('系统提示词分段')), 'default config: summary only');
  assert.ok(lines.some(l => l.includes('扩展工具：')), 'legend still lists categories');
  assert.ok(lines.some(l => l.includes('/context all：查看')), 'hint to details');
  assert.ok(lines.every(l => visibleWidth(l) <= 120));
  // Running /context again closes it; /context all replaces it with the full view.
  await registered.command[1].handler('', { ...ctx, ui });
  assert.equal(widget, undefined, 'toggle closes');
  await registered.command[1].handler('all', { ...ctx, ui });
  const allLines = widget(tui, theme).render(120).map(strip);
  assert.ok(allLines.every(l => !l.includes('/context all')));
  assert.ok(allLines.some(l => l.includes('ext_tool')), '/context all lists details');
  await registered.command[1].handler('all', { ...ctx, ui });
  assert.equal(typeof widget, 'function', '/context all keeps it open');
  // Sending a message closes it.
  handlers.input({ source: 'interactive', text: 'hello' });
  assert.equal(widget, undefined, 'closed on input');
  assert.equal(inputHandlers.length, 0, 'key listener removed with the panel');
  // Esc closes it: consumed while idle, passed through while the agent runs (Esc still interrupts).
  let idle = true;
  const escCtx = { ...ctx, ui, isIdle: () => idle };
  await registered.command[1].handler('', escCtx);
  assert.equal(inputHandlers.length, 1);
  assert.equal(press('a'), undefined, 'other keys pass through');
  assert.equal(typeof widget, 'function');
  assert.deepEqual(press('\x1b'), { consume: true });
  assert.equal(widget, undefined, 'Esc closes');
  assert.equal(inputHandlers.length, 0);
  await registered.command[1].handler('all', escCtx);
  await registered.command[1].handler('all', escCtx);
  assert.equal(inputHandlers.length, 1, 'one listener even when reopened');
  idle = false;
  assert.equal(press('\x1b'), undefined, 'busy: Esc not consumed');
  assert.equal(widget, undefined);
  idle = true; overlay = true;
  await registered.command[1].handler('', escCtx);
  widget(tui, theme);
  assert.equal(press('\x1b'), undefined, 'overlay open: Esc reaches the dialog');
  assert.equal(widget, undefined);
  overlay = false;
  await registered.command[1].handler('', { ...escCtx, ui: { ...ui, getEditorText: () => '/mo' } });
  assert.equal(press('\x1b'), undefined, 'editor has text (autocomplete may be open): Esc passes through');
  assert.equal(widget, undefined);
  assert.deepEqual(registered.command[1].getArgumentCompletions('a').map(i => i.value), ['all']);
  // Entries written by the previous version still render.
  const old = { type: 'custom', customType: ENTRY_TYPE, data: JSON.parse(JSON.stringify(A.analyzeContext(input))) };
  const comp = registered.renderer[1](old, { expanded: false, keyHint: (_k, d) => `ctrl+o ${d}`, keyText: () => 'ctrl+o' }, theme);
  assert.ok(comp.render(100).map(strip).some(l => l.includes('上下文用量')));
  let notified;
  await registered.command[1].handler('', { ...ctx, mode: 'print', ui: { notify: t => notified = t } });
  assert.ok(notified.includes('消息'));
  console.log('PASS context: replay, categories, estimate parity, allocation, columns, height cap, widget toggle, Esc');
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
