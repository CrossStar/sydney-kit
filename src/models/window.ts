import { Input, Key, matchesKey, visibleWidth } from '@earendil-works/pi-tui';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { protocols, trimBaseUrl } from './discovery';
import { chromeRows, dialogHeight, fit, frame, spread, type Status, type Theme } from './frame';
import { Picker, printable, type Keybindings, type PickerItem } from './picker';
import type { Conn, Probe, ProviderRow, Service } from './service';
import { validProviderName } from './store';

export type Action = 'add' | 'sync' | 'test' | 'edit' | 'remove';
type Field = { id: string; label: string; input?: Input; placeholder?: string; options?: { value: string; label: string }[]; choice?: number; secret?: boolean; readonly?: string; hint?: string };
type Form = { kind: 'form'; title: string; fields: Field[]; focus: number; error?: string; submit: (values: Record<string, string>) => void | Promise<void> };
type Screen =
  | { kind: 'list' }
  | Form
  | { kind: 'pick'; title: string; picker: Picker; hint: string }
  | { kind: 'confirm'; title: string; message: string; yes: () => void | Promise<void>; no: () => void | Promise<void> }
  | { kind: 'busy'; message: string };

const spinner = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const apiShort: Record<string, string> = { 'anthropic-messages': 'anthropic', 'openai-completions': 'openai-chat', 'openai-responses': 'openai-resp', 'google-generative-ai': 'google' };
const host = (url?: string) => { try { return new URL(url ?? '').host; } catch { return url ?? '内置地址'; } };
const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - visibleWidth(s)));
export const probeKey = (provider: string, id: string) => `${provider}/${id}`;

export type WindowDeps = {
  ctx: ExtensionContext;
  service: Service;
  theme: Theme;
  keys: Keybindings;
  probes: Map<string, Probe>;
  requestRender: () => void;
  close: (notice?: { text: string; level: 'info' | 'warning' | 'error' }) => void;
  height?: () => number;
};

/** btw-style provider manager: one framed window, every step happens inside it. */
export class ProviderWindow {
  rows: ProviderRow[] = [];
  index = 0;
  screen: Screen = { kind: 'list' };
  status: Status;
  private tick = 0;
  private timer?: ReturnType<typeof setInterval>;
  private closed = false;
  private testing = false;
  private _focused = false;
  constructor(private d: WindowDeps) {}

  get focused() { return this._focused; }
  set focused(v: boolean) { this._focused = v; this.syncFocus(); }
  private syncFocus() {
    const s = this.screen;
    if (s.kind === 'form') s.fields.forEach((f, i) => { if (f.input) f.input.focused = this._focused && i === s.focus; });
  }
  private get selected(): ProviderRow | undefined { return this.rows[this.index]; }
  private render_() { if (!this.closed) this.d.requestRender(); }
  private say(text: string, level: NonNullable<Status>['level'] = 'info') { this.status = { text, level }; this.render_(); }
  private go(screen: Screen) {
    this.screen = screen;
    if (screen.kind === 'busy') { this.timer ??= setInterval(() => { this.tick++; this.render_(); }, 90); }
    else if (this.timer) { clearInterval(this.timer); this.timer = undefined; }
    this.syncFocus();
    this.render_();
  }
  invalidate() {}
  dispose() { this.closed = true; if (this.timer) clearInterval(this.timer); }
  private close(notice?: Parameters<WindowDeps['close']>[0]) { this.dispose(); this.d.close(notice); }

  /** Runs an async step; failures land in the status line and return to the list. */
  private async run(step: () => Promise<void>) {
    try { await step(); }
    catch (error: any) { if (!this.closed) { this.say(String(error?.message ?? error).split('\n')[0], 'error'); this.go({ kind: 'list' }); } }
  }

