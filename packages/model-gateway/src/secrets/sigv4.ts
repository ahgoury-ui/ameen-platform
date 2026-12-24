/** AWS Signature Version 4, over the kernel's hash and HMAC. */
import { cryptoRegistry, type CryptoRegistry, type SecretValue } from '@ameen/kernel';

export interface AwsCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: SecretValue;
  readonly sessionToken?: SecretValue;
}

export interface SigningInput {
  readonly method: string;
  readonly url: string;
  /** Every one of them is signed, with `host` and `x-amz-date`. Lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly region: string;
  readonly service: string;
  readonly credentials: AwsCredentials;
  readonly nowMs: number;
}

const bytesOf = (base64url: string): Buffer => Buffer.from(base64url, 'base64url');
const strict = (text: string): string => encodeURIComponent(text).replace(/[!'()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`);

/** The headers to add to a request: `x-amz-date`, `authorization`, and the session token when there is one. */
export function signedHeaders(input: SigningInput, crypto: CryptoRegistry = cryptoRegistry): Record<string, string> {
  const hex = (text: string): string => bytesOf(crypto.hash('sha-256', text).value).toString('hex');
  const hmac = (key: Uint8Array, text: string): Buffer => bytesOf(crypto.mac(crypto.importSecretKey({ alg: 'hmac-sha-256', bytes: key }), text).value);
  const { credentials, region, service } = input;
  const url = new URL(input.url);
  const time = new Date(input.nowMs).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const date = time.slice(0, 8);
  const session = credentials.sessionToken && { 'x-amz-security-token': credentials.sessionToken.reveal() };
  const headers: Record<string, string> = { ...input.headers, ...session, host: url.host, 'x-amz-date': time };
  const names = Object.keys(headers).sort();
  const query = [...url.searchParams].map(([name, value]) => `${strict(name)}=${strict(value)}`).sort().join('&');
  const canonical = [input.method, url.pathname, query, ...names.map((name) => `${name}:${(headers[name] as string).trim().replace(/ +/g, ' ')}`), '', names.join(';'), hex(input.body)].join('\n');
  const scope = `${date}/${region}/${service}/aws4_request`;
  const key = [date, region, service, 'aws4_request'].reduce<Uint8Array>(hmac, Buffer.from(`AWS4${credentials.secretAccessKey.reveal()}`, 'utf8'));
  const signature = hmac(key, ['AWS4-HMAC-SHA256', time, scope, hex(canonical)].join('\n')).toString('hex');
  return { 'x-amz-date': time, ...session, authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}
