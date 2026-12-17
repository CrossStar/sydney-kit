import { copyFile, mkdir, readdir, readFile, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Minimal auth.json writer compatible with Pi's AuthStorage: same lock directory
 * (proper-lockfile's `<realpath>.lock`), same JSON layout and 0600 mode. Pi re-reads
 * auth.json when its revision changes, so writes take effect without /reload.
 */
const staleMs = 30_000;

async function lock(file: string): Promise<() => Promise<void>> {
  const lockDir = `${await realpath(file).catch(() => file)}.lock`;
  const deadline = Date.now() + staleMs;
  for (let attempt = 0; ; attempt++) {
    try {
      await mkdir(lockDir);
      return () => rmdir(lockDir).catch(() => {});
    } catch (error: any) {
      if (error?.code !== 'EEXIST') throw error;
      const info = await stat(lockDir).catch(() => undefined);
      if (info && Date.now() - info.mtimeMs > staleMs) { await rmdir(lockDir).catch(() => {}); continue; }
      if (Date.now() > deadline) throw new Error('auth.json 被占用（锁未释放），请稍后再试');
      await new Promise(r => setTimeout(r, Math.min(20 * 2 ** attempt, 1000)));
    }
  }
}

export type AuthWriteOptions = { backupDir?: string; keepBackups?: number };

/** Sets (key) or deletes (undefined) the api_key credential of one provider. Returns false when nothing changed. */
export async function setStoredKey(file: string, provider: string, key: string | undefined, options: AuthWriteOptions = {}): Promise<boolean> {
  await mkdir(dirname(file), { recursive: true });
  try { await writeFile(file, '{}', { flag: 'wx', mode: 0o600 }); } catch {}
  const release = await lock(file);
  try {
    const text = (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');
    const data = text.trim() ? JSON.parse(text) : {};
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('auth.json 不是 JSON 对象');
    if (key === undefined) {
      if (!(provider in data)) return false;
      delete data[provider];
    } else {
      const current = data[provider];
      if (current && current.type !== 'api_key') throw new Error(`${provider} 在 auth.json 中是 ${current.type} 登录，不能改成 API Key`);
      if (current?.key === key) return false;
      data[provider] = { ...(current ?? {}), type: 'api_key', key };
    }
    if (options.backupDir) {
      await mkdir(options.backupDir, { recursive: true });
      await copyFile(file, join(options.backupDir, `auth-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)).catch(() => {});
      const old = (await readdir(options.backupDir)).filter(n => /^auth-.*\.json$/.test(n)).sort();
      for (const n of old.slice(0, Math.max(0, old.length - (options.keepBackups ?? 10)))) await rm(join(options.backupDir, n), { force: true });
    }
    await writeFile(file, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    return true;
  } finally { await release(); }
}
