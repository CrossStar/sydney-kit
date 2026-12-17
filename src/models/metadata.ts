import type { ModelEntry } from './store';

type CatalogModel = { id: string; provider: string; api?: string; [key: string]: unknown };

const generic = ['name', 'reasoning', 'input', 'cost', 'contextWindow', 'maxTokens', 'thinkingLevelMap'];
// Protocol-specific behavior is only meaningful when the template speaks the same API.
const sameApi = ['compat', 'promptCache', 'inputLimits'];

/** Pick the catalog entry to copy: same API first, then providers other than the target, then any. */
export function findTemplate(id: string, api: string, catalog: CatalogModel[], provider?: string): CatalogModel | undefined {
  const matches = catalog.filter(m => m.id === id);
  const score = (m: CatalogModel) => (m.api === api ? 0 : 2) + (m.provider === provider ? 1 : 0);
  return matches.sort((a, b) => score(a) - score(b))[0];
}

export function modelEntry(id: string, api: string, catalog: CatalogModel[], provider?: string): ModelEntry {
  const template = findTemplate(id, api, catalog, provider);
  const entry: ModelEntry = { id };
  if (!template) return entry;
  const fields = template.api === api ? [...generic, ...sameApi] : generic;
  for (const field of fields) {
    const value = template[field];
    if (value !== undefined && value !== null) entry[field] = structuredClone(value);
  }
  if (entry.name === id) delete entry.name;
  return entry;
}
