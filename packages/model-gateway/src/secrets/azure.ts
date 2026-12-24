/** Azure Key Vault: `azure-kv:<vault>/<secret>[/<version>]`. */
import type { SecretRef } from '@ameen/kernel';
import { SecretValue } from '@ameen/kernel';
import { SignIn, createAsk, expiry, missing, secretText, type RemoteOptions, type SecretAdapter } from './types.js';

export interface AzureKeyVaultOptions extends RemoteOptions {
  /** The vaults that may be read, by name. */
  readonly vaults: readonly string[];
  /** `vault.azure.net` unless the deployment is in a separate cloud. */
  readonly domain?: string;
  readonly signIn:
    /** The identity of the machine. `clientId` picks one when it has several. */
    | { readonly kind: 'managed-identity'; readonly clientId?: string }
    /** A token of the orchestrator, exchanged for one of the directory. */
    | { readonly kind: 'workload-identity'; readonly clientId: string; readonly directoryId: string; readonly tokenRef: SecretRef; readonly authority?: string };
}

const METADATA = 'http://169.254.169.254';
const API_VERSION = '7.4';

export function azureKeyVaultSecrets(options: AzureKeyVaultOptions): SecretAdapter {
  const { signIn, clock, domain = 'vault.azure.net' } = options;
  const origins = new Map(options.vaults.map((name) => [name, `https://${name}.${domain}`]));
  const authority = signIn.kind === 'workload-identity' ? (signIn.authority ?? 'https://login.microsoftonline.com') : undefined;
  const ask = createAsk(options, [...[...origins.values()].map((url) => ({ url })), authority === undefined ? { url: METADATA, allowHttp: true, allowMetadata: true } : { url: authority }]);
  const tokens = new SignIn<SecretValue>(clock, async (local) => {
    if (signIn.kind === 'managed-identity') {
      const query = new URLSearchParams({ 'api-version': '2019-08-01', resource: `https://${domain}`, ...(signIn.clientId === undefined ? {} : { client_id: signIn.clientId }) });
      const { body } = await ask({ url: `${METADATA}/metadata/identity/oauth2/token?${query}`, headers: { metadata: 'true' } });
      return { value: secretText(body['access_token']), expiresAt: expiry(clock, body['expires_in']) };
    }
    const form = new URLSearchParams({
      grant_type: 'client_credentials', client_id: signIn.clientId, scope: `https://${domain}/.default`,
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: (await local(signIn.tokenRef)).reveal(),
    });
    const { body } = await ask({ url: `${authority}/${encodeURIComponent(signIn.directoryId)}/oauth2/v2.0/token`, method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() });
    return { value: secretText(body['access_token']), expiresAt: expiry(clock, body['expires_in']) };
  });
  return {
    scheme: 'azure-kv',
    local: false,
    async read(locator, local) {
      const match = /^([A-Za-z0-9-]{3,24})\/([A-Za-z0-9-]{1,127})(?:\/([A-Za-z0-9]{1,64}))?$/.exec(locator);
      const origin = match && origins.get(match[1] as string);
      if (!match || origin === undefined || origin === null) throw missing('secret_reference_refused');
      const url = `${origin}/secrets/${match[2]}${match[3] === undefined ? '' : `/${match[3]}`}?api-version=${API_VERSION}`;
      return tokens.with(local, async (token) => secretText((await ask({ url, credentials: { authorization: new SecretValue(`Bearer ${token.reveal()}`) } })).body['value']));
    },
  };
}
