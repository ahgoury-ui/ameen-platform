/**
 * Reads an OpenAPI 3 document, as JSON, into a list of operations. The document is somebody else's:
 * it is bounded before it is read, nothing it refers to outside itself is fetched, no pattern of
 * it is run, and its servers are shown to a person and never contacted because of it. An operation
 * that cannot be called safely as described is left out, with the reason.
 */
import { ErrorCodes, type JsonObject, type JsonValue } from '@ameen/kernel';
import { fail, isRecord } from '../common.js';
import { isHeaderName, setsMethod } from '../connectors/rest-request.js';
import { readJson } from '../json-text.js';
import { isForbiddenKey } from '../pointer.js';
import { Budget, flatten, resolve, shownText, type Flat, type ImportedField, type LeftOut } from './fields.js';
import { Names, takesKey, verbOf, wordsIn, type ImportedOperation, type ProposedAccess, type SkippedOperation } from './operations.js';

export const MAX_DOCUMENT_CHARS = 2_000_000;
const MAX_OPERATIONS = 300;
const MAX_INPUTS = 40;
const METHODS = { get: 'GET', post: 'POST', put: 'PUT', patch: 'PATCH', delete: 'DELETE' } as const;
type Method = keyof typeof METHODS;
const SEGMENT = /^(?:[A-Za-z0-9._~-]|\{[^{}/]{1,64}\})+$/;
const QUERY = /^[A-Za-z0-9._~[\]-]{1,128}$/;

export interface ImportedDocument {
  readonly title: string;
  readonly version: string;
  /** Addresses the document names for itself: whole https or http addresses only. For a person to choose from. */
  readonly servers: readonly string[];
  /** How the document says a caller proves who it is, when this platform can do it. */
  readonly auth?: { readonly scheme: 'bearer' } | { readonly scheme: 'header'; readonly header: string };
  readonly operations: readonly ImportedOperation[];
  readonly skipped: readonly SkippedOperation[];
}

const refused = (reason: string): Error => fail(ErrorCodes.VALIDATION_FAILED, reason);

interface Reading {
  readonly root: JsonObject;
  readonly budget: Budget;
  readonly names: Names;
}

function serversOf(root: JsonObject): readonly string[] {
  const servers = Array.isArray(root['servers']) ? (root['servers'] as readonly JsonValue[]).slice(0, 20) : [];
  return servers.flatMap((server) => {
    const url = isRecord(server) ? server['url'] : undefined;
    // An address with a place to fill in is a template for many systems, not the address of one.
    if (typeof url !== 'string' || url.length > 512 || /[{}\s\\]/.test(url) || !URL.canParse(url)) return [];
    const { protocol, username, password, search, hash, href } = new URL(url);
    return ['https:', 'http:'].includes(protocol) && username === '' && password === '' && search === '' && hash === '' ? [href.replace(/\/$/, '')] : [];
  });
}

function authOf({ root, budget }: Reading): ImportedDocument['auth'] {
  const components = isRecord(root['components']) ? root['components'] : {};
  for (const value of Object.values(isRecord(components['securitySchemes']) ? components['securitySchemes'] : {}).slice(0, 20)) {
    const scheme = resolve(root, value, budget);
    if (typeof scheme === 'string') continue;
    const header = typeof scheme['name'] === 'string' ? scheme['name'].toLowerCase() : '';
    if ((scheme['type'] === 'http' && String(scheme['scheme']).toLowerCase() === 'bearer') || scheme['type'] === 'oauth2') return { scheme: 'bearer' };
    if (scheme['type'] === 'apiKey' && scheme['in'] === 'header' && isHeaderName(header)) return { scheme: 'header', header };
  }
  return undefined;
}

/** The path with its places called by names a connector takes. Undefined when it is not a plain path below the server's. */
function pathOf(given: string): { readonly path: string; readonly places: ReadonlyMap<string, string> } | undefined {
  const places = new Map<string, string>();
  if (!given.startsWith('/') || given.length > 400) return undefined;
  const segments = given.replace(/(.)\/$/, '$1').slice(1).split('/');
  if (segments.some((segment) => !SEGMENT.test(segment) || segment === '.' || segment === '..') && given !== '/') return undefined;
  const path = given.replace(/(.)\/$/, '$1').replace(/\{([^{}/]+)\}/g, (_match, name: string) => {
    const base = name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^[^A-Za-z]+/, '') || 'part';
    let place = isForbiddenKey(base) ? `${base}_1` : base;
    for (let next = 2; [...places.values()].includes(place) && places.get(name) !== place; next += 1) place = `${base}_${next}`;
    places.set(name, place);
    return `{${place}}`;
  });
  return { path, places };
}

interface Taken {
  readonly inputs: ImportedField[];
  readonly leftOut: LeftOut[];
  readonly headers: string[];
  idempotency?: string;
}

