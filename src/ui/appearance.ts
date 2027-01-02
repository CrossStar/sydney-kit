import { CustomEditor, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { EditorBase } from './editor';
import { createPromptEditorClass } from '../../vendor/prompt-editor';
import { appearance } from '../../config';

type Phase = keyof typeof appearance.statusLabels;

const FAKE_CURSOR = /\x1b_pi:fc\x07(.*?)\x1b_pi:\/fc\x07/gs;
/** Foreground SGR for a theme token or a #rrggbb color. */
export function cursorColorAnsi(color: string, themeFg: (token: any) => string): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1];
  if (!hex) return color ? themeFg(color) : ''; // '' = plain reverse video
  const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
  return `\x1b[38;2;${r};${g};${b}m`;
}
/**
 * Draws the editor's fake cursor as a colored block: reverse video over a foreground color makes the block that
 * color and the character the terminal background, on any theme. visible=false is the blink's off phase: the
 * character shows plainly. Left alone when the terminal cursor is shown (the host then drops the focused fake cursor).
 */
export function styleCursor(line: string, colorAnsi: string, visible = true): string {
  if (!line.includes('\x1b_pi:fc\x07')) return line;
  return line.replace(FAKE_CURSOR, (_m, text: string) => visible ? `${colorAnsi}\x1b[7m${text}\x1b[27m\x1b[39m` : text);
}

/** Sequences that make the terminal's own cursor a (blinking) block in the given color, and that undo it. */
export function terminalCursorSequences(color: string, blink: boolean): { apply: string; restore: string } {
  const hex = /^#[0-9a-f]{6}$/i.test(color) ? color : undefined;
  return {
    apply: `\x1b[${blink ? 1 : 2} q${hex ? `\x1b]12;${hex}\x07` : ''}`,
    restore: `\x1b[0 q${hex ? '\x1b]112\x07' : ''}`,
  };
}