  async reload(select?: string) {
    this.rows = await this.d.service.list(this.d.ctx);
    const at = select ? this.rows.findIndex(r => r.name === select) : -1;
    this.index = at >= 0 ? at : Math.min(this.index, this.rows.length);
    this.render_();
  }

  async start(action?: Action, name?: string) {
    await this.run(async () => {
      await this.reload(name);
      if (action === 'add') return this.add();
      if (!action) return;
      const target = name ? this.rows.find(r => r.name === name) : this.selected;
      if (!target) { if (name) this.say(`${name} 不在 models.json 中`, 'warning'); return; }
      this.index = this.rows.indexOf(target);
      return this.act(action);
    });
  }

  private act(action: Action) {
    const row = this.selected;
    if (action === 'add') return this.add();
    if (!row) return this.add();
    if (action === 'sync') return this.run(() => this.sync(row));
    if (action === 'test') return this.run(() => this.test(row));
    if (action === 'edit') return this.edit(row);
    if (action === 'remove') return this.remove(row);
  }

  // ---------- add ----------
  private add() {
    const f = (id: string, label: string, placeholder: string, extra: Partial<Field> = {}): Field =>
      ({ id, label, placeholder, input: new Input({ placeholder, placeholderStyle: s => this.d.theme.fg('dim', s) }), ...extra });
    this.go({
      kind: 'form', title: '添加中转', focus: 0,
      fields: [
        f('name', '名称', 'shuaiapi', { hint: '字母、数字、. _ -，作为 provider id' }),
        { id: 'api', label: '协议', options: protocols.map(p => ({ value: p.api, label: p.label })), choice: 0, hint: '←→ 切换；Claude 系中转一般用 Anthropic，GPT 系用 Responses' },
        f('baseUrl', 'Base URL', 'https://api.example.com', { hint: '带不带 /v1 都可以，会自动尝试' }),
        f('apiKey', 'API Key', 'sk-…', { secret: true, hint: '保存在 auth.json（与 /login 相同，权限 600）' }),
      ],
      submit: v => this.submitAdd(v),
    });
  }

  private async submitAdd(v: Record<string, string>) {
    const s = this.screen as Form;
    const fail = (error: string, focus: number) => { s.error = error; s.focus = focus; this.syncFocus(); this.render_(); };
    const name = v.name.trim(), baseUrl = trimBaseUrl(v.baseUrl), apiKey = v.apiKey.trim();
    if (!validProviderName(name)) return fail('名称只能包含字母、数字、. _ -（最长 64）', 0);
    if (await this.d.service.exists(name)) return fail(`${name} 已存在，可在列表里按 e 编辑或 s 同步`, 0);
    if (!/^https?:\/\/\S+$/.test(baseUrl)) return fail('Base URL 需以 http:// 或 https:// 开头', 2);
    if (!apiKey) return fail('请填写 API Key', 3);
    const conn: Conn = { api: v.api, baseUrl, apiKey };
    const proceed = () => this.run(() => this.fetchForAdd(name, conn));
    if (this.d.service.isBuiltin(this.d.ctx, name))
      return this.go({ kind: 'confirm', title: `${name} 是已有的 provider`, message: '写入同名配置会覆盖它的地址和模型列表。', yes: proceed, no: () => this.go(s) });
    return proceed();
  }

  private async fetchForAdd(name: string, conn: Conn) {
    this.go({ kind: 'busy', message: `正在从 ${host(conn.baseUrl)} 拉取模型列表…` });
    let ids: string[];
    try { ids = await this.d.service.fetch(conn); }
    catch (error: any) {
      const reason = String(error?.message ?? error).split('\n').pop() ?? '';
      const input = new Input({ placeholder: 'claude-opus-4-5, gpt-5', placeholderStyle: s => this.d.theme.fg('dim', s) });
      this.say('拉取模型列表失败，可以手动填写模型 id', 'warning');
      return this.go({
        kind: 'form', title: `添加 ${name} · 手动填写模型`, focus: 0, error: reason,
        fields: [{ id: 'ids', label: '模型 id', input, hint: '空格或逗号分隔；Esc 返回列表' }],
        submit: v => {
          const list = v.ids.split(/[\s,，]+/).filter(Boolean);
          if (!list.length) { (this.screen as Form).error = '至少填写一个模型 id'; return this.render_(); }
          return this.run(() => this.finishAdd(name, conn, list));
        },
      });
    }
    this.chooseModels(`添加 ${name} · 选择模型`, name, conn.api, ids, [], picked => this.run(() => this.finishAdd(name, conn, picked)));
  }

