/**
 * Changes that need a second person and that no other module makes a kind of: the text people
 * agree to, how long data is kept, and a tenant's limits on models when they are loosened. Each
 * names what it replaces and is made only over that. Which changes one person may make alone, and
 * why, is decision 0061.
 */
import { KEEPS } from '@ameen/agent-runtime';
import { ErrorCodes, PlatformError, canonicalJson, type JsonObject, type JsonValue, type TenantScope } from '@ameen/kernel';
import type { TenantModelSettings } from '@ameen/model-gateway';
import type { ChangeKind } from '@ameen/policy';
import type { ChannelPort, ControlPlaneDeps } from './deps.js';
import type { Feature } from './metering/plans.js';
import { invalid } from './input.js';

export const CONSENT_KIND = 'consent.version.activate';
export const RETENTION_KIND = 'retention.schedule.set';
export const SECURITY_EXPORT_KIND = 'security.export.set';
export const HANDOFF_KIND = 'runtime.handoff.set';
export const WHATSAPP_KIND = 'channel.whatsapp.set';
export const VOICE_KIND = 'channel.voice.set';
export const CALLS_KIND = 'channel.calls.set';
export const MODELS_KIND = 'model.settings.loosen';

/** Terms a pack asks for that are the least: records are kept at least as long. All others are the most. */
const KEPT_AT_LEAST = ['ledger', 'consent', 'requests'];

const conflict = (detail: string): PlatformError => new PlatformError(ErrorCodes.CONFLICT, `control plane: ${detail}`);

/** The members of a payload, or `validation_failed` when there are others or one is missing. */
export function only(payload: JsonObject, ...keys: readonly string[]): void {
  if (Object.keys(payload).sort().join() !== [...keys].sort().join()) throw invalid('this is not a change of this kind');
}

const text = (value: unknown, most = 256): string => {
  if (typeof value !== 'string' || value === '' || value.length > most) throw invalid('this is not a change of this kind');
  return value;
};

/** Refuses rules that keep records for less, or other data for longer, than the tenant's packs ask. */
export async function checkRetention({ registry }: ControlPlaneDeps, scope: TenantScope, rules: Readonly<Record<string, JsonValue>>): Promise<void> {
  const asked = ((await registry.section<JsonObject>(scope, 'retention'))?.content?.['rules'] ?? {}) as Record<string, number>;
  for (const [name, days] of Object.entries(asked)) {
    const own = rules[name];
    if (own === undefined ? false : KEPT_AT_LEAST.includes(name) ? Number(own) < days : Number(own) > days) {
      throw invalid(`the packs of this tenant ask for ${name} to be kept ${KEPT_AT_LEAST.includes(name) ? 'at least' : 'at most'} ${days} days`);
    }
  }
}

function consentKind({ trust }: ControlPlaneDeps): ChangeKind {
  const read = (payload: JsonObject) => {
    only(payload, 'purpose', 'version', 'textHash', 'replaces');
    return { purpose: text(payload['purpose']), version: text(payload['version']), textHash: text(payload['textHash']), replaces: payload['replaces'] === null ? null : text(payload['replaces']) };
  };
  return {
    kind: CONSENT_KIND, proposePermission: 'privacy.manage', approvePermission: 'config.approve', breakGlass: false,
    subjectOf: (payload) => (({ purpose, version }) => `consent:${purpose}@${version}`)(read(payload)),
    async apply(scope, { payload, appliedBy }) {
      const { purpose, version, textHash, replaces } = read(payload);
      if ((await trust.consent.getVersion(scope, purpose, version))?.textHash.value !== textHash) throw conflict('the text is not the one that was approved');
      await trust.consent.activateVersion(scope, { purpose, version, actor: appliedBy, replaces });
    },
  };
}

function retentionKind(deps: ControlPlaneDeps): ChangeKind {
  const read = (payload: JsonObject) => {
    only(payload, 'rules', 'replaces');
    const { rules, replaces } = payload;
    if (typeof rules !== 'object' || rules === null || Array.isArray(rules) || !Number.isSafeInteger(replaces)) throw invalid('this is not a change of this kind');
    return { rules: rules as Record<string, number>, replaces: replaces as number };
  };
  return {
    kind: RETENTION_KIND, proposePermission: 'privacy.manage', approvePermission: 'config.approve', breakGlass: false,
    subjectOf: (payload) => (read(payload), 'retention:schedule'),
    permits: async (scope, _who, payload) => checkRetention(deps, scope, read(payload).rules),
    async apply(scope, { payload, appliedBy }) {
      const { rules, replaces } = read(payload);
      await checkRetention(deps, scope, rules);
      await deps.trust.retention.setSchedule(scope, rules, appliedBy, { ifVersion: replaces });
      await deps.trust.retention.schedulePurge(scope);
    },
  };
}

function modelsKind({ models }: ControlPlaneDeps): ChangeKind {
  const read = (payload: JsonObject) => {
    only(payload, 'settings', 'replaces');
    if (typeof payload['settings'] !== 'object' || payload['settings'] === null || !Number.isSafeInteger(payload['replaces'])) throw invalid('this is not a change of this kind');
    return { settings: payload['settings'] as unknown as TenantModelSettings, replaces: payload['replaces'] as number };
  };
  return {
    kind: MODELS_KIND, proposePermission: 'models.manage', approvePermission: 'config.approve', breakGlass: false,
    subjectOf: (payload) => (read(payload), 'model:settings'),
    permits: async (scope, _who, payload) => void (await models.settings.preview(scope, read(payload).settings)),
    async apply(scope, { payload, by }) {
      const { settings, replaces } = read(payload);
      await models.settings.put(scope, settings, { by, ifVersion: replaces });
    },
  };
}

