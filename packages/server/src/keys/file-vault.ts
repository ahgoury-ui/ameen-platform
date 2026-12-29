/**
 * The wrapping keys of tenants as files in one directory: `<tenant>.<version>.key`, each sealed
 * under the wrapping key of the deployment. The directory is the place that decides whether an
 * erased tenant stays erased: it lies apart from the database and is not in the database's backups.
 */
import { link, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorCodes, PlatformError, cryptoRegistry, isPlatformError, keepKey, takeKey, type AeadKey, type KeptKey, type KeyVault, type TenantId } from '@ameen/kernel';

export interface FileVaultOptions {
  readonly directory: string;
  /** The first seals new files; the others open older ones. None: the files hold the keys as they are, which production refuses. */
  readonly wrapping: readonly AeadKey[];
  /** Files that hold a key as it is, from a time without a wrapping key, are taken and sealed. Otherwise such a file is refused where there is a wrapping key. */
  readonly adoptUnsealed?: boolean;
}

const ALG = 'aes-256-gcm';
const NAME = /^([a-z0-9][a-z0-9-]{0,62})\.([1-9]\d{0,8})\.key$/;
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

export function fileKeyVault({ directory, wrapping, adoptUnsealed = false }: FileVaultOptions): KeyVault {
  const fileOf = (tenant: string, version: number): string => join(directory, `${tenant}.${version}.key`);
  const content = (tenant: string, version: number, key: Uint8Array): string => JSON.stringify(keepKey(wrapping, tenant, version, key));
  const names = async (tenant: string): Promise<readonly number[]> => {
    const found = await readdir(directory).catch((error: unknown) => (codeOf(error) === 'ENOENT' ? [] : Promise.reject(away(codeOf(error)))));
    return found.map((name) => NAME.exec(name)).filter((match) => match?.[1] === tenant).map((match) => Number(match?.[2])).sort((a, b) => a - b);
  };
  /** A file sealed under an earlier wrapping key is sealed again under the first, when it is next read. */
  const renew = async (tenant: string, version: number, key: Uint8Array): Promise<void> => {
    const working = `${fileOf(tenant, version)}.${cryptoRegistry.randomToken(8)}.tmp`;
    await writeFile(working, content(tenant, version, key), { mode: 0o600, flag: 'wx' });
    await rename(working, fileOf(tenant, version)).catch(() => unlink(working).catch(() => undefined));
  };
  const open = async (tenant: string, version: number): Promise<Uint8Array | undefined> => {
    let file: KeptKey;
    try {
      file = JSON.parse(await readFile(fileOf(tenant, version), 'utf8')) as KeptKey;
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return undefined;
      throw error instanceof SyntaxError ? new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'key service: a key file is not whole') : away(codeOf(error));
    }
    const { key, renew: due } = takeKey(wrapping, tenant, version, file, { adoptUnsealed });
    if (due) await renew(tenant, version, key).catch(() => undefined);
    return key;
  };
  return {
    async read(tenantId) {
      const found = await Promise.all((await names(tenantId)).map(async (version) => ({ version, key: await open(tenantId, version) })));
      return found.filter((one): one is { version: number; key: Uint8Array } => one.key !== undefined);
    },
    async add(tenantId: TenantId, version, key) {
      await mkdir(directory, { recursive: true, mode: 0o700 }).catch((error: unknown) => Promise.reject(away(codeOf(error))));
      const [file, working] = [fileOf(tenantId, version), `${fileOf(tenantId, version)}.${cryptoRegistry.randomToken(8)}.tmp`];
      try {
        // Whole before it has its name, and never over another: a node that was first keeps its key.
        await writeFile(working, content(tenantId, version, key), { mode: 0o600, flag: 'wx' });
        await link(working, file).catch((error: unknown) => (codeOf(error) === 'EEXIST' ? undefined : Promise.reject(error)));
      } catch (error) {
        throw isPlatformError(error) ? error : away(codeOf(error));
      } finally {
        await unlink(working).catch(() => undefined);
      }
      const kept = await open(tenantId, version);
      if (!kept) throw away('gone');
      return kept;
    },
    async remove(tenantId) {
      for (const version of await names(tenantId)) await unlink(fileOf(tenantId, version)).catch((error: unknown) => (codeOf(error) === 'ENOENT' ? undefined : Promise.reject(away(codeOf(error)))));
      if ((await names(tenantId)).length > 0) throw away('left');
    },
  };
}