  private chooseModels(title: string, provider: string, api: string, fresh: string[], configured: string[], done: (ids: string[]) => void) {
    const have = new Set(configured), remote = new Set(fresh);
    const describe = (id: string) => this.d.service.describe(this.d.ctx, id, api, provider);
    const items: PickerItem[] = [
      ...fresh.filter(id => have.has(id)).map(id => ({ key: id, label: id, detail: describe(id), section: '已配置', checked: true })),
      ...fresh.filter(id => !have.has(id)).map(id => ({ key: id, label: id, detail: describe(id), section: configured.length ? '新增' : '可用模型', checked: fresh.length <= 3 })),
      ...configured.filter(id => !remote.has(id)).map(id => ({ key: id, label: id, detail: '远端列表里没有', section: '远端已无', checked: true })),
    ];
    const picker = new Picker({
      items, multi: true,
      onSubmit: r => { if (!r.keys.length && !configured.length) return this.say('至少勾选一个模型', 'warning'); done(r.keys); },
      onCancel: () => { this.go({ kind: 'list' }); },
      onChange: () => this.render_(),
    }, this.d.keys);
    this.go({ kind: 'pick', title, picker, hint: '输入筛选 · 空格勾选 · Ctrl+A 全选/全不选 · Enter 确认 · Esc 返回' });
  }

  private async finishAdd(name: string, conn: Conn, ids: string[]) {
    this.go({ kind: 'busy', message: `写入 ${name} 并测试 ${ids[0]}…` });
    const loadError = await this.d.service.create(this.d.ctx, name, conn, ids);
    if (loadError) this.say(`models.json 加载报错：${loadError}`, 'warning');
    const probe = await this.d.service.probe(this.d.ctx, name, ids[0]);
    this.d.probes.set(probeKey(name, ids[0]), probe);
    const keep = async () => {
      const added = await this.d.service.enable(this.d.ctx, ids.map(id => probeKey(name, id))).catch(() => 0);
      await this.reload(name);
      this.say(`已添加 ${name}（${ids.length} 个模型）` + (probe.ok ? ` · ${ids[0]} ${probe.ms}ms` : '') + (added ? ` · 已加入 Ctrl+P 循环` : ''), probe.ok ? 'success' : 'warning');
      this.chooseSwitch(name, ids, '切换到新模型？');
    };
    if (probe.ok) return keep();
    this.go({
      kind: 'confirm', title: '连通测试失败', message: `${ids[0]}：${probe.error}\n仍然保留 ${name}？`,
      yes: () => this.run(keep),
      no: () => this.run(async () => { await this.d.service.remove(this.d.ctx, name); await this.reload(); this.say(`已撤销 ${name}`); this.go({ kind: 'list' }); }),
    });
  }

  /** Single-select over a provider's models; Enter switches and closes the window. */
  private chooseSwitch(name: string, ids: string[], title = `切换到 ${name} 的模型`) {
    const items = ids.map(id => ({ key: id, label: id, detail: this.probeText(this.d.probes.get(probeKey(name, id))) }));
    const picker = new Picker({
      items,
      onSubmit: r => this.run(async () => {
        const error = await this.d.service.switchTo(this.d.ctx, name, r.key);
        if (error) return this.say(error, 'error');
        this.close({ text: `已切换到 ${name}/${r.key}`, level: 'info' });
      }),
      onCancel: () => this.go({ kind: 'list' }),
      onChange: () => this.render_(),
    }, this.d.keys);
    this.go({ kind: 'pick', title, picker, hint: '输入筛选 · Enter 切换并关闭 · Esc 返回列表' });
  }

