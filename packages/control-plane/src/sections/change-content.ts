/**
 * What a change would put in force, and what is in force now. A change names its content by digest;
 * whoever decides on it decides on the content, so the content is shown with it.
 */
import { BINDING_KIND, CONNECTOR_KIND, type Registry } from '@ameen/action-gateway';
import type { JsonObject } from '@ameen/kernel';
import { HOST_CHANGE, ISSUER_CHANGE } from '@ameen/identity';
import { OVERLAY_KIND } from '@ameen/packs';
import type { ChangeRequest } from '@ameen/policy';
import type { Bundles } from '../bundle/import.js';
import { IMPORT_KIND } from '../bundle/import.js';
import type { ControlPlaneDeps } from '../deps.js';
import { CONSENT_KIND, MODELS_KIND, RETENTION_KIND } from '../kinds.js';
import type { PlatformKinds } from '../platform/kinds.js';
import type { Call } from '../route.js';
import { identityContent } from './identity-content.js';

/** Either both sides of one thing, or a list of parts that differ. */
export type ChangeContent = { readonly wanted: unknown; readonly current: unknown; readonly outdated?: true } | { readonly parts: readonly object[] };
export interface ContentSources {
  readonly bundles: Bundles;
  readonly platformKinds: PlatformKinds;
}
type Reader = (call: Call, payload: JsonObject) => Promise<ChangeContent | undefined>;

const text = (payload: JsonObject, key: string): string => String(payload[key]);

function ofRegistry<T>(registry: Registry<T>): Reader {
  return async ({ scope }, payload) => {
    const id = text(payload, 'id');
    return { current: (await registry.active(scope, id))?.value ?? null, wanted: payload['digest'] === null ? null : ((await registry.proposal(scope, id, text(payload, 'digest'))) ?? null) };
  };
}

/** What a bundle would change. The content of a part is for whoever may ask for it or decide on it. */
export async function comparedFor(bundles: Bundles, { scope, holds }: Call, digest: string): Promise<readonly object[]> {
  const parts = new Map(bundles.parts.map((part) => [part.name, part]));
  return (await bundles.compare(scope, digest)).map((one) => ((part) => (part === undefined || holds(part.maker) || holds(part.checker) ? one : { part: one.part }))(parts.get(one.part)));
}

function readersOf(deps: ControlPlaneDeps, { bundles, platformKinds }: ContentSources): Readonly<Record<string, Reader>> {
  const { gateway, overlays, identity, policy: { ruleSets }, trust, models } = deps;
  return {
    [BINDING_KIND]: ofRegistry(gateway.bindings),
    [CONNECTOR_KIND]: ofRegistry(gateway.connectors),
    [OVERLAY_KIND]: async ({ scope }, payload) => ({ current: (await overlays.active(scope, text(payload, 'pack')))?.overlay ?? null, wanted: payload['digest'] === null ? null : ((await overlays.proposal(scope, text(payload, 'pack'), text(payload, 'digest'))) ?? null) }),
    [ruleSets.changeKind.kind]: async ({ scope, holds }, payload) => {
      if (!holds('policy.read')) return undefined;
      const active = await ruleSets.active(scope);
      return { current: active ? ((await ruleSets.get(scope, active.version))?.content ?? null) : null, wanted: (await ruleSets.get(scope, text(payload, 'version')))?.content ?? null };
    },
    [CONSENT_KIND]: async ({ scope }, payload) => ({ current: (await trust.consent.activeVersion(scope, text(payload, 'purpose'))) ?? null, wanted: (await trust.consent.getVersion(scope, text(payload, 'purpose'), text(payload, 'version'))) ?? null }),
    [RETENTION_KIND]: async ({ scope }, payload) => ({ current: (await trust.retention.getSchedule(scope))?.rules ?? null, wanted: payload['rules'] ?? null }),
    [MODELS_KIND]: async ({ scope }, payload) => ({ current: (await models.settings.get(scope)).own ?? null, wanted: payload['settings'] ?? null }),
    [IMPORT_KIND]: async (call, payload) => ({ parts: await comparedFor(bundles, call, text(payload, 'bundle')) }),
    ...Object.fromEntries([ISSUER_CHANGE, HOST_CHANGE].map((kind) => [kind, (({ scope }, payload) => identityContent(identity, scope, kind, payload)) satisfies Reader])),
    ...Object.fromEntries(Object.entries(platformKinds.contents).map(([kind, look]) => [kind, (async ({ holds }, payload) => (holds('platform.tenants.manage') ? look(payload) : undefined)) satisfies Reader])),
  };
}

/** Nothing for a kind whose request already holds all there is to see. */
export function createChangeContent(deps: ControlPlaneDeps, sources: ContentSources): (call: Call, change: ChangeRequest) => Promise<ChangeContent | undefined> {
  const readers = readersOf(deps, sources);
  return async (call, { kind, payload }) => (Object.hasOwn(readers, kind) ? readers[kind]?.(call, payload) : undefined);
}
