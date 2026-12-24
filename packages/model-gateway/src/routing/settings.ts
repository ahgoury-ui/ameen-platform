/**
 * What a tenant decides about its model calls: which of the operator's routes may be used, how much
 * may be spent, and how long answers may be. Kept in the tenant's own storage. A tenant can only
 * choose among what the operator configured; addresses, models and credentials are never here.
 */
import { MODEL_TASK_CLASSES, tenantIdOf, type AuditLedgerPort, type Clock, type IdentityPort, type JsonObject, type ModelTaskClass, type Principal, type StoragePort, type TenantScope } from '@ameen/kernel';
import { iso } from '../common.js';
import { AMOUNT_TEXT } from '../money.js';
import { NAME, NAME_TEXT, Reader } from './reader.js';

export interface PeriodBudget {
  /** Input and output tokens together. */
  readonly tokens?: number;
  /** In the currency of the gateway's configuration, as decimal text. */
  readonly cost?: string;
}

export interface Budgets {
  /** Where the tenant's day and month begin. IANA name; UTC when absent. */
  readonly timeZone?: string;
  readonly daily?: PeriodBudget;
  readonly monthly?: PeriodBudget;
}

export interface TenantModelSettings {
  /** Ids of routes, or `*` for every route of the configuration. */
  readonly allowedRoutes: readonly string[] | '*';
  /** `unlimited` has to be said: a missing budget is a mistake, not a permission. */
  readonly budgets: Budgets | 'unlimited';
  readonly maxOutputTokens?: number;
  readonly maxOutputBytes?: number;
  readonly taskOutputTokens?: Readonly<Partial<Record<ModelTaskClass, number>>>;
  /** Whether answers may be kept for a while and used again for the same tenant. */
  readonly cache?: boolean;
}

export const SETTINGS_COLLECTION = 'model.settings';
const SETTINGS_ID = 'current';
const MAX_TOKENS = 10_000_000;

function readPeriod(reader: Reader): PeriodBudget {
  reader.only('tokens', 'cost');
  if (!reader.has('tokens') && !reader.has('cost')) reader.problem('', 'must limit tokens or cost');
  const cost = reader.optionalText('cost', AMOUNT_TEXT, 'an amount as decimal text');
  return { ...(reader.has('tokens') ? { tokens: reader.integer('tokens', 0, Number.MAX_SAFE_INTEGER) } : {}), ...(cost === undefined ? {} : { cost }) };
}

function knownTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

function readBudgets(reader: Reader): Budgets {
  reader.only('timeZone', 'daily', 'monthly');
  if (!reader.has('daily') && !reader.has('monthly')) reader.problem('', 'must have a daily or a monthly budget, or be "unlimited"');
  const timeZone = reader.optionalText('timeZone', /^[A-Za-z0-9_+/-]{1,64}$/, 'the name of a time zone');
  if (timeZone !== undefined && !knownTimeZone(timeZone)) reader.problem('timeZone', 'is not a known time zone');
  return {
    ...(timeZone === undefined ? {} : { timeZone }),
    ...(reader.has('daily') ? { daily: readPeriod(reader.below('daily')) } : {}),
    ...(reader.has('monthly') ? { monthly: readPeriod(reader.below('monthly')) } : {}),
  };
}

export function readSettings(reader: Reader): TenantModelSettings {
  reader.only('allowedRoutes', 'budgets', 'maxOutputTokens', 'maxOutputBytes', 'taskOutputTokens', 'cache');
  const tasks = reader.has('taskOutputTokens') ? reader.below('taskOutputTokens').only(...MODEL_TASK_CLASSES) : undefined;
  return {
    allowedRoutes: reader.raw('allowedRoutes') === '*' ? '*' : reader.texts('allowedRoutes', NAME, NAME_TEXT),
    budgets: reader.raw('budgets') === 'unlimited' ? 'unlimited' : readBudgets(reader.below('budgets')),
    ...(reader.has('maxOutputTokens') ? { maxOutputTokens: reader.integer('maxOutputTokens', 1, MAX_TOKENS) } : {}),
    ...(reader.has('maxOutputBytes') ? { maxOutputBytes: reader.integer('maxOutputBytes', 1, 16_777_216) } : {}),
    ...(tasks ? { taskOutputTokens: Object.fromEntries(tasks.keys().map((task) => [task, tasks.integer(task, 1, MAX_TOKENS)])) } : {}),
    ...(reader.has('cache') ? { cache: reader.flag('cache', false) } : {}),
  };
}

export function parseSettings(value: unknown): TenantModelSettings {
  const reader = new Reader(value);
  const settings = readSettings(reader);
  reader.settle('model settings');
  return settings;
}

export interface SettingsDeps {
  readonly storage: Pick<StoragePort, 'documents'>;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly identity: Pick<IdentityPort, 'authorize'>;
  readonly clock: Clock;
}

export interface StoredSettings {
  readonly settings: TenantModelSettings;
  /** 0 when the tenant has none of its own and the operator's defaults hold. */
  readonly version: number;
}

export interface ModelSettings {
  get(scope: TenantScope): Promise<StoredSettings>;
  /** Needs `models.manage`. `ifVersion` is the version that was read; `conflict` when it changed since. */
  put(scope: TenantScope, settings: TenantModelSettings, options: { readonly by: Principal; readonly ifVersion: number }): Promise<StoredSettings>;
}

export function createSettings(deps: SettingsDeps, defaults: TenantModelSettings): ModelSettings {
  return {
    async get(scope) {
      tenantIdOf(scope);
      const stored = await deps.storage.documents.get(scope, SETTINGS_COLLECTION, SETTINGS_ID);
      return stored ? { settings: parseSettings(stored.value), version: stored.version } : { settings: defaults, version: 0 };
    },
    async put(scope, value, { by, ifVersion }) {
      await deps.identity.authorize(scope, by, 'models.manage');
      const settings = parseSettings(value);
      // The record comes first, so that nothing takes effect that the ledger does not know.
      const actor = { kind: by.kind, id: by.id, ...(by.responsible ? { onBehalfOf: { kind: by.responsible.kind, id: by.responsible.id } } : {}) };
      await deps.ledger.append(scope, { type: 'model.settings.changed', actor, subject: 'model:settings', data: { replaces: ifVersion, settings: settings as unknown as JsonObject }, occurredAt: iso(deps.clock.now()) });
      const stored = await deps.storage.documents.put(scope, SETTINGS_COLLECTION, SETTINGS_ID, settings as unknown as JsonObject, { ifVersion });
      return { settings, version: stored.version };
    },
  };
}
