/**
 * What the platform is told about one token issuer. Everything a token is checked against comes
 * from here, written by an administrator: the accepted algorithms, the audiences, where the keys
 * are. Nothing of the kind is ever taken from a token.
 */
import { AUTH_LEVELS, JOSE_ALGORITHMS, type AuthLevel, type JoseAlgorithm, type JsonObject } from '@ameen/kernel';
import { invalid } from './common.js';
import { isObject } from './strict-json.js';

/** Who a token of this issuer stands for. */
export const SUBJECT_KINDS = Object.freeze(['staff', 'customer', 'external_agent', 'service'] as const);
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

export interface IssuerConfig {
  /** Compared exactly with the token's `iss`. */
  readonly issuer: string;
  /** The token's `aud` must contain one of these. */
  readonly audiences: readonly string[];
  /** The only signature algorithms accepted from this issuer. Asymmetric only. */
  readonly algorithms: readonly JoseAlgorithm[];
  /** Where the issuer publishes its keys (`https`). Exactly one of `jwksUri` and `jwks`. */
  readonly jwksUri?: string;
  /** The issuer's public keys, given directly. Needs no network. */
  readonly jwks?: { readonly keys: readonly JsonObject[] };
  readonly subjectKind: SubjectKind;
  /** How strongly a token of this issuer identifies its subject. Default `authenticated`. */
  readonly authLevel?: AuthLevel;
  /** Values of the token's `acr` that mean a step-up was done. */
  readonly stepUpAcr?: readonly string[];
  /** Seconds of clock difference tolerated in `exp`, `nbf` and `iat`. 0 to 300, default 60. */
  readonly clockSkewSeconds?: number;
  /** The oldest token accepted, by `iat`, whatever its `exp`. Default 86400. */
  readonly maxTokenAgeSeconds?: number;
  /** When set, the token's `azp`, if it has one, must be one of these. */
  readonly authorizedParties?: readonly string[];
  /** The claim that lists role names at the issuer. Only names in `roleMap` count. */
  readonly roleClaim?: string;
  /** From a role name at the issuer to a role of the platform. */
  readonly roleMap?: Readonly<Record<string, string>>;
  /** The claim that lists what groups the subject belongs to at the issuer. Only names in `labelMap` count. */
  readonly labelClaim?: string;
  /** From a group's name at the issuer to a label of documents: whoever has the label may be told what they hold. */
  readonly labelMap?: Readonly<Record<string, string>>;
  /** The claim that holds scopes, as a space-separated text or a list. Default `scope`. */
  readonly scopeClaim?: string;
  /**
   * The claim that names the tenant. For a tenant's own issuer it must, when present, equal that
   * tenant. For a platform issuer it is how the tenant of a token is found.
   */
  readonly tenantClaim?: string;
  /** How staff of this issuer sign in to the console, or its customers for a channel without a sign-in of its own: the authorization code flow with PKCE, as a public client. */
  readonly signIn?: IssuerSignIn;
}

export interface IssuerSignIn {
  /** Must be one of `audiences`: the identity token is what the platform checks. */
  readonly clientId: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  /** Default `openid`. */
  readonly scope?: string;
  /** For an issuer of the platform: the request parameter that tells it which tenant the sign-in is for. */
  readonly tenantParameter?: string;
}

const KEYS = ['issuer', 'audiences', 'algorithms', 'jwksUri', 'jwks', 'subjectKind', 'authLevel', 'stepUpAcr', 'clockSkewSeconds', 'maxTokenAgeSeconds', 'authorizedParties', 'roleClaim', 'roleMap', 'labelClaim', 'labelMap', 'scopeClaim', 'tenantClaim', 'signIn'];
const SIGN_IN_KEYS = ['clientId', 'authorizationEndpoint', 'tokenEndpoint', 'scope', 'tenantParameter'];
const CLAIM_NAME = /^[A-Za-z0-9_.:/-]{1,128}$/;
const ROLE_NAME = /^[a-z][a-z0-9_]{0,31}(:[a-z][a-z0-9_]{0,31})?$/;
/** As the labels of documents are written. `public` is what everybody has, so nobody is given it. */
const LABEL_NAME = /^(?!public$)[a-z][a-z0-9_-]{0,31}$/;
const MAX_INLINE_KEYS = 16;
export const MAX_SKEW_SECONDS = 300;

