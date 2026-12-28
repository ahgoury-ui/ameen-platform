/** Secrets on this machine: environment variables and files, such as those an orchestrator mounts. */
import { SecretValue } from '@ameen/kernel';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { missing, secretText, type SecretAdapter } from './types.js';

export function envSecrets(environment: Readonly<Record<string, string | undefined>>): SecretAdapter {
  return {
    scheme: 'env',
    local: true,
    async read(name) {
      if (!Object.hasOwn(environment, name)) throw missing('secret_not_found');
      return secretText(environment[name]);
    },
  };
}

const MAX_FILE_BYTES = 65_536;

/** Files below one directory. A link that leads out of it is refused; Kubernetes mounts links into a directory `..<time>` beside them. */
export function fileSecrets(options: { readonly directory: string }): SecretAdapter {
  return {
    scheme: 'file',
    local: true,
    async read(path) {
      try {
        const root = await realpath(options.directory);
        const file = await realpath(resolve(root, path));
        const inside = relative(root, file);
        if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw missing('secret_not_found');
        const { size } = await stat(file);
        if (size > MAX_FILE_BYTES) throw missing('secret_too_large');
        const text = (await readFile(file, 'utf8')).replace(/\r?\n$/, '');
        if (text === '') throw missing('secret_empty');
        return new SecretValue(text);
      } catch (error) {
        throw error instanceof Error && error.name === 'PlatformError' ? error : missing('secret_not_found');
      }
    },
  };
}
