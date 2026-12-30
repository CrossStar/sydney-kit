import { projectRoot, hostPath, hostImport } from './helpers/paths.mjs';
import { writeImageFixtures } from './helpers/image-fixtures.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const { createJiti } = await hostImport('pi-coding-agent/dist/core/extensions/jiti-loader.js');
const { StdinBuffer } = await hostImport('pi-tui/dist/stdin-buffer.js');
const jiti = createJiti(import.meta.url, { alias: {
  typebox: hostPath('../typebox/build/index.mjs'),
  '@earendil-works/pi-ai': hostPath('pi-ai/dist/index.js'),
  '@earendil-works/pi-coding-agent': hostPath('pi-coding-agent/dist/index.js'),
  '@earendil-works/pi-tui': hostPath('pi-tui/dist/index.js'),
} });
const { Osc5522Client, choosePaste, parseMeta } = await jiti.import(projectRoot + '/src/clipboard/osc5522.ts');
const paste = await jiti.import(projectRoot + '/src/clipboard/paste-image.ts');
const { pasteImage: config } = await jiti.import(projectRoot + '/config.ts');

const b64 = s => Buffer.from(s).toString('base64');
const ST = '\x1b\\';
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

/**
 * A terminal that speaks OSC 5522. Replies go through pi-tui's real StdinBuffer, split into small reads,
 * so the client sees exactly the sequence boundaries Pi delivers to onTerminalInput listeners.
 */
