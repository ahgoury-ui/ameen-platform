/**
 * The operator's settings file: what a deployment decides that is too large for environment
 * variables. Where requests may go, which secret stores there are, who may sign in as staff of the
 * platform. No tenant can change any of it. Secrets appear in it as references only.
 */
import type { AllowEntry, TokenService } from '@ameen/action-gateway';
import { ErrorCodes, PlatformError, isSecretRef } from '@ameen/kernel';
import { DEFAULT_KNOWLEDGE_LIMITS, PICTURE_LANGUAGES, type KnowledgeLimits, type Nearness, type PictureLanguage } from '@ameen/knowledge';
import { PROVIDER_API } from './whatsapp/settings.js';
import { DEFAULT_READING, type ReadingSettings } from './reader/index.js';
import { readSignUp, type TrialsSetting } from './trials/settings.js';
import { readSpeechProviders, type SpeechProvider } from './voice/providers.js';

/** A remote secret store, by its scheme, with the settings of its adapter. */
export interface SecretStoreSetting {
  readonly scheme: string;
  readonly settings: Readonly<Record<string, unknown>>;
}

/** Whether pictures and scanned pages are read, and in which languages. */
export interface PictureSettings {
  readonly languages: readonly PictureLanguage[];
  /** Where the files are that they are read with. */
  readonly models: string;
  readonly limits: Partial<Pick<ReadingSettings, 'timeoutMs' | 'memoryMb'>>;
}

export interface OperatorSettings {
  /** Private or plain origins that connectors and key sets may reach, optionally for some tenants only. */
  readonly outbound: readonly AllowEntry[];
  readonly tokenServices: Readonly<Record<string, TokenService>>;
  readonly secretStores: readonly SecretStoreSetting[];
  /** What a tenant may name in each secret store: `{ "vault": "kv/tenants/{tenant}/" }`. */
  readonly tenantSecretPrefixes: Readonly<Record<string, string>>;
  readonly platformIssuers: readonly unknown[];
  readonly reservedHosts: readonly string[];
  /** The host name of the operator's own console. Reserved like the others. Without one, there is none. */
  readonly consoleHost?: string;
  /** Trials that somebody makes by signing up. Without it there are none; with it two people still have to open it. */
  readonly signUp?: TrialsSetting;
  /** References to the secrets mixed into the hashes of API keys, newest first. An old one stays until no key made with it is in use. */
  readonly apiKeyPeppers: readonly string[];
  /** Purposes a customer must have agreed to before an action that is not public runs for them. */
  readonly requiredConsent: readonly string[];
  /** Where the provider of WhatsApp is reached, with the version of its interface. Another address is for a simulator. */
  readonly whatsappApi: string;
  /** Who can hear and speak for customers who talk. A tenant chooses one by its name. None by default. */
  readonly speech: readonly SpeechProvider[];
  /** For how many months after its own an invoice is kept. Without it nothing removes one. */
  readonly invoicesKeptMonths?: number;
  /** How much knowledge one tenant may hold, what nearness is worth for each embedding model, and the private or plain origins whose pages may be read as documents: never those of `outbound`. `addresses`: whether web addresses are read as documents at all; when nobody says, only where documents are read without a network. `reading`: how much one document may cost to read. `pictures`: absent, no picture is read. */
  readonly knowledge: { readonly addresses: boolean; readonly outbound: readonly AllowEntry[]; readonly limits: Partial<KnowledgeLimits>; readonly nearness: Readonly<Record<string, Nearness>>; readonly reading: Partial<ReadingSettings>; readonly pictures?: PictureSettings };
}

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 2048;
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 256 && value.every(isText);

function invalid(at: string, expected: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, `operator settings: ${at} ${expected}`);
}

function only(value: unknown, at: string, keys: readonly string[]): Plain {
  if (!isPlain(value)) throw invalid(at, 'must be an object');
  const unknown = Object.keys(value).find((key) => !keys.includes(key));
  if (unknown !== undefined) throw invalid(at, `has the unknown setting ${JSON.stringify(unknown.slice(0, 40))}`);
  return value;
}