  // ---------- sync / test / edit / remove ----------
  private async sync(row: ProviderRow) {
    this.go({ kind: 'busy', message: `正在从 ${host(row.baseUrl)} 拉取模型列表…` });
    const conn = await this.d.service.connection(this.d.ctx, row.name);
    const fresh = await this.d.service.fetch(conn);
    this.chooseModels(`同步 ${row.name} · 勾选要保留的模型`, row.name, conn.api, fresh, row.models, ids => this.run(async () => {
      this.go({ kind: 'busy', message: `写入 ${row.name}…` });
      const diff = await this.d.service.setModels(this.d.ctx, row.name, ids);
      const added = diff.added.length ? await this.d.service.enable(this.d.ctx, diff.added.map(id => probeKey(row.name, id))).catch(() => 0) : 0;
      await this.reload(row.name);
      this.say(!diff.added.length && !diff.removed.length ? `${row.name} 没有变化`
        : `${row.name}：+${diff.added.length} −${diff.removed.length}` + (added ? ' · 新模型已加入 Ctrl+P 循环' : ''), 'success');
      this.go({ kind: 'list' });
    }));
  }

  private async test(row: ProviderRow) {
    if (this.testing) return this.say('正在测试，请稍候', 'warning');
    if (!row.models.length) return this.say(`${row.name} 没有模型`, 'warning');
    this.testing = true;
    let done = 0, ok = 0;
    for (const id of row.models) this.d.probes.delete(probeKey(row.name, id));
    this.say(`测试 ${row.name}：0/${row.models.length}`);
    try {
      await Promise.all(row.models.map(async id => {
        const p = await this.d.service.probe(this.d.ctx, row.name, id);
        this.d.probes.set(probeKey(row.name, id), p);
        done++; if (p.ok) ok++;
        this.say(`测试 ${row.name}：${done}/${row.models.length}`);
      }));
      this.say(`${row.name}：${ok}/${row.models.length} 可用`, ok === row.models.length ? 'success' : ok ? 'warning' : 'error');
    } finally { this.testing = false; }
  }

  private edit(row: ProviderRow) {
    const theme = this.d.theme;
    const baseUrl = new Input({ placeholder: row.baseUrl ?? '', placeholderStyle: s => theme.fg('dim', s) });
    if (row.baseUrl) baseUrl.setValue(row.baseUrl);
    const choice = Math.max(0, protocols.findIndex(p => p.api === row.api));
    this.go({
      kind: 'form', title: `编辑 ${row.name}`, focus: 0,
      fields: [
        { id: 'api', label: '协议', options: protocols.map(p => ({ value: p.api, label: p.label })), choice, hint: '←→ 切换' },
        { id: 'baseUrl', label: 'Base URL', input: baseUrl },
        { id: 'apiKey', label: 'API Key', placeholder: `留空不修改（当前在 ${row.keySource}）`, input: new Input({ placeholder: `留空不修改（当前在 ${row.keySource}）`, placeholderStyle: s => theme.fg('dim', s) }), secret: true, hint: '新 key 写入 auth.json（与 /login 相同），并移除 models.json 里的 apiKey' },
      ],
      submit: v => this.run(async () => {
        const patch: Record<string, string> = {};
        if (v.api !== row.api) patch.api = v.api;
        const url = trimBaseUrl(v.baseUrl);
        if (url && url !== row.baseUrl) {
          if (!/^https?:\/\/\S+$/.test(url)) { const s = this.screen as Form; s.error = 'Base URL 需以 http:// 或 https:// 开头'; s.focus = 1; this.syncFocus(); return this.render_(); }
          patch.baseUrl = url;
        }
        const key = v.apiKey?.trim();
        if (!Object.keys(patch).length && !key) { this.say('没有修改'); return this.go({ kind: 'list' }); }
        this.go({ kind: 'busy', message: `保存 ${row.name}…` });
        if (Object.keys(patch).length) await this.d.service.patch(this.d.ctx, row.name, patch);
        if (key) await this.d.service.setKey(this.d.ctx, row.name, key);
        const changed = [...Object.keys(patch), ...(key ? ['apiKey'] : [])];
        for (const id of row.models) this.d.probes.delete(probeKey(row.name, id));
        await this.reload(row.name);
        this.say(`已更新 ${row.name}：${changed.join('、')} · 按 t 测试`, 'success');
        this.go({ kind: 'list' });
      }),
    });
  }

