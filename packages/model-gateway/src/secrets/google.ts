/** Google Secret Manager: `gcp-sm:<project>/<secret>[/<version>]`. */
import { SecretValue, type SecretRef } from '@ameen/kernel';
import { objectOf, textOf } from '../common.js';
import { SignIn, createAsk, expiry, missing, secretText, type RemoteOptions, type SecretAdapter } from './types.js';

export interface GoogleSecretManagerOptions extends RemoteOptions {
  /** The projects that may be read. */
  readonly projects: readonly string[];
  readonly signIn:
    /** The service account of the machine. */
    | { readonly kind: 'metadata' }
    /** A token of another identity provider, exchanged for one of Google's, and then, when named, for one of a service account. */
    | { readonly kind: 'workload-identity-federation'; readonly audience: string; readonly tokenRef: SecretRef; readonly serviceAccount?: string };
}

const METADATA = 'http://metadata.google.internal';
const STORE = 'https://secretmanager.googleapis.com';
const EXCHANGE = 'https://sts.googleapis.com';
const ACCOUNTS = 'https://iamcredentials.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const bearer = (token: SecretValue): Record<string, SecretValue> => ({ authorization: new SecretValue(`Bearer ${token.reveal()}`) });

export function googleSecretManagerSecrets(options: GoogleSecretManagerOptions): SecretAdapter {
  const { signIn, clock } = options;
  const projects = new Set(options.projects);
  const ask = createAsk(options, [{ url: STORE }, ...(signIn.kind === 'metadata' ? [{ url: METADATA, allowHttp: true, allowMetadata: true }] : [{ url: EXCHANGE }, { url: ACCOUNTS }])]);
  const tokens = new SignIn<SecretValue>(clock, async (local) => {
    if (signIn.kind === 'metadata') {
      const { body } = await ask({ url: `${METADATA}/computeMetadata/v1/instance/service-accounts/default/token`, headers: { 'metadata-flavor': 'Google' } });
      return { value: secretText(body['access_token']), expiresAt: expiry(clock, body['expires_in']) };
    }
    const exchange = { grantType: 'urn:ietf:params:oauth:grant-type:token-exchange', audience: signIn.audience, scope: SCOPE, requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token', subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt', subjectToken: (await local(signIn.tokenRef)).reveal() };
    const { body } = await ask({ url: `${EXCHANGE}/v1/token`, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(exchange) });
    const federated = { value: secretText(body['access_token']), expiresAt: expiry(clock, body['expires_in']) };
    if (signIn.serviceAccount === undefined) return federated;
    const url = `${ACCOUNTS}/v1/projects/-/serviceAccounts/${encodeURIComponent(signIn.serviceAccount)}:generateAccessToken`;
    const account = await ask({ url, method: 'POST', headers: { 'content-type': 'application/json' }, credentials: bearer(federated.value), body: JSON.stringify({ scope: [SCOPE] }) });
    const until = Date.parse(textOf(account.body['expireTime']));
    return { value: secretText(account.body['accessToken']), expiresAt: expiry(clock, (until - clock.now()) / 1000) };
  });
  return {
    scheme: 'gcp-sm',
    local: false,
    async read(locator, local) {
      const match = /^([a-z0-9-]{4,63})\/([A-Za-z0-9_-]{1,255})(?:\/(latest|[0-9]{1,18}))?$/.exec(locator);
      if (!match || !projects.has(match[1] as string)) throw missing('secret_reference_refused');
      const url = `${STORE}/v1/projects/${match[1]}/secrets/${match[2]}/versions/${match[3] ?? 'latest'}:access`;
      return tokens.with(local, async (token) => {
        const { body } = await ask({ url, credentials: bearer(token) });
        return secretText(Buffer.from(textOf(objectOf(body['payload'])['data']), 'base64').toString('utf8'));
      });
    },
  };
}