function readAllow(value: unknown, at: string): readonly AllowEntry[] {
  if (!Array.isArray(value)) throw invalid(at, 'must be a list');
  return value.map((item, index) => {
    const entry = only(item, `${at}[${index}]`, ['origin', 'tenants']);
    if (!isText(entry['origin']) || (entry['tenants'] !== undefined && !isTexts(entry['tenants']))) throw invalid(`${at}[${index}]`, 'must have an origin and may list tenants');
    return { origin: entry['origin'], ...(entry['tenants'] === undefined ? {} : { tenants: entry['tenants'] as string[] }) };
  });
}

function readService(value: unknown, at: string, schemes: readonly string[]): TokenService {
  const entry = only(value, at, ['tokenEndpoint', 'clientId', 'clientSecretRef', 'audiences', 'tenants', 'subjectTokenType']);
  const { tokenEndpoint, clientId, clientSecretRef, audiences, tenants, subjectTokenType } = entry;
  if (!isText(tokenEndpoint) || !URL.canParse(tokenEndpoint) || !isText(clientId) || !isTexts(audiences)) throw invalid(at, 'must have tokenEndpoint, clientId and audiences');
  if (clientSecretRef !== undefined && !isSecretRef(clientSecretRef, schemes)) throw invalid(`${at}.clientSecretRef`, 'must be a secret reference, never a secret');
  if ((tenants !== undefined && !isTexts(tenants)) || (subjectTokenType !== undefined && !isText(subjectTokenType))) throw invalid(at, 'has tenants or subjectTokenType in a wrong form');
  return entry as unknown as TokenService;
}

function readStores(value: unknown, schemes: readonly string[]): readonly SecretStoreSetting[] {
  return Object.entries(only(value, 'secretStores', ['azure-kv', 'aws-sm', 'gcp-sm', 'vault'])).map(([scheme, settings]) => {
    if (!isPlain(settings)) throw invalid(`secretStores.${scheme}`, 'must be an object');
    if (!schemes.includes(scheme)) throw invalid(`secretStores.${scheme}`, 'is not among the accepted secret schemes');
    return { scheme, settings };
  });
}

/** The least and the most of each: below the least nothing can be read, and above the most one document holds up the others again. */
const READING: Readonly<Record<keyof ReadingSettings, readonly [number, number]>> = { atOnce: [1, 32], timeoutMs: [1000, 300_000], memoryMb: [192, 8192] };

function readReading(value: unknown, at = 'knowledge.reading', names: readonly string[] = Object.keys(DEFAULT_READING)): Partial<ReadingSettings> {
  const wanted = only(value, at, names);
  for (const [name, [least, most]] of Object.entries(READING)) {
    const given = wanted[name];
    if (given !== undefined && (!Number.isSafeInteger(given) || (given as number) < least || (given as number) > most)) throw invalid(`${at}.${name}`, `must be a whole number from ${least} to ${most}`);
  }
  return wanted;
}

/** Off unless a language is named. Then the files must be named as well, which `npm run models:fetch` puts there. */
function readPictures(value: unknown): PictureSettings {
  const { languages = [], models = '', limits = {} } = only(value, 'knowledge.pictures', ['languages', 'models', 'limits']);
  if (!isTexts(languages) || new Set(languages).size !== languages.length || languages.some((one) => !(PICTURE_LANGUAGES as readonly string[]).includes(one))) throw invalid('knowledge.pictures.languages', `must list each of ${PICTURE_LANGUAGES.join(' and ')} at most once`);
  if (models !== '' && !isText(models)) throw invalid('knowledge.pictures.models', 'must be a directory');
  if (languages.length > 0 && models === '') throw invalid('knowledge.pictures.models', 'must name the directory of the files pictures are read with. npm run models:fetch gets them');
  return { languages: languages as PictureLanguage[], models, limits: readReading(limits, 'knowledge.pictures.limits', ['timeoutMs', 'memoryMb']) };
}