const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && value.isWellFormed();

function textList(value: unknown, label: string, min: number, max: number): string[] {
  if (!Array.isArray(value) || value.length < min || value.length > max || !value.every((item) => isText(item, 512))) throw invalid(`${label} must list ${min} to ${max} texts`);
  return [...new Set(value as string[])];
}

function whole(value: unknown, label: string, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) throw invalid(`${label} must be a whole number from ${min} to ${max}`);
  return value as number;
}

/** `https` only, no credentials, no fragment. Whether the host may be reached is the fetcher's business. */
export function checkKeysUri(value: unknown): string {
  let url: URL | undefined;
  try {
    url = isText(value, 2048) ? new URL(value) : undefined;
  } catch {
    url = undefined;
  }
  if (!url || url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hash !== '') throw invalid('jwksUri must be an https address without credentials');
  return url.href;
}

function checkAlgorithms(value: unknown): JoseAlgorithm[] {
  const names = textList(value, 'algorithms', 1, 8);
  for (const name of names) {
    // `none` and every symmetric name fail here: only what the registry verifies with a public key is listed.
    if (!Object.hasOwn(JOSE_ALGORITHMS, name)) throw invalid(`algorithm ${JSON.stringify(name.slice(0, 16))} is not accepted; the choices are ${Object.keys(JOSE_ALGORITHMS).join(', ')}`);
  }
  return names as JoseAlgorithm[];
}

function checkInlineKeys(value: unknown): { keys: JsonObject[] } {
  const keys = isObject(value) ? value['keys'] : undefined;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_INLINE_KEYS || !keys.every(isObject)) throw invalid(`jwks must hold 1 to ${MAX_INLINE_KEYS} keys`);
  for (const key of keys as Record<string, unknown>[]) {
    if (!isText(key['kid'], 256)) throw invalid('every key in jwks needs a kid');
    if (['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'].some((member) => member in key)) throw invalid('jwks holds private or symmetric key material');
  }
  return { keys: JSON.parse(JSON.stringify(keys)) as JsonObject[] };
}

function checkMap(name: 'roleMap' | 'labelMap', value: unknown): Record<string, string> {
  if (!isObject(value) || Object.keys(value).length > 64) throw invalid(`${name} must map up to 64 names`);
  const map: Record<string, string> = {};
  for (const [from, to] of Object.entries(value)) {
    if (!isText(from, 256) || typeof to !== 'string' || !(name === 'roleMap' ? ROLE_NAME : LABEL_NAME).test(to)) throw invalid(name === 'roleMap' ? 'roleMap must map issuer role names to platform role names' : 'labelMap must map names at the issuer to labels of documents');
    map[from] = to;
  }
  return map;
}

function optionalParts(input: Record<string, unknown>): Partial<IssuerConfig> {
  const claim = (name: 'roleClaim' | 'labelClaim' | 'scopeClaim' | 'tenantClaim'): Partial<IssuerConfig> => {
    const value = input[name];
    if (value === undefined) return {};
    if (typeof value !== 'string' || !CLAIM_NAME.test(value)) throw invalid(`${name} must be a claim name`);
    return { [name]: value };
  };
  const level = input['authLevel'];
  if (level !== undefined && (!AUTH_LEVELS.includes(level as AuthLevel) || level === 'anonymous')) throw invalid('authLevel must be identified, authenticated or step_up');
  return {
    ...(level === undefined ? {} : { authLevel: level as AuthLevel }),
    ...(input['stepUpAcr'] === undefined ? {} : { stepUpAcr: textList(input['stepUpAcr'], 'stepUpAcr', 1, 16) }),
    ...(input['clockSkewSeconds'] === undefined ? {} : { clockSkewSeconds: whole(input['clockSkewSeconds'], 'clockSkewSeconds', 0, MAX_SKEW_SECONDS) }),
    ...(input['maxTokenAgeSeconds'] === undefined ? {} : { maxTokenAgeSeconds: whole(input['maxTokenAgeSeconds'], 'maxTokenAgeSeconds', 60, 31 * 86_400) }),
    ...(input['authorizedParties'] === undefined ? {} : { authorizedParties: textList(input['authorizedParties'], 'authorizedParties', 1, 16) }),
    ...(input['roleMap'] === undefined ? {} : { roleMap: checkMap('roleMap', input['roleMap']) }),
    ...(input['labelMap'] === undefined ? {} : { labelMap: checkMap('labelMap', input['labelMap']) }),
    ...claim('roleClaim'),
    ...claim('labelClaim'),
    ...claim('scopeClaim'),
    ...claim('tenantClaim'),
  };
}

