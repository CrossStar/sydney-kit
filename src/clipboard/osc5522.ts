import { randomBytes } from 'node:crypto';

/**
 * Kitty clipboard protocol (OSC 5522) client, including the paste-event mode (DECSET 5522).
 * Specs: https://sw.kovidgoyal.net/kitty/clipboard/ and https://rockorager.dev/misc/bracketed-paste-mime/
 *
 * The clipboard is read through the terminal itself, so it is the user's local clipboard even when
 * Pi runs over SSH. Feed every terminal input event to `handle`; it consumes protocol traffic and,
 * for text pastes, returns the bracketed-paste input the focused component should receive instead.
 */

export type Write = (data: string) => void;
export type HandleResult = { consume?: boolean; data?: string } | undefined;
export type ReadResult = { mime: string; bytes: Buffer };
export type PasteEvent = { types: string[]; pw?: string; loc?: string };
export class ClipboardError extends Error { constructor(public status: string) { super(`clipboard ${status}`); } }

const ESC = '\x1b';
const PREFIX = `${ESC}]5522;`;
const DECRPM = `${ESC}[?5522;`;
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const unb64 = (s: string) => Buffer.from(s, 'base64').toString('utf8');
const TEXT_TYPES = ['text/plain;charset=utf-8', 'text/plain', 'UTF8_STRING', 'TEXT', 'STRING'];
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/tiff'];
const terminated = (s: string) => s.endsWith('\x07') || s.endsWith(`${ESC}\\`);

export function parseMeta(meta: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of meta.split(':')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i)] = part.slice(i + 1); }
  return out;
}

/** Text types win: terminals list an image rendering for rich text copies, and file managers list paths as text. */
export function choosePaste(types: string[]): { kind: 'text' | 'image'; mime: string } | undefined {
  const lower = types.map(t => t.toLowerCase());
  for (const t of TEXT_TYPES) { const i = lower.indexOf(t.toLowerCase()); if (i >= 0) return { kind: 'text', mime: types[i] }; }
  const textish = types.find(t => /^text\/plain\b/i.test(t));
  if (textish) return { kind: 'text', mime: textish };
  const image = preferredImage(types);
  if (image) return { kind: 'image', mime: image };
  const uris = types.find(t => t.toLowerCase() === 'text/uri-list');
  return uris ? { kind: 'text', mime: uris } : undefined;
}
export const preferredImage = (types: string[]) => IMAGE_TYPES.map(w => types.find(t => t.split(';')[0].trim().toLowerCase() === w)).find(Boolean);

type Request = { id: string; chunks: Buffer[]; size: number; mime?: string; status?: string; inject?: boolean;
  resolve: (r: ReadResult[]) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; results: ReadResult[] };

export type ClientOptions = {
  write: Write;
  /** User-initiated paste through the terminal (mode 5522), before reading. Return false to skip reading. */
  onPaste?: (event: PasteEvent, choice: ReturnType<typeof choosePaste>) => boolean | void;
  onImage?: (result: ReadResult) => void;
  onError?: (error: Error) => void;
  maxBytes: number;
  timeoutMs: number;
  /** Shown by the terminal when asking to remember permission for reads not tied to a paste event. */
  name?: string;
};

export class Osc5522Client {
  supported: boolean | undefined;
  private capture: string | undefined;
  private serial = 0;
  private requests = new Map<string, Request>();
  private unlabeled: Request | undefined;
  private event: { pw?: string; loc?: string; types: string[] } | undefined;
  private detect?: { resolve: (v: boolean) => void; timer: ReturnType<typeof setTimeout> };
  private readonly pw = randomBytes(16).toString('hex');
  constructor(private o: ClientOptions) {}

