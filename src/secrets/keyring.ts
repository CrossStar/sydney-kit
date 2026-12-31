// Master key storage for the secret store. The key encrypts every secret (AES-256-GCM, see store.ts);
// it lives in the operating system's keyring so the secrets file alone is useless.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isWsl, powershellCandidates } from '../clipboard/clipboard-reader';

export type KeyringKind = 'dpapi' | 'secret-tool' | 'keychain' | 'file';
export interface Keyring {
  kind: KeyringKind;
  /** Human-readable name for messages. */
  label: string;
  load(): Promise<Buffer | undefined>;
  save(key: Buffer): Promise<void>;
}

export type RunResult = { code: number; stdout: string; stderr: string };
/** Undefined: the program is missing. */
export type Runner = (command: string, args: string[], input?: string) => Promise<RunResult | undefined>;

export const run: Runner = (command, args, input) => new Promise(resolve => {
  let child;
  try { child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
  catch { resolve(undefined); return; }
  let stdout = '', stderr = '';
  const timer = setTimeout(() => child.kill(), 20_000);
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  child.on('error', (error: any) => { clearTimeout(timer); resolve(error?.code === 'ENOENT' || error?.code === 'EACCES' ? undefined : { code: 1, stdout, stderr: String(error) }); });
  child.on('close', code => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
  child.stdin.on('error', () => {});
  child.stdin.end(input ?? '');
});

export async function writePrivate(path: string, data: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, data, { mode: 0o600 });
  await chmod(tmp, 0o600).catch(() => {});
  await rename(tmp, path);
}

const ENTROPY = 'sydney-kit-secrets';
const SERVICE = 'sydney-kit-secrets';
const ps = (op: 'Protect' | 'Unprotect') =>
  `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;` +
  `$i=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());` +
  `$e=[Text.Encoding]::UTF8.GetBytes('${ENTROPY}');` +
  `$o=[Security.Cryptography.ProtectedData]::${op}($i,$e,'CurrentUser');[Convert]::ToBase64String($o)`;

/** Windows DPAPI (current user), from Windows or from WSL through interop. The protected blob is a file next to the store. */
export function dpapiKeyring(blobFile: string, runner: Runner = run, candidates = process.platform === 'win32' ? ['powershell.exe'] : powershellCandidates()): Keyring {
  const call = async (op: 'Protect' | 'Unprotect', input: string) => {
    for (const exe of candidates) {
      const r = await runner(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ps(op)], input);
      if (r === undefined) continue;
      if (r.code !== 0) throw new Error(`DPAPI ${op} 失败：${r.stderr.trim().split('\n')[0] || `退出码 ${r.code}`}`);
      return r.stdout.trim();
    }
    throw new Error('找不到 powershell.exe，无法使用 Windows DPAPI');
  };
  return {
    kind: 'dpapi', label: 'Windows DPAPI',
    async load() {
      if (!existsSync(blobFile)) return undefined;
      const blob = (await readFile(blobFile, 'utf8')).trim();
      return Buffer.from(await call('Unprotect', blob), 'base64');
    },
    async save(key) { await writePrivate(blobFile, (await call('Protect', key.toString('base64'))) + '\n'); },
  };
}

/** freedesktop Secret Service (GNOME Keyring, KWallet) through libsecret's secret-tool. */
export function secretToolKeyring(runner: Runner = run): Keyring {
  const attrs = ['service', SERVICE, 'account', 'master'];
  return {
    kind: 'secret-tool', label: 'Secret Service（secret-tool）',
    async load() {
      const r = await runner('secret-tool', ['lookup', ...attrs]);
      if (r === undefined) throw new Error('找不到 secret-tool');
      if (r.code !== 0 || !r.stdout.trim()) return undefined;
      return Buffer.from(r.stdout.trim(), 'base64');
    },
    async save(key) {
      const r = await runner('secret-tool', ['store', '--label', 'sydney-kit secrets', ...attrs], key.toString('base64'));
      if (!r || r.code !== 0) throw new Error(`secret-tool 保存失败：${r?.stderr.trim() || '找不到 secret-tool'}`);
    },
  };
}

/** macOS login keychain. */
export function keychainKeyring(runner: Runner = run): Keyring {
  return {
    kind: 'keychain', label: 'macOS 钥匙串',
    async load() {
      const r = await runner('security', ['find-generic-password', '-s', SERVICE, '-a', 'master', '-w']);
      if (!r || r.code !== 0 || !r.stdout.trim()) return undefined;
      return Buffer.from(r.stdout.trim(), 'base64');
    },
    async save(key) {
      const r = await runner('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', 'master', '-w', key.toString('base64')]);
      if (!r || r.code !== 0) throw new Error(`钥匙串保存失败：${r?.stderr.trim() || '找不到 security'}`);
    },
  };
}

/** Last resort: the key in a 0600 file. Protects against leaking the secrets file alone, not against this user. */
export function fileKeyring(keyFile: string): Keyring {
  return {
    kind: 'file', label: '本地密钥文件（权限 600）',
    async load() { return existsSync(keyFile) ? Buffer.from((await readFile(keyFile, 'utf8')).trim(), 'base64') : undefined; },
    async save(key) { await writePrivate(keyFile, key.toString('base64') + '\n'); },
  };
}

export type KeyringPaths = { dpapiBlob: string; keyFile: string };

/** The keyring recorded in the store, or the best one available here. */
export async function chooseKeyring(recorded: KeyringKind | undefined, paths: KeyringPaths, runner: Runner = run, env = process.env, platform = process.platform, wsl = isWsl(env)): Promise<Keyring> {
  const make = (kind: KeyringKind): Keyring => kind === 'dpapi' ? dpapiKeyring(paths.dpapiBlob, runner)
    : kind === 'secret-tool' ? secretToolKeyring(runner) : kind === 'keychain' ? keychainKeyring(runner) : fileKeyring(paths.keyFile);
  if (recorded) return make(recorded);
  if (platform === 'win32' || (platform === 'linux' && wsl)) return make('dpapi');
  if (platform === 'darwin') return make('keychain');
  if (env.DBUS_SESSION_BUS_ADDRESS && (await runner('secret-tool', ['--version'])) !== undefined) return make('secret-tool');
  return make('file');
}