  private remove(row: ProviderRow) {
    const inUse = this.d.ctx.model?.provider === row.name ? '\n当前会话正在使用它，删除后请切换模型。' : '';
    this.go({
      kind: 'confirm', title: `删除 ${row.name}？`,
      message: `从 models.json 移除，并删除 auth.json 中它的 API Key、清理 enabledModels 条目（均自动备份到 sydney-kit/backups）。${inUse}`,
      yes: () => this.run(async () => {
        await this.d.service.remove(this.d.ctx, row.name);
        for (const id of row.models) this.d.probes.delete(probeKey(row.name, id));
        await this.reload();
        this.say(`已删除 ${row.name}`, 'success');
        this.go({ kind: 'list' });
      }),
      no: () => this.go({ kind: 'list' }),
    });
  }

  // ---------- input ----------
  handleInput(data: string): void {
    const s = this.screen, k = this.d.keys;
    if (s.kind === 'busy') { if (matchesKey(data, Key.ctrl('c'))) this.close(); return; }
    if (s.kind === 'pick') return s.picker.handleInput(data);
    if (s.kind === 'confirm') {
      const ch = printable(data)?.toLowerCase();
      if (k.matches(data, 'tui.select.confirm') || ch === 'y') void s.yes();
      else if (k.matches(data, 'tui.select.cancel') || ch === 'n') void s.no();
      return;
    }
    if (s.kind === 'form') return this.formInput(s, data);
    // list
    const n = this.rows.length + 1; // + add row
    if (k.matches(data, 'tui.select.cancel')) return this.close();
    if (k.matches(data, 'tui.select.up')) { this.index = (this.index - 1 + n) % n; return this.render_(); }
    if (k.matches(data, 'tui.select.down')) { this.index = (this.index + 1) % n; return this.render_(); }
    if (k.matches(data, 'tui.select.confirm')) {
      const row = this.selected;
      if (!row) return this.add();
      if (!row.models.length) return this.say(`${row.name} 没有模型，按 s 同步`, 'warning');
      return this.chooseSwitch(row.name, row.models);
    }
    const map: Record<string, Action> = { a: 'add', s: 'sync', t: 'test', e: 'edit', d: 'remove' };
    const action = map[printable(data)?.toLowerCase() ?? ''];
    if (action) void this.act(action);
  }