  /** DECRQM for mode 5522. Ps 1–3 means the terminal knows the paste-event mode (and so the protocol). */
  query(timeoutMs = 1500): Promise<boolean> {
    if (this.supported !== undefined) return Promise.resolve(this.supported);
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.detect = undefined; this.supported = false; resolve(false); }, timeoutMs);
      this.detect = { resolve, timer };
      this.o.write(`${ESC}[?5522$p`);
    });
  }

  /** Lists types (no permission prompt), then reads one image type. Undefined: no image on the clipboard. */
  async readImage(): Promise<ReadResult | undefined> {
    const mime = preferredImage(await this.types());
    if (!mime) return undefined;
    const results = await this.request(b64(mime), { pw: b64(this.pw), name: b64(this.o.name ?? 'Pi') });
    return results.find(r => r.mime === mime) ?? results[0];
  }

  types(): Promise<string[]> {
    return this.request(b64('.')).then(([list]) => list ? list.bytes.toString('utf8').split(/\s+/).filter(Boolean) : []);
  }

  private request(payload: string, auth?: { pw: string; name: string; loc?: string }, inject = false): Promise<ReadResult[]> {
    const id = `pi${++this.serial}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.requests.delete(id); reject(new ClipboardError('ETIMEDOUT')); }, this.o.timeoutMs);
      this.requests.set(id, { id, chunks: [], size: 0, results: [], inject, resolve, reject, timer });
      const meta = ['type=read', `id=${id}`, auth?.loc ? `loc=${auth.loc}` : '', auth ? `pw=${auth.pw}:name=${auth.name}` : ''].filter(Boolean).join(':');
      this.o.write(`${PREFIX}${meta};${payload}${ESC}\\`);
    });
  }

  dispose() {
    if (this.detect) { clearTimeout(this.detect.timer); this.detect.resolve(false); this.detect = undefined; }
    for (const r of this.requests.values()) { clearTimeout(r.timer); r.reject(new ClipboardError('ECANCELED')); }
    this.requests.clear();
  }

  // ---- input ----
  /**
   * pi-tui delivers complete sequences, except when a reply arrives in pieces more than ~50 ms apart: then the
   * pieces are flushed as `ESC ]` / `ESC [?`, single characters and a final `ESC \`. Both shapes are handled by
   * accumulating while the text is still a prefix of something we expect, and handing anything else back.
   */
  handle(data: string): HandleResult {
    if (this.capture !== undefined) return this.continueCapture(data);
    if (this.detect && (data.startsWith(`${ESC}[?`) && (DECRPM.startsWith(data) || data.startsWith(DECRPM)))) return this.continueCapture(data);
    if (!this.supported) return undefined;
    if (data === `${ESC}]` || data.startsWith(PREFIX) || (data.startsWith(`${ESC}]5`) && PREFIX.startsWith(data))) return this.continueCapture(data);
    return undefined;
  }

  private continueCapture(data: string): HandleResult {
    const text = (this.capture ?? '') + data;
    if (this.detect && text.startsWith(`${ESC}[?`)) {
      const m = /^\x1b\[\?5522;(\d+)\$y$/.exec(text);
      if (m) {
        this.capture = undefined;
        const ok = ['1', '2', '3'].includes(m[1]);
        clearTimeout(this.detect.timer); this.supported = ok; this.detect.resolve(ok); this.detect = undefined;
        return { consume: true };
      }
      if (/^\x1b\[\?(5(5(2(2(;\d*(\$)?)?)?)?)?)?$/.test(text)) { this.capture = text; return { consume: true }; }
      this.capture = undefined; return { data: text };
    }
    if (!(text.startsWith(PREFIX) || PREFIX.startsWith(text))) { this.capture = undefined; return { data: text }; }
    if (!terminated(text)) {
      // A DATA packet is at most ~5.5 KB; anything far larger is not ours.
      if (text.length > 65536) { this.capture = undefined; return { consume: true }; }
      this.capture = text; return { consume: true };
    }
    this.capture = undefined;
    const body = text.slice(PREFIX.length, text.endsWith('\x07') ? -1 : -2);
    const i = body.indexOf(';');
    const meta = parseMeta(i < 0 ? body : body.slice(0, i));
    const payload = i < 0 ? '' : body.slice(i + 1);
    return this.packet(meta, payload) ?? { consume: true };
  }

  private packet(meta: Record<string, string>, payload: string): HandleResult {
    if (meta.type !== 'read') return;
    let request = meta.id ? this.requests.get(meta.id) : undefined;
    if (meta.id && !request) return; // late reply to a timed-out request
    // Terminals should echo `id`; for ones that do not, an OK without a paste password starts the reply to
    // the oldest request, and later id-less packets follow whichever stream is open.
    if (!meta.id) {
      if (meta.status === 'OK') this.unlabeled = !meta.pw && !this.event && this.requests.size ? this.requests.values().next().value : undefined;
      if (!this.event) request = this.unlabeled && this.requests.get(this.unlabeled.id);
    }
    if (!request) return this.eventPacket(meta, payload);
    const status = meta.status;
    if (status === 'OK') return;
    if (status === 'DATA') {
      const mime = meta.mime ? unb64(meta.mime) : '';
      if (request.mime !== mime) { this.flushChunks(request); request.mime = mime; }
      const bytes = Buffer.from(payload, 'base64');
      request.size += bytes.length;
      if (request.size > this.o.maxBytes) request.status = 'EFBIG';
      else request.chunks.push(bytes);
      return;
    }
    clearTimeout(request.timer); this.requests.delete(request.id);
    if (this.unlabeled === request) this.unlabeled = undefined;
    if (status === 'DONE' && !request.status) {
      this.flushChunks(request);
      request.resolve(request.results);
      if (request.inject) {
        const text = request.results[0]?.bytes.toString('utf8') ?? '';
        return { data: `${ESC}[200~${text}${ESC}[201~` };
      }
      return;
    }
    request.reject(new ClipboardError(request.status ?? status ?? 'EIO'));
  }

  private flushChunks(r: Request) {
    if (r.mime !== undefined) r.results.push({ mime: r.mime, bytes: Buffer.concat(r.chunks) });
    r.chunks = []; r.mime = undefined;
  }

  /** Unsolicited packets: the terminal reports a user paste while mode 5522 is on. */
  private eventPacket(meta: Record<string, string>, payload: string): HandleResult {
    if (meta.status === 'OK') { this.event = { pw: meta.pw, loc: meta.loc, types: [] }; return; }
    if (!this.event) return;
    if (meta.status === 'DATA') {
      if (meta.pw && !this.event.pw) this.event.pw = meta.pw;
      this.event.types.push(...Buffer.from(payload, 'base64').toString('utf8').split(/\s+/).filter(Boolean));
      return;
    }
    const event = this.event; this.event = undefined;
    if (meta.status !== 'DONE') { this.o.onError?.(new ClipboardError(meta.status ?? 'EIO')); return; }
    if (meta.pw && !event.pw) event.pw = meta.pw;
    const choice = choosePaste(event.types);
    if (this.o.onPaste?.(event, choice) === false || !choice) return;
    const auth = event.pw ? { pw: event.pw, name: b64('Paste event'), loc: event.loc } : (event.loc ? { pw: b64(this.pw), name: b64(this.o.name ?? 'Pi'), loc: event.loc } : undefined);
    const pending = this.request(b64(choice.mime), auth, choice.kind === 'text');
    pending.then(results => {
      if (choice.kind !== 'image') return;
      const image = results.find(r => r.mime === choice.mime) ?? results[0];
      if (image?.bytes.length) this.o.onImage?.(image); else this.o.onError?.(new ClipboardError('ENODATA'));
    }, error => this.o.onError?.(error));
  }
}
