/**
 * What holds for a tenant's model calls: which of the operator's routes may be used, how much may
 * be spent, how long answers may be. The operator's configuration sets it. What the tenant keeps in
 * its own storage can only take away from that; addresses, models and credentials are never here.
 */
import { MODEL_TASK_CLASSES, canonicalJson, tenantIdOf, type AuditLedgerPort, type Clock, type IdentityPort, type JsonObject, type ModelTaskClass, type Principal, type StoragePort, type TenantScope } from '@ameen/kernel';
import { compareDecimal, parseDecimal, type Decimal } from '@ameen/policy';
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
  /** Where the tenant's day and month begin. IANA name; UTC when absent. Only the operator sets it: a change would begin a new day. */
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
  /** Names of fields that hold personal data here, besides the built-in ones. */
  readonly personalFields?: readonly string[];
}

const least = <T extends number | undefined>(a: T, b: T): T => (a === undefined ? b : b === undefined ? a : (Math.min(a, b) as T));
const given = <T extends object>(value: T): { [Key in keyof T]: Exclude<T[Key], undefined> } => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as { [Key in keyof T]: Exclude<T[Key], undefined> };

function lowerPeriod(most: PeriodBudget | undefined, own: PeriodBudget | undefined): PeriodBudget | undefined {
  if (!most || !own) return most ?? own;
  const cost = most.cost === undefined || own.cost === undefined ? (most.cost ?? own.cost) : compareDecimal(parseDecimal(most.cost) as Decimal, parseDecimal(own.cost) as Decimal) <= 0 ? most.cost : own.cost;
  return given({ tokens: least(most.tokens, own.tokens), cost }) as PeriodBudget;
}

function lowerBudgets(most: Budgets | 'unlimited', own: Budgets | 'unlimited'): Budgets | 'unlimited' {
  if (own === 'unlimited') return most;
  const limits = most === 'unlimited' ? {} : most;
  return given({ timeZone: limits.timeZone, daily: lowerPeriod(limits.daily, own.daily), monthly: lowerPeriod(limits.monthly, own.monthly) }) as Budgets;
}

/** The tenant's choice within what the operator gave it. `*` and `unlimited` of a tenant mean: all of that. */
export function narrowed(most: TenantModelSettings, own: TenantModelSettings): TenantModelSettings {
  const { allowedRoutes: allowed } = most;
  const tasks = MODEL_TASK_CLASSES.map((task) => [task, least(most.taskOutputTokens?.[task], own.taskOutputTokens?.[task])] as const).filter(([, tokens]) => tokens !== undefined);
  const fields = [...new Set([...(most.personalFields ?? []), ...(own.personalFields ?? [])])];
  return {
    allowedRoutes: own.allowedRoutes === '*' ? allowed : allowed === '*' ? own.allowedRoutes : own.allowedRoutes.filter((id) => allowed.includes(id)),
    budgets: lowerBudgets(most.budgets, own.budgets),
    ...given({ maxOutputTokens: least(most.maxOutputTokens, own.maxOutputTokens), maxOutputBytes: least(most.maxOutputBytes, own.maxOutputBytes), cache: most.cache === false ? false : (own.cache ?? most.cache) }),
    ...(tasks.length > 0 ? { taskOutputTokens: Object.fromEntries(tasks) } : {}),
    ...(fields.length > 0 ? { personalFields: fields } : {}),
  } as TenantModelSettings;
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
  reader.only('allowedRoutes', 'budgets', 'maxOutputTokens', 'maxOutputBytes', 'taskOutputTokens', 'cache', 'personalFields');
  const tasks = reader.has('taskOutputTokens') ? reader.below('taskOutputTokens').only(...MODEL_TASK_CLASSES) : undefined;
  return {
    allowedRoutes: reader.raw('allowedRoutes') === '*' ? '*' : reader.texts('allowedRoutes', NAME, NAME_TEXT),
    budgets: reader.raw('budgets') === 'unlimited' ? 'unlimited' : readBudgets(reader.below('budgets')),
    ...(reader.has('maxOutputTokens') ? { maxOutputTokens: reader.integer('maxOutputTokens', 1, MAX_TOKENS) } : {}),
    ...(reader.has('maxOutputBytes') ? { maxOutputBytes: reader.integer('maxOutputBytes', 1, 16_777_216) } : {}),
    ...(tasks ? { taskOutputTokens: Object.fromEntries(tasks.keys().map((task) => [task, tasks.integer(task, 1, MAX_TOKENS)])) } : {}),
    ...(reader.has('cache') ? { cache: reader.flag('cache', false) } : {}),
    ...(reader.has('personalFields') ? { personalFields: reader.texts('personalFields', /^(?=.*[\p{L}\p{N}])[\p{L}\p{M}\p{N}_ .-]{1,64}$/u, 'names of fields') } : {}),
  };
}

