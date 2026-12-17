export const protocols = [
  { api: 'anthropic-messages', label: 'Anthropic Messages（Claude 系中转）' },
  { api: 'openai-completions', label: 'OpenAI Chat Completions（多数兼容接口）' },
  { api: 'openai-responses', label: 'OpenAI Responses（GPT 系中转）' },
  { api: 'google-generative-ai', label: 'Google Generative AI（Gemini）' },
] as const;

export type ListRequest = { url: string; headers: Record<string, string> };

const versioned = /\/v\d+(?:alpha|beta)?\d*$/i;

export function trimBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

/** Candidate model-list requests. Relays differ on whether baseUrl includes /v1, so try both. */
export function listRequests(api: string, baseUrl: string, apiKey: string): ListRequest[] {
  const base = trimBaseUrl(baseUrl);
  const roots = versioned.test(base) ? [base] : api.startsWith('google') ? [`${base}/v1beta`, base] : [`${base}/v1`, base];
  const headers: Record<string, string> = { accept: 'application/json' };
  if (api === 'anthropic-messages') Object.assign(headers, { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', authorization: `Bearer ${apiKey}` });
  else if (api.startsWith('google')) headers['x-goog-api-key'] = apiKey;
  else headers.authorization = `Bearer ${apiKey}`;
  const query = api === 'anthropic-messages' ? '?limit=1000' : api.startsWith('google') ? '?pageSize=1000' : '';
  return roots.map(root => ({ url: `${root}/models${query}`, headers }));
}

/** Accepts OpenAI {data:[{id}]}, Anthropic {data:[{id}]}, Google {models:[{name}]} and bare arrays. */
export function parseModelList(body: unknown): string[] {
  const list: unknown[] = Array.isArray(body) ? body
    : Array.isArray((body as any)?.data) ? (body as any).data
    : Array.isArray((body as any)?.models) ? (body as any).models : [];
  const ids = list.map(item => typeof item === 'string' ? item : (item as any)?.id ?? (item as any)?.name)
    .filter((id): id is string => typeof id === 'string' && !!id.trim())
    .map(id => id.trim().replace(/^models\//, ''));
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

function redact(text: string, secret: string) {
  return secret ? text.split(secret).join('***') : text;
}

export type FetchOptions = { signal?: AbortSignal; timeoutMs?: number; fetch?: typeof fetch };

export async function fetchModelIds(api: string, baseUrl: string, apiKey: string, options: FetchOptions = {}): Promise<{ ids: string[]; url: string }> {
  const doFetch = options.fetch ?? fetch;
  const errors: string[] = [];
  for (const request of listRequests(api, baseUrl, apiKey)) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, options.timeoutMs ?? 15000);
    try {
      const response = await doFetch(request.url, { headers: request.headers, signal: controller.signal });
      const text = await response.text();
      if (!response.ok) { errors.push(`${request.url} → HTTP ${response.status} ${redact(text, apiKey).slice(0, 160)}`); continue; }
      let ids: string[];
      try { ids = parseModelList(JSON.parse(text)); } catch { errors.push(`${request.url} → 不是 JSON`); continue; }
      if (ids.length) return { ids, url: request.url };
      errors.push(`${request.url} → 列表为空`);
    } catch (error: any) {
      if (options.signal?.aborted) throw new Error('已取消');
      errors.push(`${request.url} → ${controller.signal.aborted ? '超时' : redact(String(error?.message ?? error), apiKey)}`);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
    }
  }
  throw new Error(errors.join('\n'));
}