function readKnowledge(value: unknown, closedReader: boolean): OperatorSettings['knowledge'] {
  const { addresses = closedReader, outbound = [], limits = {}, nearness = {}, reading = {}, pictures } = only(value, 'knowledge', ['addresses', 'outbound', 'limits', 'nearness', 'reading', 'pictures']);
  if (typeof addresses !== 'boolean') throw invalid('knowledge.addresses', 'must be true or false');
  const wanted = only(limits, 'knowledge.limits', Object.keys(DEFAULT_KNOWLEDGE_LIMITS));
  if (Object.values(wanted).some((limit) => !Number.isSafeInteger(limit) || (limit as number) < 1)) throw invalid('knowledge.limits', 'must hold whole numbers above zero');
  if (!isPlain(nearness)) throw invalid('knowledge.nearness', 'must be an object');
  for (const [model, measure] of Object.entries(nearness)) {
    const { none, full } = only(measure, `knowledge.nearness.${model.slice(0, 40)}`, ['none', 'full']);
    if (typeof none !== 'number' || typeof full !== 'number' || !(none >= 0 && none < full && full <= 1)) throw invalid(`knowledge.nearness.${model.slice(0, 40)}`, 'must go from none to full, between 0 and 1');
  }
  return { addresses, outbound: readAllow(outbound, 'knowledge.outbound'), limits: wanted as Partial<KnowledgeLimits>, nearness: nearness as Record<string, Nearness>, reading: readReading(reading), ...(pictures === undefined ? {} : { pictures: readPictures(pictures) }) };
}

function readApi(value: unknown): string {
  const url = isText(value) && URL.canParse(value) ? new URL(value) : undefined;
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') throw invalid('whatsappApi', 'must be a web address with the version, without a query');
  return url.href.replace(/\/+$/, '');
}

/**
 * Reads the settings file's text. Unknown settings are refused, so that a misspelled one is noticed.
 * `closedReader`: documents are read where there is no network, so web addresses are read unless the file says no.
 */
export function parseOperatorSettings(text: string, schemes: readonly string[], closedReader = false): OperatorSettings {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw invalid('the file', 'is not JSON');
  }
  const root = only(value, 'the file', ['outbound', 'tokenServices', 'secretStores', 'tenantSecretPrefixes', 'platformIssuers', 'reservedHosts', 'consoleHost', 'apiKeyPeppers', 'requiredConsent', 'knowledge', 'whatsappApi', 'speech', 'invoicesKeptMonths', 'signUp']);
  const texts = (key: string): readonly string[] => {
    const list = root[key] ?? [];
    if (!isTexts(list)) throw invalid(key, 'must be a list of texts');
    return list;
  };
  const services = root['tokenServices'] ?? {};
  const prefixes = root['tenantSecretPrefixes'] ?? {};
  const issuers = root['platformIssuers'] ?? [];
  if (!isPlain(services)) throw invalid('tokenServices', 'must be an object');
  if (!isPlain(prefixes) || !Object.values(prefixes).every(isText)) throw invalid('tenantSecretPrefixes', 'must map schemes to prefixes');
  if (!Array.isArray(issuers)) throw invalid('platformIssuers', 'must be a list');
  const consoleHost = root['consoleHost'];
  if (consoleHost !== undefined && (!isText(consoleHost) || !/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(consoleHost))) throw invalid('consoleHost', 'must be a host name in lower case, without a port');
  const peppers = texts('apiKeyPeppers');
  if (peppers.length > 4 || peppers.some((ref) => !isSecretRef(ref, schemes))) throw invalid('apiKeyPeppers', 'must list up to 4 secret references, never a secret');
  const months = root['invoicesKeptMonths'];
  if (months !== undefined && !(Number.isSafeInteger(months) && (months as number) >= 12 && (months as number) <= 360)) throw invalid('invoicesKeptMonths', 'must be a whole number from 12 to 360');
  return Object.freeze({
    outbound: readAllow(root['outbound'] ?? [], 'outbound'),
    tokenServices: Object.fromEntries(Object.entries(services).map(([name, service]) => [name, readService(service, `tokenServices.${name}`, schemes)])),
    secretStores: readStores(root['secretStores'] ?? {}, schemes),
    tenantSecretPrefixes: prefixes as Record<string, string>,
    platformIssuers: issuers,
    reservedHosts: texts('reservedHosts'),
    ...(consoleHost === undefined ? {} : { consoleHost: consoleHost as string }),
    ...(root['signUp'] === undefined ? {} : { signUp: readSignUp(root['signUp'], { only, invalid, schemes, consoleHost: consoleHost as string | undefined }) }),
    apiKeyPeppers: peppers,
    requiredConsent: texts('requiredConsent'),
    whatsappApi: readApi(root['whatsappApi'] ?? PROVIDER_API),
    speech: readSpeechProviders(root['speech'] ?? {}, { only, invalid, schemes }),
    ...(months === undefined ? {} : { invoicesKeptMonths: months as number }),
    knowledge: readKnowledge(root['knowledge'] ?? {}, closedReader),
  });
}
