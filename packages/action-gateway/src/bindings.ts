/**
 * Bindings and connectors: what they must look like, and which binding an action runs on.
 * The order is fixed: the tenant's own approved binding, then the pack's default, then
 * demonstration data, and that last only for a tenant in `demo` mode. A live tenant without a
 * binding is refused; nothing ever answers for it with invented data.
 */
import { ErrorCodes, isSecretRef, parseRegionTag, type ActionBinding, type ActionDef, type ConnectorDef, type ExecutorKind, type JsonObject, type Tenant, type TenantScope } from '@ameen/kernel';
import { fail, invalid, isRecord, isText, jsonBytes } from './common.js';
import { checkMaskedSources } from './hidden.js';
import { compileMapping } from './mapping.js';
import { compileMasks, type Masks } from './mask.js';
import type { Registry } from './registry.js';
import type { Deps } from './types.js';

export const BINDINGS = 'actions.bindings';
export const CONNECTORS = 'actions.connectors';
export const BINDING_KIND = 'action.binding.activate';
export const CONNECTOR_KIND = 'action.connector.activate';

const KINDS: readonly ExecutorKind[] = ['connector', 'pack', 'fixture', 'mcp'];
const REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_CONFIG_BYTES = 64 * 1024;
const BINDING_KEYS = ['actionId', 'version', 'source', 'target', 'argumentMapping', 'resultMapping', 'approval', 'secrets', 'settings'];
const CONNECTOR_KEYS = ['id', 'kind', 'displayName', 'region', 'location', 'credentialRef', 'readOnly', 'enabled', 'settings'];

const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every((key) => keys.includes(key));

function checkTarget(target: unknown): ActionBinding['target'] {
  if (!isRecord(target) || !onlyKeys(target, ['kind', 'ref', 'operation', 'region'])) throw invalid('binding_target_invalid');
  const { kind, ref, operation, region } = target;
  if (!KINDS.includes(kind as ExecutorKind) || typeof ref !== 'string' || !REF.test(ref)) throw invalid('binding_target_invalid');
  if (operation !== undefined && (typeof operation !== 'string' || !REF.test(operation))) throw invalid('binding_target_invalid');
  return { kind: kind as ExecutorKind, ref, ...(operation === undefined ? {} : { operation }), ...(region === undefined ? {} : { region: parseRegionTag(region as string) }) };
}

/**
 * The masks a binding adds to the action's own. A binding can hide more, never less: its rules and
 * the action's are applied together, to the system's answer and to the mapped result, and its
 * mapping may not carry what a rule hides to a place no rule covers (see ./hidden.ts).
 */
export function bindingMasks(binding: ActionBinding): Masks {
  const rules = binding.settings?.['resultMasking'];
  return rules === undefined ? [] : compileMasks(rules);
}

/**
 * A binding in its stored form. The `approval` it arrives with is not taken over: whether a binding
 * is approved is said by the registry that holds it, never by its own content.
 */
export function checkBinding(deps: Pick<Deps, 'secretSchemes'>, value: unknown, sources: readonly ActionBinding['source'][]): ActionBinding {
  if (!isRecord(value) || !onlyKeys(value, BINDING_KEYS) || (jsonBytes(value) ?? Infinity) > MAX_CONFIG_BYTES) throw invalid('binding_invalid');
  const { actionId, version, source, secrets = {}, settings = {} } = value;
  if (!isText(actionId, 256) || !isText(version, 64) || !sources.includes(source as ActionBinding['source'])) throw invalid('binding_invalid');
  if (!isRecord(secrets) || !isRecord(settings)) throw invalid('binding_invalid');
  for (const [name, ref] of Object.entries(secrets)) {
    if (!NAME.test(name) || !isSecretRef(ref, deps.secretSchemes)) throw invalid('binding_secret_invalid');
  }
  if (settings['runAs'] !== undefined && settings['runAs'] !== 'caller') throw invalid('binding_invalid');
  const binding: ActionBinding = {
    actionId,
    version,
    source: source as ActionBinding['source'],
    target: checkTarget(value['target']),
    argumentMapping: structuredClone(value['argumentMapping'] ?? []) as ActionBinding['argumentMapping'],
    resultMapping: structuredClone(value['resultMapping'] ?? []) as ActionBinding['resultMapping'],
    approval: { state: 'pending' },
    secrets: { ...secrets } as ActionBinding['secrets'],
    settings: structuredClone(settings) as JsonObject,
  };
  compileMapping(binding.argumentMapping);
  // With the binding's own rules here; with the action's as well when the binding is used.
  checkMaskedSources(compileMapping(binding.resultMapping), bindingMasks(binding));
  return binding;
}

