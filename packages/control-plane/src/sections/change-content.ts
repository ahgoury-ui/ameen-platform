/**
 * What a change would put in force, and what is in force now. A change names its content by digest;
 * whoever decides on it decides on the content, so the content is shown with it.
 */
import { BINDING_KIND, CONNECTOR_KIND, type Registry } from '@ameen/action-gateway';
import type { JsonObject, JsonValue } from '@ameen/kernel';
import { HOST_ASSIGN, HOST_CHANGE, ISSUER_CHANGE, type Permission } from '@ameen/identity';
import { OVERLAY_KIND, readOverlay } from '@ameen/packs';
import type { ChangeRequest } from '@ameen/policy';
import { ARCHIVE_KIND, fetchUntil } from '../archive/archive.js';
import type { Bundles } from '../bundle/import.js';
import { IMPORT_KIND } from '../bundle/import.js';
import { CONNECT_KIND } from '../connect/publish.js';
import { movesOf, type Move } from '../connect/routing.js';
import type { Connecting } from '../connect/service.js';
import type { ControlPlaneDeps } from '../deps.js';
import type { Effects } from '../effects/index.js';
import { CALLS_KIND, CONSENT_KIND, HANDOFF_KIND, MODELS_KIND, RETENTION_KIND, SECURITY_EXPORT_KIND, VOICE_KIND, WHATSAPP_KIND } from '../kinds.js';
import { ANSWER_KIND, SOURCE_KIND, answerContent, sourceContent } from '../knowledge/kinds.js';
import type { PlatformKinds } from '../platform/kinds.js';
import type { Call } from '../route.js';
import { identityContent } from './identity-content.js';

/** Either both sides of one thing, or a list of parts that differ. */
export type ChangeContent = { readonly wanted: unknown; readonly current: unknown; readonly outdated?: true; readonly moves?: readonly Move[] } | { readonly parts: readonly object[] };
export interface ContentSources {
  readonly bundles: Bundles;
  readonly platformKinds: PlatformKinds;
  readonly connecting: Connecting;
  readonly effects: Effects;
}
type Reader = (call: Call, payload: JsonObject) => Promise<ChangeContent | undefined>;
/** Any one of the permissions with which the thing itself can be read, and what a change of it would do. */
interface Shown {
  readonly reads: readonly Permission[];
  readonly look: Reader;
}

/** A change as everybody sees it who may see that there is one. Neither its subject, which can name what is protected, nor its content. */
export type ConcealedChange = Omit<ChangeRequest, 'subject' | 'payload' | 'payloadDigest' | 'persons'> & { readonly concealed: true };

const text = (payload: JsonObject, key: string): string => String(payload[key]);

function ofRegistry<T>(registry: Registry<T>): Reader {
  return async ({ scope }, payload) => {
    const id = text(payload, 'id');
    return { current: (await registry.active(scope, id))?.value ?? null, wanted: payload['digest'] === null ? null : ((await registry.proposal(scope, id, text(payload, 'digest'))) ?? null) };
  };
}

/** What a bundle would change. The content of a part is for whoever may read that part by itself. */
export async function comparedFor(bundles: Bundles, { scope, holds }: Call, digest: string): Promise<readonly object[]> {
  const parts = new Map(bundles.parts.map((part) => [part.name, part]));
  return (await bundles.compare(scope, digest)).map((one) => {
    const part = parts.get(one.part);
    if (part === undefined || !holds(part.reader)) return { part: one.part };
    return part.shown ? { part: one.part, ...part.shown(one.current, one.wanted) } : one;
  });
}