/** `https`, or `http` to this machine for a development set-up: that never leaves it. */
function checkEndpoint(value: unknown, label: string): string {
  const url = isText(value, 2048) && URL.canParse(value) ? new URL(value) : undefined;
  const local = url?.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname.endsWith('.localhost'));
  if (!url || (url.protocol !== 'https:' && !local) || url.username !== '' || url.password !== '' || url.hash !== '') throw invalid(`${label} must be an https address without credentials`);
  return url.href;
}

function checkSignIn(value: unknown, subjectKind: unknown, audiences: readonly string[]): IssuerSignIn {
  if (!isObject(value) || Object.keys(value).some((key) => !SIGN_IN_KEYS.includes(key))) throw invalid('signIn holds clientId, authorizationEndpoint, tokenEndpoint, scope and tenantParameter');
  if (subjectKind !== 'staff' && subjectKind !== 'customer') throw invalid('only staff and customers sign in with a browser');
  const { clientId, scope, tenantParameter } = value;
  if (!isText(clientId, 512) || !audiences.includes(clientId)) throw invalid('signIn.clientId must be one of the audiences');
  if (scope !== undefined && (!isText(scope, 512) || !/^[\x21\x23-\x5b\x5d-\x7e]+( [\x21\x23-\x5b\x5d-\x7e]+)*$/.test(scope))) throw invalid('signIn.scope must be scope names with a space between them');
  if (tenantParameter !== undefined && (typeof tenantParameter !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(tenantParameter))) throw invalid('signIn.tenantParameter must be the name of a request parameter');
  return {
    clientId, authorizationEndpoint: checkEndpoint(value['authorizationEndpoint'], 'signIn.authorizationEndpoint'), tokenEndpoint: checkEndpoint(value['tokenEndpoint'], 'signIn.tokenEndpoint'),
    ...(scope === undefined ? {} : { scope }), ...(tenantParameter === undefined ? {} : { tenantParameter }),
  };
}

/** The configuration, checked whole; `validation_failed` for anything unknown, missing or out of range. */
export function checkIssuerConfig(input: unknown): IssuerConfig {
  if (!isObject(input)) throw invalid('an issuer configuration must be an object');
  for (const key of Object.keys(input)) if (!KEYS.includes(key)) throw invalid(`unknown issuer setting: ${JSON.stringify(key.slice(0, 32))}`);
  if (!isText(input['issuer'], 512)) throw invalid('issuer must be a text of 1 to 512 characters');
  if (!SUBJECT_KINDS.includes(input['subjectKind'] as SubjectKind)) throw invalid(`subjectKind must be one of ${SUBJECT_KINDS.join(', ')}`);
  if ((input['jwksUri'] === undefined) === (input['jwks'] === undefined)) throw invalid('exactly one of jwksUri and jwks is required');
  const audiences = textList(input['audiences'], 'audiences', 1, 16);
  return Object.freeze({
    issuer: input['issuer'],
    audiences,
    algorithms: checkAlgorithms(input['algorithms']),
    ...(input['jwksUri'] === undefined ? { jwks: checkInlineKeys(input['jwks']) } : { jwksUri: checkKeysUri(input['jwksUri']) }),
    subjectKind: input['subjectKind'] as SubjectKind,
    ...optionalParts(input),
    ...(input['signIn'] === undefined ? {} : { signIn: checkSignIn(input['signIn'], input['subjectKind'], audiences) }),
  });
}
