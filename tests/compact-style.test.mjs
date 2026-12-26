import { projectRoot, hostPath, hostImport } from './helpers/paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-style-'));
process.env.PI_CODING_AGENT_DIR = temp;
const { createJiti } = await hostImport('pi-coding-agent/dist/core/extensions/jiti-loader.js');
const jiti = createJiti(import.meta.url, { alias: {
  '@earendil-works/pi-coding-agent': hostPath('pi-coding-agent/dist/index.js'),
  '@earendil-works/pi-tui': hostPath('pi-tui/dist/index.js'),
} });
const { initTheme } = await hostImport('pi-coding-agent/dist/index.js');
initTheme('dark');
const { theme, getMarkdownTheme } = await hostImport('pi-coding-agent/dist/modes/interactive/theme/theme.js');
const { AssistantMessageComponent } = await hostImport('pi-coding-agent/dist/modes/interactive/components/assistant-message.js');
const { visibleWidth } = await hostImport('pi-tui/dist/index.js');
const { default: registerStyle, computeGroups, CompactStyle } = await jiti.import(projectRoot + '/src/tools/compact-style.ts');
const { default: registerCompact } = await jiti.import(projectRoot + '/src/tools/compact.ts');
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '').replace(/\x1b\][^\x07]*\x07/g, '');

