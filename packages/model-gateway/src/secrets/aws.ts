/** AWS Secrets Manager: `aws-sm:<name>` or, for one field of a JSON secret, `aws-sm:<name>#<field>`. */
import { ErrorCodes, SecretValue, type SecretRef } from '@ameen/kernel';
import { fail, objectOf, textOf } from '../common.js';
import type { Destination } from '../outbound/guard.js';
import { signedHeaders, type AwsCredentials } from './sigv4.js';
import { SignIn, createAsk, expiry, missing, secretText, type AskStore, type LocalSecrets, type RemoteOptions, type SecretAdapter, type Token } from './types.js';

export type AwsSignIn =
  | { readonly kind: 'static'; readonly accessKeyIdRef: SecretRef; readonly secretAccessKeyRef: SecretRef; readonly sessionTokenRef?: SecretRef }
  /** The address an orchestrator gives a container for its role. `tokenRef` where it asks for one. */
  | { readonly kind: 'container'; readonly url: string; readonly tokenRef?: SecretRef }
  /** The role of the machine, over the second version of its metadata service. */
  | { readonly kind: 'instance' };

export interface AwsSecretsManagerOptions extends RemoteOptions {
  readonly region: string;
  /** For a private endpoint. */
  readonly endpoint?: string;
  readonly signIn: AwsSignIn;
}

/** Plain http only to where a machine or an orchestrator hands out credentials: this machine, or the link it is on. */
const NEARBY = /^http:\/\/(169\.254\.\d{1,3}\.\d{1,3}|127\.0\.0\.1|localhost|\[::1\]|\[fd00:ec2::23\])(:\d+)?\//;
const METADATA = 'http://169.254.169.254';
/** Kept for this long when the credentials do not say when they end. */
const STATIC_SECONDS = 300;

function credentialsOf(options: AwsSecretsManagerOptions, text: Readonly<Record<string, unknown>>): Token<AwsCredentials> {
  const until = Date.parse(textOf(text['Expiration']));
  const value = { accessKeyId: secretText(text['AccessKeyId']).reveal(), secretAccessKey: secretText(text['SecretAccessKey']), sessionToken: secretText(text['Token']) };
  return { value, expiresAt: expiry(options.clock, (until - options.clock.now()) / 1000) };
}

function signInOf(options: AwsSecretsManagerOptions, ask: AskStore): (local: LocalSecrets) => Promise<Token<AwsCredentials>> {
  const { signIn, clock } = options;
  if (signIn.kind === 'static') {
    return async (local) => ({
      value: {
        accessKeyId: (await local(signIn.accessKeyIdRef)).reveal(),
        secretAccessKey: await local(signIn.secretAccessKeyRef),
        ...(signIn.sessionTokenRef === undefined ? {} : { sessionToken: await local(signIn.sessionTokenRef) }),
      },
      expiresAt: expiry(clock, STATIC_SECONDS),
    });
  }
  if (signIn.kind === 'container') {
    return async (local) => credentialsOf(options, (await ask({ url: signIn.url, ...(signIn.tokenRef === undefined ? {} : { credentials: { authorization: await local(signIn.tokenRef) } }) })).body);
  }
  return async () => {
    const session = await ask({ url: `${METADATA}/latest/api/token`, method: 'PUT', headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '300' } });
    const credentials = { 'x-aws-ec2-metadata-token': secretText(session.text) };
    const roles = `${METADATA}/latest/meta-data/iam/security-credentials/`;
    const role = (await ask({ url: roles, credentials })).text.trim();
    if (!/^[A-Za-z0-9+=,.@_-]{1,128}$/.test(role)) throw missing('secret_store_failed');
    return credentialsOf(options, (await ask({ url: `${roles}${role}`, credentials })).body);
  };
}

function fieldOf(text: string, field: string): SecretValue {
  let fields: Readonly<Record<string, unknown>>;
  try {
    fields = objectOf(JSON.parse(text));
  } catch {
    throw missing('secret_field_not_found');
  }
  if (!Object.hasOwn(fields, field)) throw missing('secret_field_not_found');
  return secretText(fields[field]);
}

export function awsSecretsManagerSecrets(options: AwsSecretsManagerOptions): SecretAdapter {
  const { region, clock, signIn } = options;
  if (!/^[a-z0-9-]{1,40}$/.test(region)) throw fail(ErrorCodes.VALIDATION_FAILED, 'invalid_region');
  if (signIn.kind === 'container' && !signIn.url.startsWith('https://') && !NEARBY.test(signIn.url)) throw fail(ErrorCodes.VALIDATION_FAILED, 'invalid_sign_in_address');
  const endpoint = (options.endpoint ?? `https://secretsmanager.${region}.amazonaws.com`).replace(/\/+$/, '');
  const metadata: Destination[] = signIn.kind === 'static' ? [] : [{ url: signIn.kind === 'instance' ? METADATA : new URL(signIn.url).origin, allowHttp: true, allowMetadata: true }];
  const ask = createAsk(options, [{ url: endpoint }, ...metadata]);
  const keys = new SignIn(clock, signInOf(options, ask));
  return {
    scheme: 'aws-sm',
    local: false,
    async read(locator, local) {
      const match = /^([A-Za-z0-9/_+=.@:-]{1,512}?)(?:#([A-Za-z0-9_.-]{1,128}))?$/.exec(locator);
      if (!match) throw missing('secret_reference_refused');
      return keys.with(local, async (credentials) => {
        const body = JSON.stringify({ SecretId: match[1] });
        const headers = { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'secretsmanager.GetSecretValue' };
        const signed = signedHeaders({ method: 'POST', url: `${endpoint}/`, headers, body, region, service: 'secretsmanager', credentials, nowMs: clock.now() });
        const signedValues = Object.fromEntries(Object.entries(signed).map(([name, value]) => [name, new SecretValue(value)]));
        const { body: answer } = await ask({ url: `${endpoint}/`, method: 'POST', headers, credentials: signedValues, body });
        const text = typeof answer['SecretString'] === 'string' ? answer['SecretString'] : Buffer.from(textOf(answer['SecretBinary']), 'base64').toString('utf8');
        return match[2] === undefined ? secretText(text) : fieldOf(text, match[2]);
      });
    },
  };
}