/** A connector definition in its stored form. A location never carries a user, a password, a query or a fragment. */
export function checkConnector(deps: Pick<Deps, 'secretSchemes'>, value: unknown): ConnectorDef {
  if (!isRecord(value) || !onlyKeys(value, CONNECTOR_KEYS) || (jsonBytes(value) ?? Infinity) > MAX_CONFIG_BYTES) throw invalid('connector_invalid');
  const { id, kind, displayName, region, location, credentialRef, readOnly, enabled, settings = {} } = value;
  if (typeof id !== 'string' || !NAME.test(id) || typeof kind !== 'string' || !NAME.test(kind) || !isText(displayName, 128)) throw invalid('connector_invalid');
  if (!isText(location, 512) || /[\u0000-\u0020\u007f]/.test(location) || typeof readOnly !== 'boolean' || typeof enabled !== 'boolean' || !isRecord(settings)) throw invalid('connector_invalid');
  if (location.includes('://')) {
    const url = URL.canParse(location) ? new URL(location) : undefined;
    if (!url || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || /[@?#]/.test(location)) throw invalid('connector_location_invalid');
  }
  if (credentialRef !== undefined && !isSecretRef(credentialRef, deps.secretSchemes)) throw invalid('connector_secret_invalid');
  return { id, kind, displayName, region: parseRegionTag(region as string), location, ...(credentialRef === undefined ? {} : { credentialRef }), readOnly, enabled, settings: structuredClone(settings) as JsonObject };
}

const missing = (reason: string): Error => fail(ErrorCodes.BINDING_MISSING, reason);

/** The pack's own binding for the action, when it has one that is well formed. */
async function packDefault(deps: Deps, scope: TenantScope, action: ActionDef): Promise<ActionBinding | undefined> {
  const offered = await deps.packs.defaultBinding(scope, action.id);
  if (offered === undefined) return undefined;
  let binding: ActionBinding;
  try {
    // A pack cannot pass its binding off as the tenant's own.
    binding = checkBinding(deps, offered, ['pack', 'fixture']);
  } catch {
    throw missing('pack_binding_invalid');
  }
  if (binding.actionId !== action.id) throw missing('pack_binding_invalid');
  const approved = isRecord(offered.approval) && offered.approval.state === 'approved';
  return { ...binding, approval: approved ? { ...offered.approval, state: 'approved' } : { state: 'pending' } };
}

/**
 * The binding the action runs on for this tenant, or the refusal. A tenant's binding that exists
 * but is not in force (never approved, or revoked) refuses: nothing else is used in its place.
 */
export async function resolveBinding(deps: Deps, bindings: Registry<ActionBinding>, scope: TenantScope, tenant: Tenant, action: ActionDef): Promise<ActionBinding> {
  const own = await bindings.active(scope, action.id);
  let binding: ActionBinding | undefined;
  if (own) {
    if (own.state !== 'approved') throw missing('binding_revoked');
    binding = { ...own.value, approval: { state: 'approved', changeId: own.changeId, decidedAt: own.decidedAt } };
  } else binding = await packDefault(deps, scope, action);
  const demo = tenant.mode === 'demo';
  if (!binding && demo && deps.fixtures) {
    // Demonstration data changes nothing anywhere, so it needs nobody's approval.
    binding = { actionId: action.id, version: 'fixture', source: 'fixture', target: { kind: 'fixture', ref: action.id }, argumentMapping: [], resultMapping: [], approval: { state: 'approved' }, secrets: {} };
  }
  if (!binding) throw missing(demo ? 'no_binding' : 'no_binding_for_live_tenant');
  // Anything that calls itself demonstration data is for demonstration tenants only.
  if ((binding.source === 'fixture' || binding.target.kind === 'fixture') && !demo) throw missing('fixture_for_live_tenant');
  // Only what really ends in demonstration data needs nobody's approval: the label alone exempts nothing that reaches a system.
  if (binding.target.kind !== 'fixture' && action.access === 'write' && binding.approval.state !== 'approved') throw missing('binding_not_approved');
  return binding;
}