function securityExportKind({ securityExport }: ControlPlaneDeps): ChangeKind {
  const read = (payload: JsonObject) => {
    only(payload, 'settings', 'replaces');
    const { settings, replaces } = payload;
    if (typeof settings !== 'object' || Array.isArray(settings) || !Number.isSafeInteger(replaces)) throw invalid('this is not a change of this kind');
    return { settings: settings as JsonObject | null, replaces: replaces as number };
  };
  return {
    kind: SECURITY_EXPORT_KIND, proposePermission: 'security.manage', approvePermission: 'config.approve', breakGlass: false,
    subjectOf: (payload) => (read(payload), 'settings:security-export'),
    async permits(scope, _who, payload) {
      const { settings } = read(payload);
      if (settings !== null) securityExport.check(scope, settings);
    },
    async apply(scope, { payload, appliedBy, id }) {
      const { settings, replaces } = read(payload);
      await securityExport.set(scope, settings, { actor: appliedBy, changeId: id, replaces });
    },
  };
}

/** The queues in which people answer. Naming them begins the keeping of what customers write, so the payload says that in words, and whoever is responsible for privacy approves exactly those. */
function handoffKind({ runtime: { handoff } }: ControlPlaneDeps): ChangeKind {
  const read = (scope: TenantScope, payload: JsonObject) => {
    only(payload, 'settings', 'replaces', 'keeps');
    const { replaces, keeps } = payload;
    const settings = handoff.check(scope, payload['settings']);
    if (!Number.isSafeInteger(replaces) || canonicalJson(keeps as JsonValue) !== canonicalJson(settings === null ? null : { ...KEEPS })) throw invalid('this is not a change of this kind');
    return { settings, replaces: replaces as number };
  };
  return {
    kind: HANDOFF_KIND, proposePermission: 'tenant.manage', approvePermission: 'privacy.manage', breakGlass: false,
    subjectOf: () => 'settings:handoff',
    permits: async (scope, _who, payload) => void read(scope, payload),
    async apply(scope, { payload, appliedBy, id }) {
      const { settings, replaces } = read(scope, payload);
      await handoff.set(scope, settings, { actor: appliedBy, changeId: id, replaces });
    },
  };
}

/** A channel through another company. The payload says in words what passes through it, and whoever is responsible for privacy approves exactly those. */
function channelKind(kind: string, feature: Feature, channel: ChannelPort, metering: ControlPlaneDeps['metering']): ChangeKind {
  const read = (scope: TenantScope, payload: JsonObject) => {
    only(payload, 'settings', 'replaces', 'passes');
    const { settings: wanted, replaces, passes } = payload;
    if (!Number.isSafeInteger(replaces) || canonicalJson(passes as JsonValue) !== canonicalJson({ ...(channel.passesFor?.(wanted) ?? channel.passes) })) throw invalid('this is not a change of this kind');
    return { settings: channel.settings.check(scope, wanted), replaces: replaces as number };
  };
  /** Only for switching it on: one that is on may be set anew, also when the plan of the tenant has it no longer. */
  const allowed = async (scope: TenantScope): Promise<void> => ((await channel.settings.view(scope)).on ? undefined : metering.mayHave(scope, feature));
  return {
    kind, proposePermission: 'tenant.manage', approvePermission: 'privacy.manage', breakGlass: false,
    subjectOf: () => `settings:${feature}`,
    async permits(scope, _who, payload) {
      read(scope, payload);
      await allowed(scope);
    },
    async apply(scope, { payload, appliedBy, id }) {
      const { settings, replaces } = read(scope, payload);
      await allowed(scope);
      await channel.settings.set(scope, settings, { actor: appliedBy, changeId: id, replaces });
    },
  };
}

export const tenantKinds = (deps: ControlPlaneDeps): readonly ChangeKind[] => [consentKind(deps), retentionKind(deps), modelsKind(deps), securityExportKind(deps), handoffKind(deps), channelKind(WHATSAPP_KIND, 'whatsapp', deps.whatsapp, deps.metering), channelKind(VOICE_KIND, 'voice', deps.voice, deps.metering), channelKind(CALLS_KIND, 'calls', deps.calls, deps.metering)];

/** How a person is named where their identifier must not stand. */
export const personDigest = async (deps: Pick<ControlPlaneDeps, 'trust'>, scope: TenantScope, subjectId: string): Promise<string> => {
  const { alg, value } = await deps.trust.persons.digest(scope, subjectId);
  return `${alg}:${value}`;
};
export const digestText = (deps: Pick<ControlPlaneDeps, 'crypto'>, value: unknown): string => deps.crypto.formatDigest(deps.crypto.hash('sha-256', canonicalJson(value)));
/** A short name for a content: the same for the same. */
export const shortDigest = (deps: Pick<ControlPlaneDeps, 'crypto'>, value: unknown): string => digestText(deps, JSON.parse(JSON.stringify(value))).slice('sha-256:'.length, 'sha-256:'.length + 16).replace(/[^A-Za-z0-9]/g, '0');