/** Blink phase for one editor: on/off every periodMs, restarted solid by input, stopped (solid) after idleMs. */
export class CursorBlink {
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastInput = Date.now();
  private lastRender = 0;
  visible = true;
  constructor(private periodMs: number, private idleMs: number, private requestRender: () => void, private now = () => Date.now()) {}
  /** Called on every render; returns whether the cursor is drawn this frame. */
  frame(focused: boolean): boolean {
    this.lastRender = this.now();
    if (!focused) { this.stop(); this.visible = true; return true; }
    if (!this.timer && this.now() - this.lastInput < this.idleMs) this.start();
    return this.visible;
  }
  input() { this.lastInput = this.now(); this.visible = true; this.stop(); }
  tick() {
    const now = this.now();
    // Idle, or this editor is no longer drawn (replaced, session switched): hold solid and stop redrawing.
    if (now - this.lastInput >= this.idleMs || now - this.lastRender > this.periodMs * 4) { this.visible = true; this.stop(); this.requestRender(); return; }
    this.visible = !this.visible;
    this.requestRender();
  }
  private start() { this.timer = setInterval(() => this.tick(), this.periodMs); (this.timer as any).unref?.(); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
}

export default function registerAppearance(pi: ExtensionAPI): EditorBase {
  let active = false;
  let phase: Phase = 'working';
  let displayed: Phase | undefined;
  const tools = new Set<string>();

  function update(ctx: ExtensionContext) {
    if (!active || ctx.mode !== 'tui') return;
    const next: Phase = tools.size ? 'tools' : phase;
    // A stream delta must not restart the animation on every token.
    if (next === displayed) return;
    displayed = next;
    const chars = [...appearance.statusLabels[next]];
    const frames = chars.map((_, i) => chars.map((c,j) => ctx.ui.theme.fg(j===i?'accent':'muted',c)).join(''));
    ctx.ui.setWorkingIndicator({frames, intervalMs:appearance.frameIntervalMs});
    ctx.ui.setWorkingMessage('');
  }
  function reset(ctx: ExtensionContext) {
    const wasActive = active;
    active=false;phase='working';displayed=undefined;tools.clear();
    if (wasActive && ctx.mode==='tui') {ctx.ui.setWorkingIndicator();ctx.ui.setWorkingMessage();}
  }
  pi.on('agent_start', (_event, ctx) => {
    active=true;phase='working';displayed=undefined;tools.clear();update(ctx);
  });
  pi.on('message_update', (event, ctx) => {
    if (!active) return;
    const type=event.assistantMessageEvent.type;
    if (type==='thinking_start' || type==='thinking_delta') phase='thinking';
    else if (type==='text_start' || type==='text_delta') phase='responding';
    else if (type==='thinking_end' || type==='text_end' || type==='toolcall_start' || type==='toolcall_delta' || type==='toolcall_end' || type==='done' || type==='error') phase='working';
    update(ctx);
  });
  pi.on('message_end', (event,ctx) => {
    if (event.message.role==='assistant') {phase='working';update(ctx);}
  });
  pi.on('tool_execution_start', (event,ctx) => {
    if (!active) return;
    tools.add(event.toolCallId);update(ctx);
  });
  pi.on('tool_execution_end', (event,ctx) => {
    tools.delete(event.toolCallId);update(ctx);
  });
  pi.on('agent_end', (_event, ctx) => reset(ctx));
  pi.on('agent_settled', (_event, ctx) => reset(ctx));
  pi.on('session_switch', (_event, ctx) => reset(ctx));

  // Terminal cursor mode: style the terminal's cursor for the session, put it back on exit.
  const { cursor } = appearance;
  const sequences = terminalCursorSequences(cursor.color, cursor.blink);
  let styled = false;
  const write = (data: string) => { try { process.stdout.write(data); } catch {} };
  pi.on('session_start', (_event, ctx) => {
    if (!cursor.enabled || cursor.mode !== 'terminal' || ctx.mode !== 'tui' || !process.stdout.isTTY) return;
    write(sequences.apply); styled = true;
  });
  pi.on('session_shutdown', (_event, ctx) => { reset(ctx); if (styled) write(sequences.restore); styled = false; });
  process.once('exit', () => { if (styled) write(sequences.restore); });

  return ctx => {
    const Editor = createPromptEditorClass(CustomEditor, text => ctx.ui.theme.fg('accent', text), appearance.boxedEditor);
    class MatchedBorderEditor extends Editor {
      override render(width: number): string[] {
        // The host assigns thinking-level border colors on mode changes.
        // This editor deliberately keeps its public borderColor aligned with message rules.
        this.borderColor = text => ctx.ui.theme.fg(appearance.borderColor, text);
        const lines = super.render(width);
        const { cursor } = appearance;
        if (cursor.enabled && cursor.mode === 'terminal') {
          // Re-asserted on every render: /reload re-applies Pi's showHardwareCursor setting after the editor exists.
          if (this.tuiRef?.getShowHardwareCursor?.() === false) this.tuiRef.setShowHardwareCursor?.(true);
          return lines;
        }
        if (!cursor.enabled || this.tuiRef?.getShowHardwareCursor?.()) return lines;
        const visible = cursor.blink ? this.blink!.frame(Boolean(this.focused)) : true;
        const color = cursorColorAnsi(cursor.color, token => ctx.ui.theme.getFgAnsi(token));
        return lines.map(line => styleCursor(line, color, visible));
      }
      override handleInput(data: string): void { this.blink?.input(); super.handleInput(data); }
      tuiRef: any;
      blink: CursorBlink | undefined;
    }
    return (tui, theme, keys) => {
      const editor = new MatchedBorderEditor(tui, theme, keys);
      editor.tuiRef = tui;
      // The terminal draws the cursor at the editor's position (the host then drops the drawn one).
      if (appearance.cursor.enabled && appearance.cursor.mode === 'terminal') (tui as any).setShowHardwareCursor?.(true);
      editor.blink = new CursorBlink(appearance.cursor.blinkMs, appearance.cursor.blinkIdleMs, () => tui.requestRender?.());
      return editor;
    };
  };
}
