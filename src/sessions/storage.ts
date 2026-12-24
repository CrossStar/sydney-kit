import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

/** Read only: never opens SessionManager (which can migrate old files). */
export async function snapshot(path: string) {
  const raw = await readFile(path, 'utf8');
  const entries = raw.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
  return { entries, fingerprint: createHash('sha256').update(raw).digest('hex') };
}
export function transcript(entries: any[], limit: number): string {
  let text = '';
  for (const e of entries) {
    const m = e.message;
    if (e.type !== 'message' || !['user', 'assistant'].includes(m?.role)) continue;
    const content = typeof m.content === 'string' ? m.content : (m.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n');
    text += `${m.role}: ${content}\n`.slice(0, limit - text.length);
    if (text.length >= limit) break;
  }
  return text;
}
