/**
 * What of the console a person sees. The API's own description says which permissions an endpoint
 * asks for, and this only follows it: whoever changed it in their browser would see more buttons
 * and be refused by the server at each of them.
 */
import { at, type Action, type Block, type Json, type Read, type Row, type Screen } from './definition.js';

export interface Me {
  readonly id: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly expiresAt?: string;
}

export interface Endpoint {
  readonly permissions: readonly string[];
  /** Whether looking at it is itself recorded. */
  readonly recorded: boolean;
}

export interface Access {
  may(read: Read): boolean;
  isRecorded(read: Read): boolean;
}

const PREFIX = '/admin/api';
const keyOf = ({ method, path }: Read): string => `${method} ${path}`;

/** The endpoints of the API by method and path, as the screens name them. */
export function endpointsOf(description: Json): ReadonlyMap<string, Endpoint> {
  const found = new Map<string, Endpoint>();
  for (const [path, methods] of Object.entries((at(description, 'paths') ?? {}) as Row)) {
    for (const [method, operation] of Object.entries(methods as Row)) {
      const permissions = at(operation, 'x-permission');
      const plain = path.slice(PREFIX.length).replace(/\{([a-z]+)\}/gi, ':$1');
      if (Array.isArray(permissions)) found.set(`${method.toUpperCase()} ${plain}`, { permissions: permissions as readonly string[], recorded: at(operation, 'description') !== undefined });
    }
  }
  return found;
}

export function accessOf(endpoints: ReadonlyMap<string, Endpoint>, { permissions }: Pick<Me, 'permissions'>): Access {
  return {
    may(read) {
      const endpoint = endpoints.get(keyOf(read));
      return endpoint !== undefined && (endpoint.permissions.length === 0 || endpoint.permissions.some((permission) => permissions.includes(permission)));
    },
    isRecorded: (read) => endpoints.get(keyOf(read))?.recorded === true,
  };
}

const permitted = (access: Access, actions: readonly Action[] = []): readonly Action[] => actions.filter((action) => access.may(action) && [action.first, action.check].every((read) => read === undefined || access.may(read)));

function blockFor(access: Access, block: Block): Block | undefined {
  const actions = permitted(access, block.actions);
  if (block.kind === 'ask') return actions.length === 0 ? undefined : { ...block, actions };
  if (!access.may(block.read) || (block.kind === 'rules' && actions.length === 0)) return undefined;
  return block.kind === 'list' ? { ...block, actions, rowActions: permitted(access, block.rowActions) } : { ...block, actions };
}

/** The screens with something on them for this person, each with only what they may ask for. */
export function screensFor(screens: readonly Screen[], level: Screen['level'], access: Access): readonly Screen[] {
  return screens
    .filter((screen) => screen.level === level)
    .map((screen) => ({ ...screen, blocks: screen.blocks.flatMap((block) => blockFor(access, block) ?? []) }))
    .filter(({ blocks }) => blocks.length > 0);
}

/** Endpoints that are asked with a body and change nothing. */
const LOOKS = ['/audit/verify', '/evidence/packs', '/platform/audit/verify', '/conversations/search', '/consent/lookup', '/bundle/compare', '/hosts/challenge', '/knowledge/search', '/policies/check'];

/** Whether nothing on these screens changes anything: what an auditor sees. */
export function isReadOnly(screens: readonly Screen[]): boolean {
  const all = screens.flatMap(({ blocks }) => blocks).flatMap((block) => [...(block.actions ?? []), ...(block.kind === 'list' ? (block.rowActions ?? []) : [])]);
  return all.every(({ method, path }) => method === 'GET' || LOOKS.includes(path));
}
