import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type ModelEntry = { id: string; [key: string]: unknown };
export type ProviderEntry = { name?: string; baseUrl?: string; api?: string; apiKey?: string; models?: ModelEntry[]; [key: string]: unknown };
export type ModelsFile = { providers?: Record<string, ProviderEntry>; [key: string]: unknown };
export type WriteOptions = { backupDir?: string; keepBackups?: number };

/** Missing file is empty; a file that does not parse is an error so it is never overwritten. */
export async function readModelsFile(path: string): Promise<ModelsFile> {
  let text: string;
  try { text = await readFile(path, 'utf8'); }
  catch (error: any) { if (error?.code === 'ENOENT') return {}; throw error; }
  if (!text.trim()) return {};
  const data = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${path} 不是 JSON 对象`);
  return data;
}

async function backup(path: string, dir: string, keep: number) {
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  try { await copyFile(path, join(dir, `models-${stamp}.json`)); }
  catch (error: any) { if (error?.code === 'ENOENT') return; throw error; }
  const old = (await readdir(dir)).filter(n => /^models-.*\.json$/.test(n)).sort();
  for (const name of old.slice(0, Math.max(0, old.length - keep))) await rm(join(dir, name), { force: true });
}

export async function writeModelsFile(path: string, data: ModelsFile, options: WriteOptions = {}) {
  if (options.backupDir) await backup(path, options.backupDir, options.keepBackups ?? 10);
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  // The file holds plaintext API keys.
  await writeFile(temp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await rename(temp, path);
}

let queue: Promise<unknown> = Promise.resolve();
/** Read-modify-write under an in-process queue; mutate returns false to skip writing. */
export function updateModelsFile<T>(path: string, mutate: (data: ModelsFile) => T | false, options: WriteOptions = {}): Promise<T | false> {
  const run = queue.then(async () => {
    const data = await readModelsFile(path);
    const result = mutate(data);
    if (result !== false) await writeModelsFile(path, data, options);
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

export function providersOf(data: ModelsFile): Record<string, ProviderEntry> {
  if (!data.providers || typeof data.providers !== 'object') data.providers = {};
  return data.providers;
}

export function modelIds(entry: ProviderEntry | undefined): string[] {
  return (entry?.models ?? []).map(m => m?.id).filter((id): id is string => typeof id === 'string');
}

/** Keep existing entries (user edits survive), add templates for new ids, drop unselected ids. */
export function selectModels(entry: ProviderEntry, ids: string[], template: (id: string) => ModelEntry): ProviderEntry {
  const existing = new Map((entry.models ?? []).filter(m => typeof m?.id === 'string').map(m => [m.id, m]));
  const unique = [...new Set(ids)];
  entry.models = unique.map(id => existing.get(id) ?? template(id));
  return entry;
}

export function diffIds(before: string[], after: string[]) {
  const a = new Set(before), b = new Set(after);
  return { added: after.filter(id => !a.has(id)), removed: before.filter(id => !b.has(id)), kept: after.filter(id => a.has(id)) };
}

export function validProviderName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name);
}
