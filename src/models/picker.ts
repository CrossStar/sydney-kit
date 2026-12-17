import { decodePrintableKey, Key, matchesKey } from '@earendil-works/pi-tui';
import type { Theme } from './frame';
import { spread } from './frame';

export type PickerItem = { key: string; label: string; detail?: string; section?: string; checked?: boolean };
export type Keybindings = { matches(data: string, action: string): boolean };
export type PickerOptions = {
  items: PickerItem[];
  multi?: boolean;
  /** Tab action on the highlighted item; returns the replacement item list. */
  onTab?: (item: PickerItem) => PickerItem[] | Promise<PickerItem[]>;
  onSubmit: (result: { key: string; keys: string[] }) => void;
  onCancel: () => void;
  onChange?: () => void;
};

export function matchesQuery(item: PickerItem, query: string): boolean {
  const hay = `${item.label} ${item.detail ?? ''} ${item.section ?? ''}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every(t => hay.includes(t));
}

export function printable(data: string): string | undefined {
  return decodePrintableKey(data) ?? (/^[^\x00-\x1f\x7f]+$/.test(data) ? data : undefined);
}

/** Filterable (multi-)select list; renders only its body so a window can frame it. */
export class Picker {
  query = '';
  index = 0;
  private items: PickerItem[];
  constructor(private opts: PickerOptions, private keys: Keybindings) {
    this.items = opts.items.map(i => ({ ...i }));
  }
  get filtered() { return this.items.filter(i => matchesQuery(i, this.query)); }
  get checked() { return this.items.filter(i => i.checked).map(i => i.key); }
  get total() { return this.items.length; }
  get current() { return this.filtered[this.index]; }
  setItems(items: PickerItem[]) {
    const key = this.current?.key;
    this.items = items.map(i => ({ ...i }));
    const at = this.filtered.findIndex(i => i.key === key);
    this.index = at >= 0 ? at : Math.min(this.index, Math.max(0, this.filtered.length - 1));
  }

  handleInput(data: string): void {
    const list = this.filtered, k = this.keys;
    if (k.matches(data, 'tui.select.cancel')) {
      if (this.query && !matchesKey(data, Key.ctrl('c'))) { this.query = ''; this.index = 0; return this.opts.onChange?.(); }
      return this.opts.onCancel();
    }
    if (k.matches(data, 'tui.select.confirm')) {
      const item = list[this.index];
      if (this.opts.multi) return this.opts.onSubmit({ key: item?.key ?? '', keys: this.checked });
      if (item) this.opts.onSubmit({ key: item.key, keys: [item.key] });
      return;
    }
    if (k.matches(data, 'tui.select.up')) this.index = list.length ? (this.index - 1 + list.length) % list.length : 0;
    else if (k.matches(data, 'tui.select.down')) this.index = list.length ? (this.index + 1) % list.length : 0;
    else if (k.matches(data, 'tui.select.pageUp')) this.index = Math.max(0, this.index - 10);
    else if (k.matches(data, 'tui.select.pageDown')) this.index = Math.max(0, Math.min(list.length - 1, this.index + 10));
    else if (matchesKey(data, Key.tab)) {
      const item = list[this.index];
      if (!item || !this.opts.onTab) return;
      void Promise.resolve(this.opts.onTab(item)).then(items => {
        const checked = new Set(this.checked);
        this.setItems(items.map(i => ({ ...i, checked: i.checked ?? checked.has(i.key) })));
        this.opts.onChange?.();
      }).catch(() => {});
      return;
    }
    else if (this.opts.multi && matchesKey(data, Key.space)) { const item = list[this.index]; if (item) item.checked = !item.checked; }
    else if (this.opts.multi && matchesKey(data, Key.ctrl('a'))) { const all = list.every(i => i.checked); for (const i of list) i.checked = !all; }
    else if (matchesKey(data, Key.backspace)) { this.query = this.query.slice(0, -1); this.index = 0; }
    else {
      const ch = printable(data);
      if (!ch || (this.opts.multi && ch === ' ')) return;
      this.query += ch; this.index = 0;
    }
    this.opts.onChange?.();
  }

  /** Query row, list rows with section headers, then a count row; exactly `height` rows when possible. */
  render(theme: Theme, width: number, height: number): string[] {
    const t = theme, list = this.filtered;
    if (this.index >= list.length) this.index = Math.max(0, list.length - 1);
    const count = `${list.length}/${this.items.length}` + (this.opts.multi ? ` · 已选 ${this.checked.length}` : '');
    const out = [spread(t.fg('accent', '❯ ') + (this.query || t.fg('dim', '输入以筛选')), t.fg('dim', count), width), ''];
    const rows = Math.max(1, height - out.length);
    // Each item may need a section header row; reserve conservatively by laying out a window around the cursor.
    const lineOf = (i: number) => list[i];
    let start = Math.max(0, this.index - Math.floor(rows / 2));
    const layout = (from: number) => {
      const lines: { text: string; at: number }[] = [];
      let section: string | undefined = from > 0 ? lineOf(from - 1)?.section : undefined;
      for (let i = from; i < list.length && lines.length < rows; i++) {
        const item = list[i];
        if (item.section && item.section !== section) {
          if (lines.length + 1 >= rows) break;
          lines.push({ text: t.fg('dim', item.section), at: -1 });
        }
        section = item.section;
        const sel = i === this.index;
        const box = this.opts.multi ? (item.checked ? t.fg('success', '◉ ') : t.fg('dim', '○ ')) : '';
        const label = (sel ? t.fg('accent', '› ') : '  ') + box + (sel ? t.fg('accent', item.label) : item.label);
        lines.push({ text: spread(label, item.detail ? t.fg('dim', item.detail) : '', width), at: i });
      }
      return lines;
    };
    let lines = layout(start);
    while (start > 0 && !lines.some(l => l.at === this.index)) lines = layout(--start);
    // Fill the tail when scrolled to the end.
    while (start > 0 && lines.length < rows) { const more = layout(start - 1); if (more.length > rows || !more.some(l => l.at === this.index)) break; start--; lines = more; }
    if (!list.length) out.push(t.fg('dim', '  （无匹配）'));
    return [...out, ...lines.map(l => l.text)];
  }
}
