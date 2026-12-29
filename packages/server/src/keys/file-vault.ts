/**
 * The wrapping keys of tenants as files in one directory: `<tenant>.<version>.key`, each sealed
 * under the wrapping key of the deployment. The directory is the place that decides whether an
 * erased tenant stays erased: it lies apart from the database and is not in the database's backups.
 */
import * as realFiles from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorCodes, PlatformError, cryptoRegistry, isPlatformError, keepKey, takeKey, type AeadKey, type KeptKey, type KeyVault, type TenantId } from '@ameen/kernel';

export interface FileVaultOptions {
  readonly directory: string;
  /** The first seals new files; the others open older ones. None: the files hold the keys as they are, which production refuses. */
  readonly wrapping: readonly AeadKey[];
  /** Files that hold a key as it is, from a time without a wrapping key, are taken and sealed. Otherwise such a file is refused where there is a wrapping key. */
  readonly adoptUnsealed?: boolean;
  /** Told when a file could not be sealed again under the first wrapping key: it stays readable under the earlier one, which therefore cannot go yet. */
  readonly onError?: (error: unknown) => void;
  /** The file system, for tests that stop between two steps. */
  readonly files?: Files;
}

export type Files = Pick<typeof realFiles, 'link' | 'mkdir' | 'open' | 'readFile' | 'readdir' | 'rename' | 'stat' | 'unlink'>;

const ALG = 'aes-256-gcm';
const NAME = /^([a-z0-9][a-z0-9-]{0,62})\.([1-9]\d{0,8})\.key$/;
/** A file on its way to its name: it holds a key like the file it becomes, and is left behind by a node that stopped at that moment. */
const WORKING = /^([a-z0-9][a-z0-9-]{0,62})\.[1-9]\d{0,8}\.key\.[A-Za-z0-9_-]+\.tmp$/;
/** A lock older than this was left by a node that stopped while it held it. */
const STALE_LOCK_MS = 30_000;
const ENTRY = /^([a-z0-9][a-z0-9-]{0,31}):([A-Za-z0-9_-]{43})$/;
const away = (code: unknown): PlatformError => new PlatformError(ErrorCodes.UNAVAILABLE, `key service: the directory of the keys cannot be used (${typeof code === 'string' ? code : 'error'})`);
const codeOf = (error: unknown): unknown => (error as { readonly code?: unknown } | null)?.code;

/** The wrapping keys as `tools/make-wrapping-key.mjs` writes them: `name:key`, one or more, separated by commas or lines. */
export function parseWrappingKeys(text: string): readonly AeadKey[] {
  const entries = text.split(/[\s,]+/).filter((entry) => entry !== '');
  const keys = entries.map((entry) => ENTRY.exec(entry)).map((found) => found && cryptoRegistry.importSecretKey({ alg: ALG, kid: found[1] as string, bytes: new Uint8Array(Buffer.from(found[2] as string, 'base64url')) }));
  if (keys.length === 0 || keys.length > 8 || keys.some((key) => key === null) || new Set(keys.map((key) => key?.kid)).size !== keys.length) {
    throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, 'the wrapping key cannot be read: it must be one to eight entries name:key with different names, as tools/make-wrapping-key.mjs writes them');
  }
  return keys as AeadKey[];
}

