import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type Prefs = { favorites: string[]; recent: string[] };
export type ModelRef = { provider: string; id: string; name?: string };

export const keyOf = (m: ModelRef) => `${m.provider}/${m.id}`;

export async function loadPrefs(path: string): Promise<Prefs> {
  try {
    const data = JSON.parse(await readFile(path, 'utf8'));
    const list = (v: unknown) => Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
    return { favorites: list(data?.favorites), recent: list(data?.recent) };
  } catch { return { favorites: [], recent: [] }; }
}

export async function savePrefs(path: string, prefs: Prefs) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(prefs, null, 2) + '\n', 'utf8');
  await rename(temp, path);
}

export function pushRecent(prefs: Prefs, key: string, limit: number): Prefs {
  prefs.recent = [key, ...prefs.recent.filter(k => k !== key)].slice(0, limit);
  return prefs;
}

export function toggleFavorite(prefs: Prefs, key: string): boolean {
  const on = !prefs.favorites.includes(key);
  prefs.favorites = on ? [...prefs.favorites, key] : prefs.favorites.filter(k => k !== key);
  return on;
}

/** Other providers serving the same model id: the "switch route" candidates. */
export function routesFor<T extends ModelRef>(current: ModelRef | undefined, models: T[]): T[] {
  if (!current) return [];
  return models.filter(m => m.id === current.id && m.provider !== current.provider);
}

export type Section = 'route' | 'favorite' | 'recent' | 'all';
export type Row<T> = { model: T; section: Section };

/** Rows for the quick picker. A model appears once, in its highest-priority section. */
export function buildRows<T extends ModelRef>(current: ModelRef | undefined, models: T[], prefs: Prefs): Row<T>[] {
  const byKey = new Map(models.map(m => [keyOf(m), m]));
  const seen = new Set<string>(current ? [keyOf(current)] : []);
  const rows: Row<T>[] = [];
  const add = (m: T | undefined, section: Section) => { if (m && !seen.has(keyOf(m))) { seen.add(keyOf(m)); rows.push({ model: m, section }); } };
  for (const m of routesFor(current, models)) add(m, 'route');
  for (const k of prefs.favorites) add(byKey.get(k), 'favorite');
  for (const k of prefs.recent) add(byKey.get(k), 'recent');
  const rest = [...models].sort((a, b) => a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id));
  for (const m of rest) add(m, 'all');
  return rows;
}