/** Takes one parameter, or says why the operation cannot be called without it. */
function takeParameter({ root, budget }: Reading, parameter: JsonObject, places: ReadonlyMap<string, string>, into: Taken): string | undefined {
  const { name, in: where } = parameter;
  const required = parameter['required'] === true || where === 'path';
  if (typeof name !== 'string' || typeof where !== 'string') return 'parameter_unusable';
  const flat = flatten({ root, budget, lists: false }, parameter['schema'] ?? { type: 'string' }, '/value', required);
  const [field] = flat.fields;
  const usable = field?.pointer === '/value' ? field : undefined;
  const place = where === 'path' ? places.get(name) : name;
  if (where === 'header') {
    const header = name.toLowerCase();
    if (takesKey(header) && isHeaderName(header)) return void (into.idempotency = header);
    if (['accept', 'content-type', 'authorization'].includes(header)) return undefined;
    if (!isHeaderName(header)) return required ? 'header_not_allowed' : undefined;
    if (!usable) return required ? 'parameter_unusable' : undefined;
    into.headers.push(header);
    into.inputs.push({ ...usable, pointer: `/headers/${header}`, name: header, description: shownText(parameter['description'], 300) });
    return undefined;
  }
  if (where !== 'path' && where !== 'query') return required ? 'cookie_not_allowed' : undefined;
  if (!usable || place === undefined || (where === 'query' && (!QUERY.test(place) || isForbiddenKey(place) || setsMethod(place)))) {
    if (!required) into.leftOut.push({ pointer: `/${where}/${shownText(name, 64)}`, reason: flat.leftOut[0]?.reason ?? 'name_unusable', required });
    return required ? 'parameter_unusable' : undefined;
  }
  into.inputs.push({ ...usable, pointer: `/${where}/${place}`, name, description: shownText(parameter['description'], 300) });
  return undefined;
}

const jsonContent = (content: unknown, budget: Budget): JsonValue | undefined => {
  if (!isRecord(content)) return undefined;
  const types = Object.keys(content);
  budget.spend(types.length);
  const type = types.find((one) => /^application\/(?:[\w.+-]+\+)?json\b/i.test(one.slice(0, 200)));
  const found = type === undefined ? undefined : content[type];
  return isRecord(found) ? ((found['schema'] ?? {}) as JsonValue) : undefined;
};

/** A value at the top of a body that a system would take for another method than the one that was approved. */
const isMethod = ({ pointer, name }: ImportedField): boolean => pointer.split('/').length === 3 && setsMethod(name);

function takeBody({ root, budget }: Reading, operation: JsonObject, method: Method, into: Taken): string | undefined {
  if (operation['requestBody'] === undefined) return undefined;
  const body = resolve(root, operation['requestBody'], budget);
  if (typeof body === 'string') return body;
  // Many documents forget to say that a body is needed. What it needs when it is there is asked for either way.
  const required = body['required'] === true;
  const schema = jsonContent(body['content'], budget);
  if (schema === undefined || method === 'get') return required ? 'body_not_json' : undefined;
  const flat = flatten({ root, budget, lists: false }, schema, '/body');
  if (flat.fields.some(({ pointer }) => pointer === '/body') || flat.leftOut.some((one) => one.required)) return 'body_unusable';
  const [kept, refused] = [flat.fields.filter((field) => !isMethod(field)), flat.fields.filter(isMethod)];
  if (refused.some((field) => field.required)) return 'body_unusable';
  into.inputs.push(...kept);
  into.leftOut.push(...flat.leftOut, ...refused.map(({ pointer }): LeftOut => ({ pointer, reason: 'name_unusable', required: false })));
  return undefined;
}

function outputsOf({ root, budget }: Reading, operation: JsonObject): Flat {
  const responses = isRecord(operation['responses']) ? operation['responses'] : {};
  const status = ['200', '201', '202', '203', '2XX', '2xx', 'default'].find((code) => Object.hasOwn(responses, code));
  const response = status === undefined ? undefined : resolve(root, responses[status], budget);
  const schema = typeof response === 'object' ? jsonContent(response['content'], budget) : undefined;
  return schema === undefined ? { fields: [], leftOut: [] } : flatten({ root, budget, lists: true }, schema, '', false);
}

/**
 * The first guess. A method is what the author chose; the words are what the author said. Where a
 * GET is said to change something, or a POST only to look, nobody can tell from the document: the
 * first is not a read until a person says so, and the second stays a write until one does.
 */
function accessOf(method: Method, path: string, operation: JsonObject): { readonly access: ProposedAccess; readonly notes: readonly string[] } {
  const said = verbOf(shownText(operation['operationId'], 100), shownText(operation['summary'], 200), path);
  if (method === 'get') return said === 'changes' ? { access: 'unclear', notes: ['get_may_change'] } : { access: 'read', notes: [] };
  return { access: 'write', notes: said === 'looks' && method === 'post' ? ['post_may_read'] : [] };
}