function fakeTerminal({ clipboard, supported = true, echoId = true, deny = false, chunk = 7, slowMs = 0 }) {
  const out = [];          // what the terminal sent to the app, after StdinBuffer
  const written = [];      // what the app wrote to the terminal
  let client;
  const buffer = new StdinBuffer({ escapeTimeout: 10 });
  buffer.on('data', seq => { const r = client?.handle(seq); if (r?.data !== undefined) out.push(r.data); else if (!r?.consume) out.push(seq); });
  buffer.on('paste', text => out.push(`\x1b[200~${text}\x1b[201~`));
  const send = async text => { for (let i = 0; i < text.length; i += chunk) { buffer.process(text.slice(i, i + chunk)); if (slowMs) await tick(slowMs); } };
  let pastePw;
  const write = data => {
    written.push(data);
    queueMicrotask(async () => {
      if (data === '\x1b[?5522$p') return send(`\x1b[?5522;${supported ? 2 : 0}$y`);
      const m = /^\x1b\]5522;([^;]*);(.*)\x1b\\$/.exec(data);
      if (!m || !supported) return;
      const meta = parseMeta(m[1]), want = Buffer.from(m[2], 'base64').toString().split(/\s+/);
      const idPart = echoId && meta.id ? `:id=${meta.id}` : '';
      if (want[0] === '.') {
        await send(`\x1b]5522;type=read:status=OK${idPart}${ST}`);
        await send(`\x1b]5522;type=read:status=DATA${idPart}:mime=${b64('.')};${b64(Object.keys(clipboard).join(' '))}${ST}`);
        return send(`\x1b]5522;type=read:status=DONE${idPart}${ST}`);
      }
      // deny: the user rejects the terminal's permission prompt; only a valid paste one-time password skips it.
      const authorized = !!pastePw && meta.pw === pastePw && Buffer.from(meta.name ?? '', 'base64').toString() === 'Paste event';
      if (deny && !authorized) return send(`\x1b]5522;type=read:status=EPERM${idPart}${ST}`);
      if (meta.pw === pastePw) pastePw = undefined; // single use
      await send(`\x1b]5522;type=read:status=OK${idPart}${ST}`);
      for (const mime of want) {
        const bytes = clipboard[mime]; if (!bytes) continue;
        for (let i = 0; i < bytes.length; i += 4096) await send(`\x1b]5522;type=read:status=DATA${idPart}:mime=${b64(mime)};${bytes.subarray(i, i + 4096).toString('base64')}${ST}`);
      }
      await send(`\x1b]5522;type=read:status=DONE${idPart}${ST}`);
    });
  };
  return {
    out, written, write, send,
    attach(c) { client = c; },
    /** The user presses the terminal's paste key with mode 5522 on. */
    async userPaste() {
      pastePw = b64('one-time-' + Math.random());
      await send(`\x1b]5522;type=read:status=OK:pw=${pastePw}${ST}`);
      await send(`\x1b]5522;type=read:status=DATA:mime=${b64('.')};${b64(Object.keys(clipboard).join('\n') + '\n')}${ST}`);
      await send(`\x1b]5522;type=read:status=DONE${ST}`);
    },
  };
}

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'osc5522-test-'));
config.directory = path.join(temp, 'clipboard');
try {
  await writeImageFixtures(temp);
  const png = await fs.readFile(path.join(temp, 'large.png'));
  assert.ok(png.length > 4096 * 2, 'fixture spans several 4096-byte chunks');

  // ---- choosing what to read from a paste listing ----
  assert.deepEqual(choosePaste(['image/png', 'text/plain']), { kind: 'text', mime: 'text/plain' });
  assert.deepEqual(choosePaste(['TARGETS', 'image/jpeg', 'image/png']), { kind: 'image', mime: 'image/png' });
  assert.deepEqual(choosePaste(['text/uri-list']), { kind: 'text', mime: 'text/uri-list' });
  assert.equal(choosePaste(['application/x-foo']), undefined);

  // ---- detection and direct reads (Alt+V path) ----
  for (const echoId of [true, false]) {
    const t = fakeTerminal({ clipboard: { 'text/plain': Buffer.from('hi'), 'image/png': png }, echoId });
    const client = new Osc5522Client({ write: t.write, maxBytes: 50 << 20, timeoutMs: 2000 }); t.attach(client);
    assert.equal(await client.query(500), true);
    const image = await client.readImage();
    assert.equal(image.mime, 'image/png');
    assert.ok(image.bytes.equals(png), `bytes intact across chunked, split reads (echoId=${echoId})`);
    assert.deepEqual(t.out, [], 'protocol traffic never reaches the editor');
    const read = t.written.find(w => w.includes('pw='));
    assert.match(read, /type=read:id=pi\d+:pw=[^:;]+:name=[^:;]+;/);
  }
  {
    const t = fakeTerminal({ clipboard: { 'text/plain': Buffer.from('only text') } });
    const client = new Osc5522Client({ write: t.write, maxBytes: 50 << 20, timeoutMs: 2000 }); t.attach(client);
    await client.query(500);
    assert.equal(await client.readImage(), undefined, 'no image type: nothing read, no permission prompt');
    assert.equal(t.written.filter(w => w.includes('pw=')).length, 0);
  }
  {
    const t = fakeTerminal({ clipboard: { 'image/png': png }, deny: true });
    const client = new Osc5522Client({ write: t.write, maxBytes: 50 << 20, timeoutMs: 2000 }); t.attach(client);
    await client.query(500);
    await assert.rejects(client.readImage(), /EPERM/);
  }
  {
    const t = fakeTerminal({ clipboard: { 'image/png': png } });
    const client = new Osc5522Client({ write: t.write, maxBytes: 1000, timeoutMs: 2000 }); t.attach(client);
    await client.query(500);
    await assert.rejects(client.readImage(), /EFBIG/, 'size limit enforced while streaming');
  }
  {
    const t = fakeTerminal({ clipboard: {}, supported: false });
    const client = new Osc5522Client({ write: t.write, maxBytes: 1, timeoutMs: 100 }); t.attach(client);
    assert.equal(await client.query(500), false);
    // Unsupported: Alt+] and other input pass through untouched.
    await t.send('\x1b]x');
    await tick(80);
    assert.ok(t.out.join('').includes('x'));
  }
  {
    // No DECRPM at all (most terminals ignore the query): times out as unsupported.
    const client = new Osc5522Client({ write() {}, maxBytes: 1, timeoutMs: 100 });
    assert.equal(await client.query(50), false);
  }
  {
    // pi-tui flushes a slowly arriving OSC after 50 ms as ESC ] plus single characters; the client must reassemble it.
    const t = fakeTerminal({ clipboard: { 'image/png': png.subarray(0, 300) }, chunk: 3, slowMs: 60 });
    const client = new Osc5522Client({ write: t.write, maxBytes: 50 << 20, timeoutMs: 20000 }); t.attach(client);
    assert.equal(await client.query(2000), true);
    const image = await client.readImage();
    assert.ok(image.bytes.equals(png.subarray(0, 300)), 'reassembled after StdinBuffer timeout flushes');
    assert.deepEqual(t.out, []);
  }

  // ---- paste events (terminal paste key with mode 5522) ----
  {
    const images = [], errors = [];
    const t = fakeTerminal({ clipboard: { 'text/plain;charset=utf-8': Buffer.from('多行\n文本'), 'image/png': png } });
    const client = new Osc5522Client({ write: t.write, maxBytes: 50 << 20, timeoutMs: 2000, onImage: i => images.push(i), onError: e => errors.push(e) }); t.attach(client);
    await client.query(500);
    await t.userPaste(); await tick(30);
    assert.deepEqual(t.out, ['\x1b[200~多行\n文本\x1b[201~'], 'text paste becomes a normal bracketed paste');
    assert.match(t.written.at(-1), /pw=[^:]+:name=UGFzdGUgZXZlbnQ=;/, 'uses the paste one-time password with name "Paste event"');
    assert.equal(images.length, 0);
  }
  {
    const images = [];
    const t = fakeTerminal({ clipboard: { 'image/png': png }, deny: true });
    const client = new Osc5522Client({ write: t.write, maxBytes: 50 << 20, timeoutMs: 2000, onImage: i => images.push(i) }); t.attach(client);
    await client.query(500);
    await t.userPaste(); await tick(30);
    assert.equal(images.length, 1, 'paste password authorizes the read even where plain reads are denied');
    assert.ok(images[0].bytes.equals(png));
    assert.deepEqual(t.out, []);
  }

  // ---- extension wiring: Alt+V reads through the terminal; paste key inserts an attachment ----
  {
    const t = fakeTerminal({ clipboard: { 'image/png': png } });
    const events = {}, shortcuts = [], notices = [];
    let editor = '', listener;
    const ctx = { mode: 'tui', model: { input: ['text', 'image'] }, ui: {
      notify: n => notices.push(n), getEditorText: () => editor, setEditorText: x => editor = x, pasteToEditor: x => editor += x,
      onTerminalInput: f => { listener = f; t.attach({ handle: f }); return () => { listener = undefined; }; } } };
    let platformReads = 0;
    const api = paste.default({ on: (n, f) => events[n] = f, registerShortcut: (k, o) => shortcuts.push(o) },
      { read: async () => { platformReads++; return []; }, prepare: paste.prepareImage, cleanup: async () => {}, write: t.write });
    events.session_start({}, ctx);
    await tick(50);
    assert.equal(api.terminalClipboard, true);
    assert.ok(t.written.includes('\x1b[?5522h'), 'paste-event mode enabled after detection');
    await shortcuts[0].handler(ctx);
    assert.equal(platformReads, 0, 'Alt+V used the terminal, not the platform reader');
    assert.match(editor, /\[图片 1\]/);
    await t.userPaste();
    for (let i = 0; i < 100 && !/\[图片 2\]/.test(editor); i++) await tick(20);
    assert.match(editor, /\[图片 2\]/, `terminal paste key attached the image; notices=${JSON.stringify(notices)}`);
    const sent = await events.input({ text: editor, source: 'interactive' }, ctx);
    assert.equal(sent.images.length, 2);
    assert.match(sent.text, /\[图片 1 · 2000×500\]/);
    // Model without image input: paste event is not read at all.
    ctx.model.input = ['text']; const before = t.written.length;
    await t.userPaste(); await tick(30);
    assert.equal(t.written.slice(before).filter(w => w.includes('pw=')).length, 0);
    assert.ok(notices.includes('当前模型不支持图片输入'));
    events.session_shutdown();
    assert.equal(t.written.at(-1), '\x1b[?5522l', 'mode turned off on shutdown');
    assert.equal(listener, undefined);
  }
  {
    // Terminal without OSC 5522: Alt+V falls back to the platform reader and the mode is never enabled.
    const t = fakeTerminal({ clipboard: {}, supported: false });
    const events = {}, shortcuts = [];
    const ctx = { mode: 'tui', model: { input: ['image'] }, ui: { notify() {}, getEditorText: () => '', pasteToEditor() {}, onTerminalInput: f => { t.attach({ handle: f }); return () => {}; } } };
    let platformReads = 0;
    paste.default({ on: (n, f) => events[n] = f, registerShortcut: (k, o) => shortcuts.push(o) },
      { read: async () => { platformReads++; return []; }, prepare: paste.prepareImage, cleanup: async () => {}, write: t.write });
    events.session_start({}, ctx); await tick(50);
    await shortcuts[0].handler(ctx);
    assert.equal(platformReads, 1);
    // Over SSH, an unavailable bridge says why the terminal path was skipped.
    const notices = []; ctx.ui.notify = n => notices.push(n);
    const { ClipboardUnavailable } = await jiti.import(projectRoot + '/src/clipboard/clipboard-reader.ts');
    // SSH_TTY without ports cannot be checked against the TCP table, so it counts as a live SSH session.
    const sshKeys = ['SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY'], saved = Object.fromEntries(sshKeys.map(k => [k, process.env[k]]));
    delete process.env.SSH_CONNECTION; delete process.env.SSH_CLIENT; process.env.SSH_TTY = '/dev/pts/9';
    try {
      const failing = {}; const keys = [];
      paste.default({ on: (n, f) => failing[n] = f, registerShortcut: (k, o) => keys.push(o) },
        { read: async () => { throw new ClipboardUnavailable('未找到剪贴板桥接'); }, prepare: paste.prepareImage, cleanup: async () => {}, write: t.write });
      failing.session_start({}, ctx); await tick(50);
      await keys[0].handler(ctx);
      assert.match(notices.at(-1), /未响应 OSC 5522.*未找到剪贴板桥接/);
      failing.session_shutdown();
    } finally { for (const k of sshKeys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
    assert.ok(!t.written.includes('\x1b[?5522h'));
    events.session_shutdown();
  }
  {
    // Without injected services the real stdout is used: mode 5522 must follow pi-tui's bracketed-paste
    // on/off writes (Ctrl+Z, external editor, exit) so a shell or editor in between never receives listings.
    const seen = [], real = process.stdout.write.bind(process.stdout);
    process.stdout.write = c => { seen.push(c); return true; };
    try {
      const events = {}; let handler;
      const ctx = { mode: 'tui', model: { input: ['image'] }, ui: { notify() {}, getEditorText: () => '', pasteToEditor() {}, onTerminalInput: f => { handler = f; return () => {}; } } };
      paste.default({ on: (n, f) => events[n] = f, registerShortcut() {} });
      process.stdout.write('\x1b[?2004l'); assert.equal(seen.at(-1), '\x1b[?2004l', 'untouched before detection');
      events.session_start({}, ctx);
      assert.equal(seen.at(-1), '\x1b[?5522$p');
      handler('\x1b[?5522;2$y'); await tick(10);
      assert.equal(seen.at(-1), '\x1b[?5522h');
      seen.length = 0;
      process.stdout.write('\x1b[?2004l'); process.stdout.write('\x1b[?2004h'); process.stdout.write('plain');
      assert.deepEqual(seen, ['\x1b[?5522l\x1b[?2004l', '\x1b[?2004h\x1b[?5522h', 'plain']);
      events.session_shutdown(); seen.length = 0; process.stdout.write('\x1b[?2004l');
      assert.deepEqual(seen, ['\x1b[?2004l'], 'no longer follows after shutdown');
    } finally { process.stdout.write = real; }
  }
  console.log('PASS OSC 5522: detection, chunked/split/slow replies via real StdinBuffer, id echo optional, EPERM/EFBIG/timeout, paste events (text and image, one-time password), Alt+V terminal-first with platform fallback, mode on/off incl. suspend/editor/exit');
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
process.exit(0);