  private formInput(s: Form, data: string) {
    const k = this.d.keys, field = s.fields[s.focus];
    const move = (delta: number) => { s.focus = (s.focus + delta + s.fields.length) % s.fields.length; this.syncFocus(); this.render_(); };
    if (k.matches(data, 'tui.select.cancel') && !matchesKey(data, Key.ctrl('c'))) { this.status = undefined; return this.go({ kind: 'list' }); }
    if (matchesKey(data, Key.ctrl('c'))) return this.close();
    if (matchesKey(data, Key.tab) || k.matches(data, 'tui.select.down')) return move(1);
    if (matchesKey(data, Key.shift('tab')) || k.matches(data, 'tui.select.up')) return move(-1);
    if (k.matches(data, 'tui.select.confirm')) {
      if (s.focus < s.fields.length - 1) return move(1);
      s.error = undefined;
      const values = Object.fromEntries(s.fields.map(f => [f.id, f.options ? f.options[f.choice ?? 0].value : f.input?.getValue() ?? '']));
      void Promise.resolve(s.submit(values)).catch(error => this.say(String(error?.message ?? error), 'error'));
      return;
    }
    if (field.options) {
      const d = matchesKey(data, Key.left) ? -1 : matchesKey(data, Key.right) || matchesKey(data, Key.space) ? 1 : 0;
      if (d) { field.choice = ((field.choice ?? 0) + d + field.options.length) % field.options.length; this.render_(); }
      return;
    }
    if (field.input) { field.input.handleInput(data); s.error = undefined; this.render_(); }
  }

  // ---------- render ----------
  private probeText(p?: Probe) {
    const t = this.d.theme;
    return !p ? '' : p.ok ? t.fg('success', `✓ ${p.ms}ms`) : t.fg('error', `✗ ${p.error ?? ''}`);
  }

  render(width: number): string[] {
    const t = this.d.theme, s = this.screen;
    const height = Math.max(6, (this.d.height?.() ?? dialogHeight()) - chromeRows);
    const inner = Math.max(18, width - 4);
    const current = this.d.ctx.model ? `当前模型 ${this.d.ctx.model.provider}/${this.d.ctx.model.id}` : '';
    const hug = (body: string[]) => { while (body.length && !body[body.length - 1]) body.pop(); return Math.min(height, Math.max(10, body.length + 1)); };
    if (s.kind === 'list') {
      const body = this.listBody(inner, height);
      return frame(t, width, { title: '中转管理', summary: [`models.json · ${this.rows.length} 个中转`, current].filter(Boolean).join(' · '), body, height: hug(body), status: this.status, hints: '↑↓ 选择 · Enter 切换模型 · a 添加 · s 同步 · t 测试 · e 编辑 · d 删除 · Esc 关闭' });
    }
    if (s.kind === 'pick') return frame(t, width, { title: s.title, summary: current, body: s.picker.render(t, inner, height), height, status: this.status, hints: s.hint });
    if (s.kind === 'busy') {
      const body = ['', '', '', '   ' + t.fg('accent', spinner[this.tick % spinner.length]) + ' ' + s.message];
      return frame(t, width, { title: '中转管理', summary: current, body, height: hug(body), status: this.status, hints: 'Ctrl+C 关闭窗口（后台操作会继续）' });
    }
    if (s.kind === 'confirm') {
      const body = ['', ' ' + t.fg('warning', t.bold(s.title)), '', ...s.message.split('\n').map(l => ' ' + l)];
      return frame(t, width, { title: '中转管理', summary: current, body, height: hug(body), status: this.status, hints: 'Enter / y 确认 · n / Esc 取消' });
    }
    const body = this.formBody(s, inner);
    return frame(t, width, { title: s.title, summary: 'Tab / ↑↓ 切换字段 · Enter 下一项，最后一项提交', body, height: hug(body), status: this.status, hints: 'Enter 下一项 / 提交 · ←→ 切换协议 · Esc 返回列表' });
  }

