/** The description of the admin API, made from the table of its endpoints, so that it cannot say anything else than what is served. */
import { MAX_BYTES, type FieldKind } from './input.js';
import type { Route } from './route.js';

const TYPES: Readonly<Record<string, object>> = {
  text: { type: 'string', minLength: 1, maxLength: 4096 },
  document: { type: 'string', minLength: 1, maxLength: 2_000_000 },
  bytes: { type: 'string', contentEncoding: 'base64', minLength: 4, maxLength: 4 * Math.ceil(MAX_BYTES / 3) },
  reason: { type: 'string', minLength: 3, maxLength: 2000 },
  integer: { type: 'integer', minimum: 0 },
  flag: { type: 'boolean' },
  json: { type: 'object' },
  texts: { type: 'array', maxItems: 200, items: { type: 'string', maxLength: 512 } },
};
const typeOf = (kind: FieldKind): object => TYPES[kind.replace('?', '')] as object;
const ERRORS = { 400: 'The content is not valid.', 401: 'Nobody is signed in.', 403: 'Not permitted.', 404: 'There is no such thing here.', 409: 'It was changed meanwhile, or it cannot be done now.', 413: 'The content is too large.', 415: 'The content is not JSON.', 429: 'Too many requests.', 503: 'Out of service for the moment.' };

function operationOf(route: Route): object {
  const { method, path, section, permission, input, summary, personal, level, file } = route;
  const fields = Object.entries(input);
  const inPath = [...path.matchAll(/:([a-z]+)/gi)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type: 'string', maxLength: 128 } }));
  const inQuery = method === 'GET' ? fields.map(([name, kind]) => ({ name, in: 'query', required: !kind.endsWith('?'), schema: typeOf(kind) })) : [];
  const body = { type: 'object', additionalProperties: false, properties: Object.fromEntries(fields.map(([name, kind]) => [name, typeOf(kind)])), required: fields.filter(([, kind]) => !kind.endsWith('?')).map(([name]) => name) };
  return {
    summary, tags: [section], 'x-level': level, 'x-permission': permission === 'signed-in' ? [] : permission,
    ...(personal ? { description: personal.ifYours ? 'What names a person is clear only for who has this, which was recorded when they took it. For everybody else it is masked and the reading is recorded.' : `The reading is recorded. What names a person is masked for whoever does not hold ${personal.clearWith}.` } : {}),
    parameters: [...inPath, ...inQuery],
    ...(method === 'GET' ? {} : { requestBody: { required: true, content: { 'application/json': { schema: body } } } }),
    responses: { 200: { description: 'Done.', content: file === undefined ? { 'application/json': { schema: { type: 'object' } } } : { [file]: { schema: { type: 'string', format: 'binary' } } } }, ...Object.fromEntries(Object.entries(ERRORS).map(([status, description]) => [status, { description }])) },
  };
}

export function describeRoutes(table: readonly Route[], prefix: string): object {
  const paths: Record<string, Record<string, object>> = {};
  for (const route of table) (paths[`${prefix}${route.path.replace(/:([a-z]+)/gi, '{$1}')}`] ??= {})[route.method.toLowerCase()] = operationOf(route);
  return {
    openapi: '3.1.0',
    info: { title: 'Admin API', version: '1', description: 'For staff who signed in with a token of their tenant, or of the operator. Paths under /platform are served at the platform\'s own host, all others at the host of a tenant and about that tenant. x-permission names the permissions of which one is needed.' },
    security: [{ staff: [] }],
    components: { securitySchemes: { staff: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    paths,
  };
}
