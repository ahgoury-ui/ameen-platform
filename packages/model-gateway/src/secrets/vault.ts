/** HashiCorp Vault and compatible servers, KV version 2: `vault:<mount>/<path>#<field>`. */
import { SecretValue, type SecretRef } from '@ameen/kernel';
import { objectOf } from '../common.js';
import { SignIn, createAsk, expiry, missing, secretText, type RemoteOptions, type SecretAdapter } from './types.js';

export interface VaultOptions extends RemoteOptions {
  readonly url: string;
  /** Plain http, for a server on the same machine. */
  readonly allowHttp?: boolean;
  readonly namespace?: string;
  readonly signIn:
    | { readonly kind: 'token'; readonly tokenRef: SecretRef }
    | { readonly kind: 'approle'; readonly roleId: string; readonly secretIdRef: SecretRef; readonly mount?: string };
}

/** A token that is given and not obtained is read again after this time, so that a new one is noticed. */
const TOKEN_SECONDS = 300;

export function vaultSecrets(options: VaultOptions): SecretAdapter {
  const { signIn, clock } = options;
  const url = options.url.replace(/\/+$/, '');
  const ask = createAsk(options, [{ url, ...(options.allowHttp ? { allowHttp: true } : {}) }]);
  const headers = options.namespace === undefined ? {} : { 'x-vault-namespace': options.namespace };
  const tokens = new SignIn<SecretValue>(clock, async (local) => {
    if (signIn.kind === 'token') return { value: await local(signIn.tokenRef), expiresAt: expiry(clock, TOKEN_SECONDS) };
    const login = { role_id: signIn.roleId, secret_id: (await local(signIn.secretIdRef)).reveal() };
    const { body } = await ask({ url: `${url}/v1/auth/${encodeURIComponent(signIn.mount ?? 'approle')}/login`, method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(login) });
    const auth = objectOf(body['auth']);
    return { value: secretText(auth['client_token']), expiresAt: expiry(clock, auth['lease_duration']) };
  });
  return {
    scheme: 'vault',
    local: false,
    async read(locator, local) {
      const match = /^([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)#([A-Za-z0-9_.-]{1,128})$/.exec(locator);
      if (!match || (match[2] as string).split('/').some((part) => /^\.+$/.test(part))) throw missing('secret_reference_refused');
      return tokens.with(local, async (token) => {
        const { body } = await ask({ url: `${url}/v1/${match[1]}/data/${match[2]}`, headers, credentials: { 'x-vault-token': token } });
        const fields = objectOf(objectOf(body['data'])['data']);
        return secretText(Object.hasOwn(fields, match[3] as string) ? fields[match[3] as string] : undefined);
      });
    },
  };
}
