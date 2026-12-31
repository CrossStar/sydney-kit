// Masked single-line input for secret values, in the same framed window as /provider.
import { decodePrintableKey, matchesKey } from '@earendil-works/pi-tui';
import { frame, type Theme } from '../models/frame';

const PASTE_START = '\x1b[200~', PASTE_END = '\x1b[201~';

export class SecretPrompt {
  private value = '';
  private pasting = false;
  focused = false;
  constructor(private theme: Theme, private title: string, private summary: string, private done: (value: string | undefined) => void, private requestRender: () => void = () => {}) {}

  handleInput(data: string): void {
    if (this.pasting || data.includes(PASTE_START)) {
      let text = data;
      if (text.includes(PASTE_START)) { this.pasting = true; text = text.slice(text.indexOf(PASTE_START) + PASTE_START.length); }
      const end = text.indexOf(PASTE_END);
      if (end >= 0) { this.pasting = false; text = text.slice(0, end); }
      this.value += text.replace(/[\r\n]+$/g, '').replace(/[\x00-\x1f\x7f]/g, '');
      this.requestRender();
      return;
    }
    if (matchesKey(data, 'escape')) { this.done(undefined); return; }
    if (matchesKey(data, 'enter') || data === '\r' || data === '\n') { if (this.value) this.done(this.value); return; }
    if (matchesKey(data, 'backspace') || data === '\x7f' || data === '\b') { this.value = [...this.value].slice(0, -1).join(''); this.requestRender(); return; }
    if (matchesKey(data, 'ctrl+u')) { this.value = ''; this.requestRender(); return; }
    const printable = decodePrintableKey(data) ?? (/^[^\x00-\x1f\x7f]+$/.test(data) && !data.startsWith('\x1b') ? data : undefined);
    if (printable) { this.value += printable; this.requestRender(); }
  }

  invalidate() {}

  render(width: number): string[] {
    const t = this.theme, n = [...this.value].length;
    const shown = n ? '•'.repeat(Math.min(n, Math.max(8, width - 20))) + t.fg('dim', ` (${n} 个字符)`) : t.fg('dim', '粘贴或输入密钥…');
    return frame(t, width, {
      title: this.title, summary: this.summary, height: 3,
      body: ['', shown + (this.focused ? '\x1b[7m \x1b[27m' : ''), ''],
      hints: 'Enter 保存 · Esc 取消 · Ctrl+U 清空 · 值只在本机加密保存，不发给模型',
    });
  }
}