function parametersOf(reading: Reading, item: JsonObject, operation: JsonObject): readonly JsonObject[] | undefined {
  const lists = [item['parameters'], operation['parameters']].filter((list): list is JsonValue[] => Array.isArray(list));
  if (lists.reduce((sum, { length }) => sum + length, 0) > MAX_INPUTS * 2) return undefined;
  const listed = lists.flat();
  const found = new Map<string, JsonObject>();
  for (const one of listed) {
    const parameter = resolve(reading.root, one, reading.budget);
    if (typeof parameter === 'string') return undefined;
    // Those of the operation stand after those of the path, and hold in their place.
    found.set(`${String(parameter['in'])}:${String(parameter['name'])}`, parameter);
  }
  return [...found.values()];
}

function readOperation(reading: Reading, item: JsonObject, given: string, method: Method): ImportedOperation | string {
  const operation = item[method] as JsonObject;
  // It would go to a system nobody chose.
  if (operation['servers'] !== undefined || item['servers'] !== undefined) return 'own_server';
  const found = pathOf(given);
  if (!found) return 'path_unusable';
  const parameters = parametersOf(reading, item, operation);
  if (!parameters) return 'parameter_unusable';
  const into: Taken = { inputs: [], leftOut: [], headers: [] };
  const declared = new Set(parameters.filter((one) => one['in'] === 'path').map((one) => one['name']));
  const undeclared = [...found.places.keys()].filter((name) => !declared.has(name)).map((name): JsonObject => ({ name, in: 'path', required: true }));
  for (const parameter of [...parameters, ...undeclared]) {
    const problem = takeParameter(reading, parameter, found.places, into);
    if (problem !== undefined) return problem;
  }
  const problem = takeBody(reading, operation, method, into);
  if (problem !== undefined) return problem;
  if (into.inputs.length > MAX_INPUTS) return 'too_many_inputs';
  const { access, notes } = accessOf(method, given, operation);
  const outputs = outputsOf(reading, operation);
  return {
    name: reading.names.unique(typeof operation['operationId'] === 'string' ? operation['operationId'].slice(0, 100) : '', `${method} ${found.path}`),
    access, notes: [...notes, ...(operation['deprecated'] === true ? ['deprecated'] : [])],
    title: shownText(operation['summary'], 120) || shownText(wordsIn(shownText(operation['operationId'], 100)).join(' '), 120) || `${METHODS[method]} ${found.path}`, description: shownText(operation['description'], 500),
    inputs: into.inputs, outputs: outputs.fields, leftOut: [...into.leftOut, ...outputs.leftOut],
    ...(into.idempotency === undefined ? {} : { idempotency: into.idempotency }), rest: { method: METHODS[method], path: found.path, headers: into.headers },
  };
}

/** `validation_failed` with a reason for anything that is not an OpenAPI 3 document in JSON, or is too large to look at. */
export function readOpenApi(text: string): ImportedDocument {
  if (typeof text !== 'string' || text.length > MAX_DOCUMENT_CHARS) throw refused('document_too_large');
  const root = readJson(text);
  if (!isRecord(root)) throw refused('document_not_json');
  const version = root['openapi'];
  if (typeof version !== 'string' || !/^3\.[012]\.\d{1,3}(?:-[A-Za-z0-9.]{1,16})?$/.test(version)) throw refused('document_not_openapi_3');
  if (!isRecord(root['paths'])) throw refused('document_without_paths');
  const reading: Reading = { root: root as JsonObject, budget: new Budget(), names: new Names() };
  const operations: ImportedOperation[] = [];
  const skipped: SkippedOperation[] = [];
  let count = 0;
  for (const [path, value] of Object.entries(root['paths'])) {
    const item = resolve(reading.root, value, reading.budget);
    if (typeof item === 'string') {
      skipped.push({ name: shownText(path, 120), reason: item });
      continue;
    }
    for (const method of Object.keys(METHODS) as Method[]) {
      if (!isRecord(item[method])) continue;
      count += 1;
      if (count > MAX_OPERATIONS) throw refused('document_has_too_many_operations');
      const read = readOperation(reading, item, path, method);
      if (typeof read === 'string') skipped.push({ name: `${METHODS[method]} ${shownText(path, 120)}`, reason: read });
      else operations.push(read);
    }
  }
  const info = isRecord(root['info']) ? root['info'] : {};
  const auth = authOf(reading);
  return { title: shownText(info['title'], 120), version: shownText(info['version'], 40), servers: serversOf(reading.root), ...(auth ? { auth } : {}), operations, skipped };
}
