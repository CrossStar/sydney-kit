// Encrypted secret store: one JSON file, each value sealed with AES-256-GCM under a master key that lives in
// the system keyring (keyring.ts). Values are decrypted only in this process, when a command needs them.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chooseKeyring, writePrivate, type Keyring, type KeyringKind, type KeyringPaths, type Runner } from './keyring';

export const NAME_PATTERN = /^[A-Z_][A-Z0-9_]{0,63}$/;
export const validName = (name: string) => NAME_PATTERN.test(name);

type Sealed = { iv: string; tag: string; data: string; note?: string; createdAt: string; updatedAt: string };
type FileShape = { version: 1; keyring: KeyringKind; secrets: Record<string, Sealed> };
export type SecretInfo = { name: string; note?: string; updatedAt: string };

export function seal(key: Buffer, name: string, value: string): Pick<Sealed, 'iv' | 'tag' | 'data'> {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(name)); // a value cannot be moved to another name
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function unseal(key: Buffer, name: string, s: Pick<Sealed, 'iv' | 'tag' | 'data'>): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(s.iv, 'base64'));
  decipher.setAAD(Buffer.from(name));
  decipher.setAuthTag(Buffer.from(s.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(s.data, 'base64')), decipher.final()]).toString('utf8');
}

export class SecretStore {
  private key: Buffer | undefined;
  private keyring: Keyring | undefined;
  private file: FileShape | undefined;

  constructor(readonly path: string, private readonly paths: KeyringPaths, private readonly runner?: Runner, private readonly pick = chooseKeyring) {}

  private async load(): Promise<FileShape> {
    if (this.file) return this.file;
    if (existsSync(this.path)) {
      const parsed = JSON.parse(await readFile(this.path, 'utf8')) as FileShape;
      if (parsed?.version !== 1 || typeof parsed.secrets !== 'object') throw new Error(`无法识别的密钥文件格式：${this.path}`);
      this.file = parsed;
    }
    return this.file ?? { version: 1, keyring: undefined as unknown as KeyringKind, secrets: {} };
  }

  /** The keyring in use (recorded in the file, or the best one here for a new store). */
  async keyringLabel(): Promise<string> { return (await this.unlockKeyring()).label; }

  private async unlockKeyring(): Promise<Keyring> {
    if (this.keyring) return this.keyring;
    const file = await this.load();
    this.keyring = await this.pick(file.keyring, this.paths, this.runner);
    return this.keyring;
  }

  private async masterKey(create: boolean): Promise<Buffer | undefined> {
    if (this.key) return this.key;
    const keyring = await this.unlockKeyring();
    let key = await keyring.load();
    if (!key && create) { key = randomBytes(32); await keyring.save(key); }
    if (key && key.length !== 32) throw new Error(`${keyring.label} 中的主密钥长度不对`);
    this.key = key;
    return key;
  }

  async list(): Promise<SecretInfo[]> {
    const file = await this.load();
    return Object.entries(file.secrets).sort(([a], [b]) => a.localeCompare(b))
      .map(([name, s]) => ({ name, updatedAt: s.updatedAt, ...(s.note ? { note: s.note } : {}) }));
  }

  async has(name: string) { return Object.hasOwn((await this.load()).secrets, name); }

  async set(name: string, value: string, note?: string): Promise<void> {
    if (!validName(name)) throw new Error(`名称只能用大写字母、数字和下划线，且不能以数字开头：${name}`);
    if (!value) throw new Error('值不能为空');
    const key = (await this.masterKey(true))!;
    const file = await this.load();
    const now = new Date().toISOString();
    const old = file.secrets[name];
    const keep = note ?? old?.note;
    const next: FileShape = { version: 1, keyring: (await this.unlockKeyring()).kind,
      secrets: { ...file.secrets, [name]: { ...seal(key, name, value), ...(keep ? { note: keep } : {}), createdAt: old?.createdAt ?? now, updatedAt: now } } };
    await writePrivate(this.path, JSON.stringify(next, null, 2) + '\n');
    this.file = next;
  }

  async remove(name: string): Promise<boolean> {
    const file = await this.load();
    if (!Object.hasOwn(file.secrets, name)) return false;
    const { [name]: _, ...rest } = file.secrets;
    const next: FileShape = { ...file, secrets: rest };
    await writePrivate(this.path, JSON.stringify(next, null, 2) + '\n');
    this.file = next;
    return true;
  }

  /** Decrypts the named secrets. Unknown names are left out. */
  async reveal(names: string[]): Promise<Map<string, string>> {
    const file = await this.load();
    const wanted = names.filter(n => Object.hasOwn(file.secrets, n));
    const out = new Map<string, string>();
    if (!wanted.length) return out;
    const key = await this.masterKey(false);
    if (!key) throw new Error('找不到主密钥：系统钥匙串里没有 sydney-kit 的主密钥，已保存的密钥无法解密，请重新设置');
    for (const name of wanted) out.set(name, unseal(key, name, file.secrets[name]));
    return out;
  }
}