/** The directory, with what every step on it needs. */
function diskOf(files: Files, directory: string) {
  const listed = async (): Promise<readonly string[]> => files.readdir(directory).catch((error: unknown) => (codeOf(error) === 'ENOENT' ? [] : Promise.reject(away(codeOf(error)))));
  /** On the disk before anything is built on it: the database commits what was sealed with this key, and a key that a power cut takes is a tenant lost. */
  const synced = async (path: string, flags: string, text?: string): Promise<void> => {
    const handle = await files.open(path, flags, 0o600);
    try {
      if (text !== undefined) await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
  };
  /** The entry of a new name is in the directory. Where a directory cannot be opened for that, the system keeps no such promise to break. */
  const directorySynced = (): Promise<void> => synced(directory, 'r').catch(() => undefined);
  /** One node at a time makes, seals again or removes the files of a tenant: a file that was removed is not put back by a node that read it a moment before. */
  const alone = async <T>(tenant: string, work: () => Promise<T>): Promise<T> => {
    const lock = join(directory, `${tenant}.lock`);
    for (let tries = 0; ; tries += 1) {
      try {
        await (await files.open(lock, 'wx', 0o600)).close();
        break;
      } catch (error) {
        // Another node holds it, or is taking it away at this moment.
        const held = codeOf(error) === 'EEXIST' || (codeOf(error) === 'EPERM' && tries < 20);
        if (!held || tries >= 400) throw away(codeOf(error) === 'EEXIST' ? 'busy' : codeOf(error));
        const since = (await files.stat(lock).catch(() => undefined))?.mtimeMs;
        if (since !== undefined && Date.now() - since > STALE_LOCK_MS) await files.unlink(lock).catch(() => undefined);
        else await new Promise((resolve) => setTimeout(resolve, 5 + (tries % 10) * 5));
      }
    }
    try {
      return await work();
    } finally {
      await files.unlink(lock).catch(() => undefined);
    }
  };
  /** Every file that holds a key of the tenant, those on their way to a name included, is deleted, or this fails. */
  const removeAll = async (tenant: string): Promise<void> => {
    const mine = async (): Promise<readonly string[]> => (await listed()).filter((name) => (NAME.exec(name) ?? WORKING.exec(name))?.[1] === tenant);
    if ((await mine()).length === 0) return;
    await alone(tenant, async () => {
      for (const name of await mine()) await files.unlink(join(directory, name)).catch((error: unknown) => (codeOf(error) === 'ENOENT' ? undefined : Promise.reject(away(codeOf(error)))));
      await directorySynced();
      if ((await mine()).length > 0) throw away('left');
    });
  };
  return { listed, synced, directorySynced, alone, removeAll };
}

export function fileKeyVault({ directory, wrapping, adoptUnsealed = false, onError = () => undefined, files = realFiles }: FileVaultOptions): KeyVault {
  const { listed, synced, directorySynced, alone, removeAll } = diskOf(files, directory);
  const fileOf = (tenant: string, version: number): string => join(directory, `${tenant}.${version}.key`);
  const content = (tenant: string, version: number, key: Uint8Array): string => JSON.stringify(keepKey(wrapping, tenant, version, key));
  const names = async (tenant: string): Promise<readonly number[]> =>
    (await listed()).map((name) => NAME.exec(name)).filter((match) => match?.[1] === tenant).map((match) => Number(match?.[2])).sort((a, b) => a - b);
  const textOf = (tenant: string, version: number): Promise<string | undefined> =>
    files.readFile(fileOf(tenant, version), 'utf8').catch((error: unknown) => (codeOf(error) === 'ENOENT' ? undefined : Promise.reject(away(codeOf(error)))));
  /** Whole and on the disk before it has its name. `over`: in the place of the file that is there; otherwise never over another. */
  const place = async (tenant: string, version: number, key: Uint8Array, over: boolean): Promise<void> => {
    const [file, working] = [fileOf(tenant, version), `${fileOf(tenant, version)}.${cryptoRegistry.randomToken(8)}.tmp`];
    try {
      await synced(working, 'wx', content(tenant, version, key));
      await (over ? files.rename(working, file) : files.link(working, file).catch((error: unknown) => (codeOf(error) === 'EEXIST' ? undefined : Promise.reject(error))));
      await directorySynced();
    } catch (error) {
      throw isPlatformError(error) ? error : away(codeOf(error));
    } finally {
      await files.unlink(working).catch(() => undefined);
    }
  };
  const open = async (tenant: string, version: number): Promise<Uint8Array | undefined> => {
    const text = await textOf(tenant, version);
    if (text === undefined) return undefined;
    let file: KeptKey;
    try {
      file = JSON.parse(text) as KeptKey;
    } catch {
      throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'key service: a key file is not whole');
    }
    const { key, renew } = takeKey(wrapping, tenant, version, file, { adoptUnsealed });
    // Sealed under an earlier wrapping key: sealed again under the first, if it is still the file that was read. A node that stops here leaves the earlier one.
    if (renew) await alone(tenant, async () => ((await textOf(tenant, version)) === text ? place(tenant, version, key, true) : undefined)).catch(onError);
    return key;
  };
  return {
    async read(tenantId) {
      const found = await Promise.all((await names(tenantId)).map(async (version) => ({ version, key: await open(tenantId, version) })));
      return found.filter((one): one is { version: number; key: Uint8Array } => one.key !== undefined);
    },
    async add(tenantId: TenantId, version, key) {
      await files.mkdir(directory, { recursive: true, mode: 0o700 }).catch((error: unknown) => Promise.reject(away(codeOf(error))));
      // A node that was first keeps its key.
      await alone(tenantId, () => place(tenantId, version, key, false));
      const kept = await open(tenantId, version);
      if (!kept) throw away('gone');
      return kept;
    },
    remove: removeAll,
  };
}