  private listBody(width: number, height: number): string[] {
    const t = this.d.theme;
    const nameW = Math.min(18, Math.max(6, ...this.rows.map(r => visibleWidth(r.name))) + 2);
    const listRows = Math.max(3, Math.min(this.rows.length + 1, Math.floor(height * 0.45)));
    const items = [...this.rows.map(r => {
      const probes = r.models.map(id => this.d.probes.get(probeKey(r.name, id))).filter(Boolean) as Probe[];
      const health = !probes.length ? '' : probes.every(p => p.ok) ? t.fg('success', '●') : probes.some(p => p.ok) ? t.fg('warning', '●') : t.fg('error', '●');
      const isCurrent = this.d.ctx.model?.provider === r.name;
      const left = pad(r.name, nameW) + pad(apiShort[r.api] ?? r.api, 13) + `${r.models.length} 个模型` + (isCurrent ? t.fg('accent', '  · 使用中') : '');
      return { left, right: [host(r.baseUrl), health].filter(Boolean).join(' ') };
    }), { left: t.fg('accent', '+ 添加中转'), right: '' }];
    const start = Math.max(0, Math.min(this.index - listRows + 1, items.length - listRows));
    const out = items.slice(start, start + listRows).map((it, i) => {
      const sel = start + i === this.index;
      return (sel ? t.fg('accent', '› ') : '  ') + spread(sel ? t.bold(it.left) : it.left, t.fg('dim', it.right), width - 2);
    });
    out.push('', t.fg('dim', '─'.repeat(Math.max(4, width))));
    const row = this.selected;
    if (!row) {
      out.push(t.fg('dim', '新增一个 OpenAI / Anthropic / Google 兼容的中转：填写地址和 key，'), t.fg('dim', '自动拉取模型列表，勾选后写入 models.json 并测试连通。'));
      return out;
    }
    const label = (k: string) => t.fg('dim', pad(k, 10));
    out.push(label('地址') + (row.baseUrl ?? '内置地址'), label('协议') + row.api, label('Key') + row.keySource);
    const rest = height - out.length - 1;
    out.push(label('模型') + `${row.models.length} 个` + t.fg('dim', '（Enter 选择并切换 · t 测试全部）'));
    const shown = row.models.slice(0, Math.max(0, rest - (row.models.length > rest ? 1 : 0)));
    for (const id of shown) out.push('  ' + spread(id, this.probeText(this.d.probes.get(probeKey(row.name, id))), width - 2));
    if (shown.length < row.models.length) out.push(t.fg('dim', `  … 还有 ${row.models.length - shown.length} 个`));
    return out;
  }

  private formBody(s: Form, width: number): string[] {
    const t = this.d.theme, labelW = 12, valueW = Math.max(8, width - labelW - 2);
    const out = [''];
    s.fields.forEach((f, i) => {
      const focus = i === s.focus;
      const label = (focus ? t.fg('accent', '› ') : '  ') + pad(focus ? t.fg('accent', f.label) : f.label, labelW);
      let value: string;
      if (f.readonly) value = t.fg('dim', f.readonly);
      else if (f.options) {
        const o = f.options[f.choice ?? 0].label;
        value = focus ? t.fg('accent', '‹ ') + o + t.fg('accent', ' ›') : o;
      } else if (focus) value = f.input!.render(valueW)[0];
      else {
        const v = f.input!.getValue();
        value = !v ? t.fg('dim', f.placeholder ?? '—') : f.secret ? '•'.repeat(Math.min(v.length, 24)) + t.fg('dim', ` (${v.length})`) : v;
      }
      out.push(label + fit(value, valueW), '');
    });
    const field = s.fields[s.focus];
    if (field?.hint) out.push(t.fg('dim', '  ' + field.hint));
    if (s.error) out.push(...s.error.split('\n').slice(0, 3).map(e => t.fg('error', '  ' + e)));
    return out;
  }
}

/** Alt+M quick switcher in the same window style. */
export class QuickWindow {
  constructor(private picker: Picker, private theme: Theme, private subtitle: string, private height?: () => number) {}
  handleInput(data: string) { this.picker.handleInput(data); }
  invalidate() {}
  render(width: number): string[] {
    const height = Math.max(6, (this.height?.() ?? dialogHeight()) - chromeRows);
    return frame(this.theme, width, { title: '切换模型', summary: this.subtitle, body: this.picker.render(this.theme, Math.max(18, width - 4), height), height, hints: '输入筛选 · Enter 切换 · Tab 收藏/取消 · Esc 关闭' });
  }
}