/** Settings a tenant wrote. */
export function parseSettings(value: unknown): TenantModelSettings {
  const reader = new Reader(value);
  const settings = readSettings(reader);
  if (settings.budgets !== 'unlimited' && settings.budgets.timeZone !== undefined) reader.problem('budgets.timeZone', 'is set by the operator');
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
  /** What holds: the tenant's own settings within the operator's. */
  readonly settings: TenantModelSettings;
  /** What the tenant wrote. */
  readonly own?: TenantModelSettings;
  /** 0 when the tenant has none of its own and the operator's defaults hold. */
  readonly version: number;
}

export interface ModelSettings {
  get(scope: TenantScope): Promise<StoredSettings>;
  /** What would hold if the tenant wrote this, and whether it only takes away from what holds now. Changes nothing. */
  preview(scope: TenantScope, settings: unknown): Promise<{ readonly settings: TenantModelSettings; readonly tightens: boolean; readonly version: number }>;
  /** Needs `models.manage`. `ifVersion` is the version that was read; `conflict` when it changed since. */
  put(scope: TenantScope, settings: TenantModelSettings, options: { readonly by: Principal; readonly ifVersion: number }): Promise<StoredSettings>;
}

/** The same settings with their lists in one order, so that two can be compared. */
function ordered(settings: TenantModelSettings): JsonObject {
  const sorted = (list: readonly string[]): string[] => [...list].sort();
  const { allowedRoutes, personalFields } = settings;
  return { ...settings, ...(allowedRoutes === '*' ? {} : { allowedRoutes: sorted(allowedRoutes) }), ...(personalFields ? { personalFields: sorted(personalFields) } : {}) } as unknown as JsonObject;
}

export function createSettings(deps: SettingsDeps, most: (tenant: string) => TenantModelSettings): ModelSettings {
  const within = (scope: TenantScope, own: TenantModelSettings, version: number): StoredSettings => ({ settings: narrowed(most(tenantIdOf(scope)), own), own, version });
  const get = async (scope: TenantScope): Promise<StoredSettings> => {
    const tenant = tenantIdOf(scope);
    const stored = await deps.storage.documents.get(scope, SETTINGS_COLLECTION, SETTINGS_ID);
    return stored ? within(scope, parseSettings(stored.value), stored.version) : { settings: most(tenant), version: 0 };
  };
  return {
    get,
    async preview(scope, value) {
      const current = await get(scope);
      const { settings } = within(scope, parseSettings(value), 0);
      // What only takes away is the same whether it is held against the operator's limits or against what holds now.
      const both = narrowed(current.settings, settings);
      return { settings, tightens: canonicalJson(ordered(both)) === canonicalJson(ordered(settings)), version: current.version };
    },
    async put(scope, value, { by, ifVersion }) {
      await deps.identity.authorize(scope, by, 'models.manage');
      const settings = parseSettings(value);
      // The record comes first, so that nothing takes effect that the ledger does not know.
      const actor = { kind: by.kind, id: by.id, ...(by.responsible ? { onBehalfOf: { kind: by.responsible.kind, id: by.responsible.id } } : {}) };
      await deps.ledger.append(scope, { type: 'model.settings.changed', actor, subject: 'model:settings', data: { replaces: ifVersion, settings: settings as unknown as JsonObject }, occurredAt: iso(deps.clock.now()) });
      const stored = await deps.storage.documents.put(scope, SETTINGS_COLLECTION, SETTINGS_ID, settings as unknown as JsonObject, { ifVersion });
      return within(scope, settings, stored.version);
    },
  };
}
