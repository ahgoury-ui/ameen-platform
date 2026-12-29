/** How the console talks to the server it came from. The sign-in is in a cookie no script can read, so nothing here holds a token. */
import type { Json, Method, Row } from './definition.js';

export interface Session {
  readonly level: 'tenant' | 'platform';
  readonly tenantId?: string;
  readonly displayName?: string;
  /** The issuers whose staff can sign in at this address. */
  readonly signIn: readonly string[];
}

/** An answer that is no answer to what was asked. */
export class ApiError extends Error {
  readonly status: number;
  /** One of the codes of the API, or `network`. */
  readonly code: string;
  /** What was wrong with the request, where the API says so. */
  readonly detail: string | undefined;
  readonly requestId: string | undefined;
  /** A reason this page has words of its own for. */
  readonly reason: string | undefined;

  constructor(status: number, code: string, detail?: string, requestId?: string, reason?: string) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.requestId = requestId;
    this.reason = reason;
  }
}

export interface Api {
  session(): Promise<Session>;
  /** The description of the API, from which the console learns what is there and who may ask for it. */
  description(): Promise<Json>;
  call(method: Method, path: string, input?: Row): Promise<Json>;
  /** An answer that is a file, whole. One that breaks off is no answer. */
  file(method: Method, path: string, input?: Row): Promise<{ readonly name: string; readonly content: Blob }>;
  signOut(): Promise<void>;
}

/** Shows the server that it is this page that asks: another site cannot add a header. */
const OWN = { 'x-ameen-console': '1' };
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);

async function read(response: Response): Promise<Json> {
  const body = (await response.json().catch(() => undefined)) as Json | undefined;
  if (response.ok && body !== undefined) return body;
  const { error, requestId } = isRow(body) ? body : ({} as Row);
  const { code, detail, reason } = isRow(error) ? error : ({} as Row);
  throw new ApiError(response.status, typeof code === 'string' ? code : 'failed', typeof detail === 'string' ? detail : undefined, typeof requestId === 'string' ? requestId : undefined, typeof reason === 'string' ? reason : undefined);
}

/** A part of a path. The server takes `@` and `:` as they are and decodes nothing. */
export const segment = (value: string): string => encodeURIComponent(value).replaceAll('%40', '@').replaceAll('%3A', ':');

function queryOf(input: Row): string {
  const query = new URLSearchParams(Object.entries(input).filter(([, value]) => value !== undefined && value !== '').map(([name, value]) => [name, String(value)]));
  return query.size === 0 ? '' : `?${query.toString()}`;
}

export function createApi(send: typeof fetch): Api {
  const ask = async (address: string, init: RequestInit = {}): Promise<Response> => {
    try {
      return await send(address, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', ...init, headers: { accept: 'application/json', ...OWN, ...init.headers } });
    } catch {
      throw new ApiError(0, 'network');
    }
  };
  return {
    session: async () => (await read(await ask('/admin/session'))) as unknown as Session,
    description: async () => read(await ask('/admin/openapi.json')),
    async call(method, path, input = {}) {
      if (method === 'GET') return read(await ask(`/admin/api${path}${queryOf(input)}`));
      return read(await ask(`/admin/api${path}`, { method, body: JSON.stringify(input), headers: { 'content-type': 'application/json' } }));
    },
    async file(method, path, input = {}) {
      const response = await ask(`/admin/api${path}`, { method, ...(method === 'GET' ? {} : { body: JSON.stringify(input), headers: { 'content-type': 'application/json' } }) });
      if (!response.ok) await read(response);
      const [, name = 'file'] = /filename="([A-Za-z0-9._-]+)"/.exec(response.headers.get('content-disposition') ?? '') ?? [];
      try {
        return { name, content: await response.blob() };
      } catch {
        throw new ApiError(0, 'network');
      }
    },
    async signOut() {
      const response = await ask('/admin/session/end', { method: 'POST' });
      if (!response.ok) await read(response);
    },
  };
}
