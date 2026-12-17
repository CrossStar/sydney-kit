import { decodePrintableKey, Key, matchesKey, truncateToWidth } from '@earendil-works/pi-tui';

export type PickerItem = { key: string; label: string; detail?: string; section?: string; checked?: boolean };
export type PickerOptions = {
  title: string;
  subtitle?: string;
  items: PickerItem[];
  multi?: boolean;
  hint?: string;
  maxVisible?: number;
  /** Tab action on the highlighted item; returns the replacement item list. */
  onTab?: (item: PickerItem) => PickerItem[] | Promise<PickerItem[]>;
};
export type PickerResult = { key: string; keys: string[] };

type Theme = { fg(color: string, text: string): string; bold(text: string): string };
type Keybindings = { matches(data: string, action: string): boolean };

export function matchesQuery(item: PickerItem, query: string): boolean {
  const hay = `${item.label} ${item.detail ?? ''} ${item.section ?? ''}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every(t => hay.includes(t));
}

export class Picker {
  query = '';
  index = 0;
  private items: PickerItem[];
  private cache?: { width: number; lines: string[] };
  constructor(private opts: PickerOptions, private theme: Theme, private keys: Keybindings, private requestRender: () => void, private done: (r: PickerResult | undefined) => void) {
    this.items = opts.items.map(i => ({ ...i }));
  }
  get filtered() { return this.items.filter(i => matchesQuery(i, this.query)); }
  private get checked() { return this.items.filter(i => i.checked).map(i => i.key); }
  invalidate() { this.cache = undefined; }
  private changed() { this.invalidate(); this.requestRender(); }

  handleInput(data: string): void {
    const list = this.filtered;
    const page = this.opts.maxVisible ?? 12;
    const k = this.keys;
    if (k.matches(data, 'tui.select.cancel')) {
      if (this.query && !matchesKey(data, Key.ctrl('c'))) { this.query = ''; this.index = 0; return this.changed(); }
      return this.done(undefined);
    }
    if (k.matches(data, 'tui.select.confirm')) {
      const item = list[this.index];
      if (this.opts.multi) return this.done({ key: item?.key ?? '', keys: this.checked });
      if (item) this.done({ key: item.key, keys: [item.key] });
      return;
    }
    if (k.matches(data, 'tui.select.up')) this.index = list.length ? (this.index - 1 + list.length) % list.length : 0;
    else if (k.matches(data, 'tui.select.down')) this.index = list.length ? (this.index + 1) % list.length : 0;
    else if (k.matches(data, 'tui.select.pageUp')) this.index = Math.max(0, this.index - page);
    else if (k.matches(data, 'tui.select.pageDown')) this.index = Math.max(0, Math.min(list.length - 1, this.index + page));
    else if (matchesKey(data, Key.tab)) {
      const item = list[this.index];
      if (!item || !this.opts.onTab) return;
      void Promise.resolve(this.opts.onTab(item)).then(items => {
        const checked = new Set(this.checked);
        this.items = items.map(i => ({ ...i, checked: i.checked ?? checked.has(i.key) }));
        const at = this.filtered.findIndex(i => i.key === item.key);
        this.index = at >= 0 ? at : Math.min(this.index, Math.max(0, this.filtered.length - 1));
        this.changed();
      }).catch(() => {});
      return;
    }
    else if (this.opts.multi && matchesKey(data, Key.space)) { const item = list[this.index]; if (item) item.checked = !item.checked; }
    else if (this.opts.multi && matchesKey(data, Key.ctrl('a'))) { const all = list.every(i => i.checked); for (const i of list) i.checked = !all; }
    else if (matchesKey(data, Key.backspace)) { this.query = this.query.slice(0, -1); this.index = 0; }
    else {
      const ch = decodePrintableKey(data) ?? (/^[^\x00-\x1f\x7f]+$/.test(data) && !data.startsWith('\x1b') ? data : undefined);
      if (!ch) return;
      this.query += ch; this.index = 0;
    }
    this.changed();
  }

  render(width: number): string[] {
    if (this.cache?.width === width) return this.cache.lines;
    const t = this.theme, list = this.filtered, max = this.opts.maxVisible ?? 12;
    if (this.index >= list.length) this.index = Math.max(0, list.length - 1);
    const start = Math.max(0, Math.min(this.index - Math.floor(max / 2), list.length - max));
    const lines = [t.fg('accent', t.bold(this.opts.title)) + (this.opts.subtitle ? '  ' + t.fg('dim', this.opts.subtitle) : '')];
    lines.push(t.fg('accent', '❯ ') + (this.query || t.fg('dim', '输入以筛选')));
    let section: string | undefined;
    list.slice(start, start + max).forEach((item, offset) => {
      if (item.section && item.section !== section) lines.push(t.fg('dim', `  ── ${item.section}`));
      section = item.section;
      const selected = start + offset === this.index;
      const box = this.opts.multi ? (item.checked ? t.fg('success', '◉ ') : t.fg('dim', '○ ')) : '';
      const label = selected ? t.fg('accent', item.label) : item.label;
      lines.push((selected ? t.fg('accent', '› ') : '  ') + box + label + (item.detail ? '  ' + t.fg('dim', item.detail) : ''));
    });
    if (!list.length) lines.push(t.fg('dim', '  （无匹配）'));
    const count = `${list.length}/${this.items.length}` + (this.opts.multi ? ` · 已选 ${this.checked.length}` : '');
    const hint = this.opts.hint ?? (this.opts.multi ? '空格勾选 · Ctrl+A 全选 · Enter 确认 · Esc 取消' : 'Enter 选择 · Esc 取消');
    lines.push(t.fg('dim', `${count} · ${hint}`));
    const out = lines.map(l => truncateToWidth(l, width));
    this.cache = { width, lines: out };
    return out;
  }
}

export function pick(ctx: { ui: { custom: Function } }, opts: PickerOptions): Promise<PickerResult | undefined> {
  return ctx.ui.custom((tui: any, theme: Theme, keybindings: Keybindings, done: (r: PickerResult | undefined) => void) =>
    new Picker(opts, theme, keybindings, () => tui.requestRender(), done),
    { blocked: { kind: 'question', message: opts.title } });
}