try {
  // ---- grouping ----
  const call = (id, name = 'bash', args = { command: 'x' }) => ({ type: 'toolCall', id, name, arguments: args });
  const a = (...content) => ({ type: 'assistant', message: { role: 'assistant', content, stopReason: 'toolUse' } });
  const groups = computeGroups([
    a(call('1'), call('2')), a({ type: 'thinking', thinking: '  ' }, call('3')),             // empty thinking does not split
    a({ type: 'text', text: 'note' }, call('4')),                                            // text splits
    a(call('5'), call('r', 'foreign_tool'), call('6')),                      // foreign renderer splits
    { type: 'break' }, a(call('7')),
  ], (name) => name !== 'foreign_tool');
  assert.deepEqual(groups.get('1'), ['1', '2', '3']);
  assert.equal(groups.get('3'), groups.get('1'), 'members share one array');
  assert.deepEqual(groups.get('4'), ['4', '5']);
  assert.deepEqual(groups.get('6'), ['6']);
  assert.deepEqual(groups.get('7'), ['7']);
  assert.equal(groups.get('r'), undefined);

  // ---- persistence ----
  const file = path.join(temp, 'p', 'style.json');
  const s1 = new CompactStyle(file, false); s1.set(true);
  assert.equal(new CompactStyle(file, false).enabled, true, 'choice survives restart');
  assert.equal(new CompactStyle(path.join(temp, 'missing.json'), true).enabled, true, 'config default when unset');

  // ---- end-to-end with the real compact renderer ----
  const hooks = {}; let resolver, command, transform;
  const pi = { on: (n, f) => { const prev = hooks[n]; hooks[n] = prev ? (...a) => { prev(...a); return f(...a); } : f; }, registerToolRenderer: f => resolver = f, registerCommand: (n, o) => command = o, registerMarkdownTransformer: (f, o) => transform = { f, o } };
  const style = registerStyle(pi); registerCompact(pi, style);
  assert.deepEqual([...transform.o.messageTypes], ['assistant-thinking']);
  const calls = [['bash', { command: 'Get-ChildItem -Force' }, true], ['edit', { path: '/w/a.toml' }], ['read', { path: '/w/a.toml' }], ['edit', { path: '/w/a.toml' }],
    ['bash', { command: 'node -v' }], ['bash', { command: 'starship prompt' }], ['edit', { path: '/w/b.toml' }], ['bash', { command: 'starship prompt --path D:/x' }]];
  const message = { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'thinking', thinking: 'Initial **assumption** about `prompt` formatting\n\nwas incomplete; see [docs](http://x) $x$.' }, ...calls.map((c, i) => call('t' + i, c[0], c[1]))] };
  hooks.message_start({ message: { role: 'user', content: 'go' } });
  hooks.message_start({ message: { ...message, content: message.content.slice(0, 3) } });
  const contexts = [];
  const make = i => {
    const [name, args, failed] = calls[i];
    const ctx = { state: {}, toolCallId: 't' + i, cwd: '/w', expanded: false, isPartial: false, isError: !!failed };
    contexts.push(ctx);
    const r = resolver(name, () => undefined);
    const component = r.renderCall(args, theme, ctx);
    r.renderResult({ content: [{ type: 'text', text: failed ? 'not found\nsecond' : 'ok' }], details: failed ? { exitCode: 1 } : {} }, { expanded: false, isPartial: false }, theme, ctx);
    return component;
  };
  const comps = [make(0), make(1)];
  const heights = w => comps.map(c => c.render(w).length);
  // Off by default: every tool draws itself.
  assert.ok(heights(90).every(h => h > 0));
  await command.handler('on', { ui: { notify() {}, setHiddenThinkingLabel() {} } });
  assert.deepEqual(heights(90), [0, 3], 'streaming: newest existing member draws the group');
  hooks.message_update({ message });
  for (let i = 2; i < calls.length; i++) comps.push(make(i));
  hooks.message_end({ message });
  assert.deepEqual(heights(90), [0, 0, 0, 0, 0, 0, 0, 6]);
  const text = comps[7].render(90).map(strip);
  assert.match(text[0], /^✗ Get-ChildItem/); assert.match(text[1], /not found|second/);
  assert.match(text[2], /^✎ edit\s+a\.toml/);
  assert.equal(text[3], '… 另有 4 个操作（1 次读取、1 次编辑、2 条命令）…');
  assert.match(text[4], /^✎ edit\s+b\.toml/); assert.match(text[5], /starship\s+prompt --path/);
  for (const w of [1, 20, 50, 90]) assert.ok(comps[7].render(w).every(l => visibleWidth(l) <= w), `width ${w}`);
  // Ctrl+O shows the normal per-tool view.
  for (const c of contexts) c.state.context.expanded = true; // renderResult snapshots the context
  assert.ok(heights(90).every(h => h > 0));
  for (const c of contexts) c.state.context.expanded = false;
  // A new user turn starts a new group; restored sessions group the same way.
  hooks.message_start({ message: { role: 'user', content: 'next' } });
  assert.deepEqual(heights(90), [0, 0, 0, 0, 0, 0, 0, 6]);
  hooks.session_start({}, { sessionManager: { buildContextEntries: () => [
    { type: 'message', message: { role: 'user', content: 'go' } },
    { type: 'message', message: { ...message, content: message.content.slice(0, 5) } },
    { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'text', text: 'checking' }, ...message.content.slice(5)] } },
  ] } });
  assert.deepEqual(heights(90), [0, 0, 0, 5, 0, 0, 0, 4], 'visible text splits groups after restore (4 tools + 1 error line, then 4 tools)');
  await command.handler('off', { ui: { notify() {}, setHiddenThinkingLabel() {} } });
  assert.ok(heights(90).every(h => h > 0));
  await command.handler('', { ui: { notify() {}, setHiddenThinkingLabel() {} } });
  assert.equal(style.enabled, true, 'no argument toggles');

  // ---- thinking line through the real assistant component ----
  const transformer = (m, c) => transform.o.messageTypes.includes(c.messageType) ? transform.f(m, c) : m;
  const assistant = new AssistantMessageComponent({ ...message, content: [message.content[0], { type: 'text', text: '已完成三项修改' }] }, false, getMarkdownTheme(), 'Thinking...', 1, [transformer]);
  const rendered = assistant.render(70).map(strip).filter(l => l.trim());
  assert.equal(rendered.length, 2, JSON.stringify(rendered));
  assert.match(rendered[0], /^ ○ Thought \(Initial assumption about prompt formatting was incompl…\)/, 'markup removed, truncated to one line');
  const wide = transform.f(message.content[0].thinking, { messageType: 'assistant-thinking', availableWidth: 200 });
  assert.equal(wide, '○ Thought (Initial assumption about prompt formatting was incomplete; see docs x.)');
  assert.ok(rendered[0].trimEnd().endsWith(')'));
  assert.ok(assistant.render(70).every(l => visibleWidth(l) <= 70));
  style.set(false);
  assistant.setHiddenThinkingLabel('Thinking...');
  assert.ok(assistant.render(70).map(strip).filter(l => l.trim()).length > 2, 'off restores full thinking');
  // A tool from another extension that ships its own renderer keeps it and splits groups.
  {
    const s2 = new CompactStyle(undefined, true);
    let resolver2; registerCompact({ on() {}, registerToolRenderer: f => resolver2 = f }, s2);
    s2.rebuild([{ type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [call('a1'), call('f1', 'foreign_tool', {}), call('a2')] } }]);
    assert.deepEqual(s2.groupOf('a1'), ['a1', 'f1', 'a2'], 'before the renderer is known');
    const own = { renderCall: () => 'own' };
    assert.equal(resolver2('foreign_tool', () => own), own);
    assert.deepEqual(s2.groupOf('a1'), ['a1']); assert.deepEqual(s2.groupOf('a2'), ['a2']); assert.equal(s2.groupOf('f1'), undefined);
  }
  console.log('PASS compact style: grouping, persistence, streaming owner, folding, failures, expand, restore, toggle, thinking line, foreign renderers split groups');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