function readersOf(deps: ControlPlaneDeps, { bundles, platformKinds, connecting }: ContentSources): Readonly<Record<string, Shown>> {
  const { gateway, overlays, identity, policy: { ruleSets }, trust, models } = deps;
  const config = (look: Reader): Shown => ({ reads: ['config.read'], look });
  return {
    [BINDING_KIND]: config(ofRegistry(gateway.bindings)),
    [CONNECTOR_KIND]: config(ofRegistry(gateway.connectors)),
    [OVERLAY_KIND]: config(async ({ scope }, payload) => {
      const wanted = payload['digest'] === null ? undefined : await overlays.proposal(scope, text(payload, 'pack'), text(payload, 'digest'));
      const moves = wanted ? await movesOf(deps, scope, readOverlay(wanted)) : [];
      return { current: (await overlays.active(scope, text(payload, 'pack')))?.overlay ?? null, wanted: wanted ?? null, ...(moves.length > 0 ? { moves } : {}) };
    }),
    [ruleSets.changeKind.kind]: {
      reads: ['policy.read'],
      async look({ scope }, payload) {
        const active = await ruleSets.active(scope);
        return { current: active ? ((await ruleSets.get(scope, active.version))?.content ?? null) : null, wanted: (await ruleSets.get(scope, text(payload, 'version')))?.content ?? null };
      },
    },
    [CONSENT_KIND]: config(async ({ scope }, payload) => ({ current: (await trust.consent.activeVersion(scope, text(payload, 'purpose'))) ?? null, wanted: (await trust.consent.getVersion(scope, text(payload, 'purpose'), text(payload, 'version'))) ?? null })),
    [RETENTION_KIND]: config(async ({ scope }, payload) => ({ current: (await trust.retention.getSchedule(scope))?.rules ?? null, wanted: payload['rules'] ?? null })),
    [MODELS_KIND]: { reads: ['config.read', 'usage.read'], look: async ({ scope }, payload) => ({ current: (await models.settings.get(scope)).own ?? null, wanted: payload['settings'] ?? null }) },
    [SECURITY_EXPORT_KIND]: { reads: ['security.manage', 'audit.read'], look: async ({ scope }, payload) => ({ current: (await deps.securityExport.view(scope)).settings, wanted: payload['settings'] ?? null }) },
    [HANDOFF_KIND]: { reads: ['conversations.read', 'tenant.manage', 'privacy.manage', 'audit.read'], look: async ({ scope }, payload) => ({ current: (await deps.runtime.handoff.get(scope)).settings, wanted: payload['settings'] === null ? null : { ...(payload['settings'] as JsonObject), keeps: payload['keeps'] ?? null } }) },
    [WHATSAPP_KIND]: { reads: ['tenant.manage', 'privacy.manage', 'security.manage', 'audit.read'], look: async ({ scope }, payload) => ({ current: (await deps.whatsapp.settings.view(scope)).settings, wanted: { ...(payload['settings'] as JsonObject), passes: payload['passes'] ?? null } }) },
    [VOICE_KIND]: { reads: ['tenant.manage', 'privacy.manage', 'security.manage', 'audit.read'], look: async ({ scope }, payload) => ({ current: (await deps.voice.settings.view(scope)).settings, wanted: { ...(payload['settings'] as JsonObject), passes: payload['passes'] ?? null } }) },
    [CALLS_KIND]: { reads: ['tenant.manage', 'privacy.manage', 'security.manage', 'audit.read'], look: async ({ scope }, payload) => ({ current: (await deps.calls.settings.view(scope)).settings, wanted: { ...(payload['settings'] as JsonObject), passes: payload['passes'] ?? null } }) },
    [ARCHIVE_KIND]: { reads: ['tenant.manage', 'privacy.manage', 'audit.read'], look: async (_call, payload) => ({ current: null, wanted: payload }) },
    [SOURCE_KIND]: config(({ scope }, payload) => sourceContent(deps, scope, payload)),
    [ANSWER_KIND]: config(({ scope }, payload) => answerContent(deps, scope, payload)),
    // The request holds digests only; each part is shown to whoever may read it.
    [IMPORT_KIND]: config(async (call, payload) => ({ parts: await comparedFor(bundles, call, text(payload, 'bundle')) })),
    [CONNECT_KIND]: config(async (call, payload) => ((parts) => (parts ? { parts } : undefined))(await connecting.publishing.content(call, payload))),
    ...Object.fromEntries([ISSUER_CHANGE, HOST_CHANGE, HOST_ASSIGN].map((kind) => [kind, { reads: ['identity.read'], look: ({ scope }, payload) => identityContent(identity, scope, kind, payload) } satisfies Shown])),
    ...Object.fromEntries(Object.entries(platformKinds.contents).map(([kind, { reads, look }]) => [kind, { reads, look: (_call, payload) => look(payload) } satisfies Shown])),
  };
}

export interface ChangeViews {
  /** The change as this caller may see it. */
  of(call: Call, change: ChangeRequest): (ChangeRequest & { /** For whoever asked for an archive, as long as it is there. */ readonly fetchUntil?: string }) | ConcealedChange;
  /** What it would put in force and what is in force now, unless that is concealed from this caller or gone. */
  content(call: Call, change: ChangeRequest): Promise<ChangeContent | undefined>;
}

/** The rules a change would put in force, as far as whoever asks may see them. */
export function rulesOf(content: ChangeContent | undefined): JsonValue | undefined {
  if (content === undefined) return undefined;
  const part = 'parts' in content ? (content.parts as readonly JsonObject[]).find((one) => one['part'] === 'policies') : (content as { readonly wanted: JsonValue });
  return part?.['wanted' as never];
}

/** A change shows no more than the caller can read without it. One of a kind that is not listed here is concealed from everybody. */
export function createChangeViews(deps: ControlPlaneDeps, sources: ContentSources): ChangeViews {
  const readers = readersOf(deps, sources);
  const shownTo = ({ holds }: Call, { kind }: ChangeRequest): Shown | undefined => {
    const shown = Object.hasOwn(readers, kind) ? readers[kind] : undefined;
    return shown?.reads.some((permission) => holds(permission)) ? shown : undefined;
  };
  return {
    of(call, change) {
      const until = fetchUntil(change, call.by, deps.clock.now());
      if (shownTo(call, change)) return until === undefined ? change : { ...change, fetchUntil: until };
      const { subject: _subject, payload: _payload, payloadDigest: _digest, persons: _persons, ...rest } = change;
      return { ...rest, concealed: true };
    },
    content: async (call, change) => shownTo(call, change)?.look(call, change.payload),
  };
}
