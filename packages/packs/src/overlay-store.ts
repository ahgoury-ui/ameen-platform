/**
 * Where tenants' overlays are kept, and how one takes effect. Proposing stores the overlay under
 * its digest and changes nothing. It is activated by a change of a registered kind, which a second
 * person approves (the policy module's approvals): the change names the digest and what it
 * replaces, and is applied only over exactly that. Every step is on the ledger before it counts.
 */
import {
  ErrorCodes, PlatformError, canonicalJson, deepFreeze, isPlainObject,
  type ActorRef, type AuditLedgerPort, type Clock, type CryptoRegistry, type IdentityPort, type JsonObject, type Page, type Principal, type StoragePort, type TenantScope,
} from './kernel.js';
import type { LoadedPack } from './loader.js';
import { createShelf, readPackReference } from './shelf.js';
import { applyOverlay, readOverlay, type Overlay, type OverlayLimits } from './overlay.js';

export const OVERLAYS = 'packs.overlays';
const DRAFTS = 'packs.overlays.drafts';
export const OVERLAY_KIND = 'pack.overlay.activate';
/** How many overlays in force are remembered as checked. */
const REMEMBERED = 256;
const PROPOSE = 'config.propose';
const APPROVE = 'config.approve';

/** The same shape as the policy module's `ChangeKind`, which this layer may not import. Registered by the composition root. */
export interface OverlayChangeKind {
  readonly kind: string;
  readonly proposePermission: string;
  readonly approvePermission: string;
  readonly breakGlass: boolean;
  subjectOf(payload: JsonObject): string;
  apply(scope: TenantScope, change: { readonly id: string; readonly subject: string; readonly payload: JsonObject; readonly appliedBy: ActorRef }): Promise<void>;
}

export interface ActiveOverlay {
  readonly overlay: Overlay;
  readonly digest: string;
}

export interface OverlayProposal extends ActiveOverlay {
  /** The content of the change request to submit for approval. */
  readonly payload: JsonObject;
}

/** How the overlay in force fits each loaded version of its pack. */
export interface OverlayFit {
  readonly pack: string;
  /** Absent when what is stored cannot be read as an overlay that was approved. Then it fits nothing. */
  readonly digest?: string;
  readonly versions: readonly { readonly version: string; readonly fits: boolean; readonly problem?: string }[];
}

export interface Overlays {
  /** What was proposed, in the order of pack and digest, a page at a time. */
  proposals(scope: TenantScope, page?: { readonly limit?: number; readonly cursor?: string }): Promise<Page<{ readonly pack: string; readonly digest: string; readonly overlay: JsonObject }>>;
  /** One proposal by its digest, for whoever decides on it. */
  proposal(scope: TenantScope, packId: string, digest: string): Promise<JsonObject | undefined>;
  /** Tries the overlay in force on every loaded version of the pack: before a release is given to tenants, and before one is moved to it. */
  fit(scope: TenantScope, packId: string): Promise<OverlayFit | undefined>;
  /** Checks the overlay over the loaded pack and stores it as a proposal. Needs `config.propose`. To go back to the pack as shipped, propose one that says nothing. */
  propose(scope: TenantScope, overlay: unknown, by: Principal): Promise<OverlayProposal>;
  /** What is in force for a pack of this tenant. `integrity_failed` when what is stored is not what was approved. */
  active(scope: TenantScope, packId: string): Promise<ActiveOverlay | undefined>;
  readonly changeKind: OverlayChangeKind;
}

export interface OverlayDeps extends OverlayLimits {
  readonly storage: Pick<StoragePort, 'documents'>;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly identity: Pick<IdentityPort, 'authorize'>;
  readonly packs: readonly LoadedPack[];
  /** The packs the tenant has installed, as for the registry. Without it the newest loaded version of a pack is the one an overlay is checked over. */
  readonly installed?: (scope: TenantScope) => Promise<readonly string[]>;
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
}

interface Change {
  readonly pack: string;
  /** `null` takes the overlay away: the pack holds as shipped. */
  readonly digest: string | null;
  readonly replaces: string | null;
}

const invalid = (detail: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `pack overlay: ${detail}`);
const damaged = (detail: string): PlatformError => new PlatformError(ErrorCodes.INTEGRITY_FAILED, `pack overlay: ${detail}`);

function readChange(payload: JsonObject): Change {
  const { pack, digest, replaces } = payload as Record<string, unknown>;
  const isDigest = (value: unknown): value is string => typeof value === 'string' && /^sha-256:[A-Za-z0-9_-]{43}$/.test(value);
  if (Object.keys(payload).sort().join() !== 'digest,pack,replaces' || typeof pack !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(pack) || (digest === null ? replaces === null : !isDigest(digest)) || (replaces !== null && !isDigest(replaces))) throw invalid('this is not a change of an overlay');
  return { pack, digest: digest as string | null, replaces: replaces as string | null };
}

const subject = (pack: string, digest: string | null): string => `overlay:${pack}@${digest ?? 'none'}`;

/** What proposing, reading and applying share. */
function kitOf(deps: OverlayDeps) {
  const { storage, ledger, crypto, clock } = deps;
  const shelf = createShelf(deps.packs);
  const digestOf = (value: unknown): string => crypto.formatDigest(crypto.hash('sha-256', canonicalJson(value)));
  const at = (): string => new Date(clock.now()).toISOString();

  const tryOn = (pack: LoadedPack, overlay: Overlay): void => void applyOverlay(pack.content, overlay, new Set(pack.hooks.keys()), deps);
  /** Checked over the version this tenant runs. */
  const checked = async (scope: TenantScope, value: unknown): Promise<Overlay> => {
    const overlay = readOverlay(value);
    const pinned = (await deps.installed?.(scope))?.find((reference) => readPackReference(reference)?.id === overlay.pack);
    const pack = shelf.find(pinned ?? overlay.pack);
    if (!pack) throw invalid(`the pack ${overlay.pack} is not loaded`);
    tryOn(pack, overlay);
    return overlay;
  };
  const stored = async (scope: TenantScope, packId: string): Promise<{ readonly version: number; readonly digest: string; readonly value: unknown } | undefined> => {
    const doc = await storage.documents.get<JsonObject>(scope, OVERLAYS, packId);
    if (!doc) return undefined;
    const { digest, overlay } = doc.value as { digest?: unknown; overlay?: unknown };
    if (typeof digest !== 'string' || !isPlainObject(overlay) || overlay['pack'] !== packId || digestOf(overlay) !== digest) throw damaged('what is stored is not what was approved');
    return { version: doc.version, digest, value: overlay };
  };
  const record = (scope: TenantScope, type: string, actor: ActorRef, pack: string, digest: string, data: JsonObject = {}): Promise<unknown> => ledger.append(scope, { type: `pack.overlay.${type}`, actor, subject: subject(pack, digest), data: { digest, ...data }, occurredAt: at() });
  return { digestOf, at, checked, stored, record, shelf, tryOn };
}
type Kit = ReturnType<typeof kitOf>;

/** Puts an approved overlay into force, only over what the approval named. */
async function applyChange({ storage }: OverlayDeps, { digestOf, at, checked, stored, record }: Kit, scope: TenantScope, change: Parameters<OverlayChangeKind['apply']>[1]): Promise<void> {
  const { pack, digest, replaces } = readChange(change.payload);
  const current = await stored(scope, pack);
  if ((current?.digest ?? null) !== replaces) throw new PlatformError(ErrorCodes.CONFLICT, 'pack overlay: another one took effect since this was approved');
  if (digest === null) {
    if (!current) throw new PlatformError(ErrorCodes.CONFLICT, 'pack overlay: there is none in force');
    await record(scope, 'removed', change.appliedBy, pack, current.digest, { changeId: change.id });
    return void (await storage.documents.delete(scope, OVERLAYS, pack, { ifVersion: current.version }));
  }
  const draft = await storage.documents.get<JsonObject>(scope, DRAFTS, `${pack}.${digest.slice('sha-256:'.length)}`);
  if (!draft) throw new PlatformError(ErrorCodes.NOT_FOUND, 'pack overlay: there is no such proposal');
  const content = draft.value['overlay'];
  if (digestOf(content) !== digest) throw damaged('the proposal is not what was approved');
  // Checked again: the pack may have been replaced by another version since it was proposed.
  const overlay = await checked(scope, content);
  if (overlay.pack !== pack) throw damaged('the proposal is for another pack');
  await record(scope, 'activated', change.appliedBy, pack, digest, { changeId: change.id });
  await storage.documents.put(scope, OVERLAYS, pack, { digest, overlay: overlay as unknown as JsonObject, changeId: change.id, activatedAt: at() }, { ifVersion: current?.version ?? 0 });
}

/** What is wrong with what is stored, in words; a store that does not answer is not that. */
function faultOf(error: unknown): string {
  if (error instanceof PlatformError && (error.code === ErrorCodes.INTEGRITY_FAILED || error.code === ErrorCodes.VALIDATION_FAILED)) return error.message.slice(0, 500);
  throw error;
}

/** Whether the overlay in force still fits each version of its pack that is on the shelf. One tenant's damage is a finding about that tenant, and not the end of the question for all of them. */
async function fitOf({ stored, shelf, tryOn }: Kit, scope: TenantScope, packId: string): Promise<OverlayFit | undefined> {
  let found: Awaited<ReturnType<typeof stored>>;
  let overlay: Overlay;
  try {
    found = await stored(scope, packId);
    if (!found) return undefined;
    overlay = readOverlay(found.value);
  } catch (error) {
    const problem = faultOf(error);
    return { pack: packId, versions: shelf.versions(packId).map(({ version }) => ({ version, fits: false, problem })) };
  }
  const versions = shelf.versions(packId).map((pack) => {
    try {
      tryOn(pack, overlay);
      return { version: pack.version, fits: true };
    } catch (error) {
      if (!(error instanceof PlatformError)) throw error;
      return { version: pack.version, fits: false, problem: error.message.slice(0, 500) };
    }
  });
  return { pack: packId, digest: found.digest, versions };
}

export function createOverlays(deps: OverlayDeps): Overlays {
  const { storage, identity } = deps;
  const kit = kitOf(deps);
  const { digestOf, checked, stored, record } = kit;
  /** By digest, which was compared with the content just before: reading one costs time, and it is asked for on every message. */
  const read = new Map<string, Overlay>();

  return Object.freeze({
    async propose(scope: TenantScope, value: unknown, by: Principal): Promise<OverlayProposal> {
      await identity.authorize(scope, by, PROPOSE);
      const overlay = await checked(scope, value);
      const digest = digestOf(overlay);
      const current = await stored(scope, overlay.pack);
      const actor: ActorRef = by.responsible === undefined ? { kind: by.kind, id: by.id } : { kind: by.kind, id: by.id, onBehalfOf: { kind: by.responsible.kind, id: by.responsible.id } };
      await record(scope, 'proposed', actor, overlay.pack, digest, { packVersion: overlay.packVersion });
      await storage.documents.put(scope, DRAFTS, `${overlay.pack}.${digest.slice('sha-256:'.length)}`, { digest, overlay: overlay as unknown as JsonObject });
      return { overlay, digest, payload: { pack: overlay.pack, digest, replaces: current?.digest ?? null } };
    },
    async active(scope: TenantScope, packId: string): Promise<ActiveOverlay | undefined> {
      const found = await stored(scope, packId);
      if (!found) return undefined;
      let overlay = read.get(found.digest);
      if (!overlay) {
        overlay = deepFreeze(readOverlay(found.value));
        if (read.size >= REMEMBERED) read.clear();
        read.set(found.digest, overlay);
      }
      return { overlay, digest: found.digest };
    },
    async proposals(scope: TenantScope, { limit = 50, cursor }: { readonly limit?: number; readonly cursor?: string } = {}) {
      const page = await storage.documents.query<{ readonly digest: string; readonly overlay: JsonObject }>(scope, DRAFTS, { limit, ...(cursor === undefined ? {} : { cursor }) });
      return { items: page.items.map(({ value }) => ({ pack: String(value.overlay['pack']), digest: value.digest, overlay: value.overlay })), ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
    },
    async proposal(scope: TenantScope, packId: string, digest: string) {
      const content = (await storage.documents.get<JsonObject>(scope, DRAFTS, `${packId}.${digest.slice('sha-256:'.length)}`))?.value['overlay'] as JsonObject | undefined;
      if (content !== undefined && digestOf(content) !== digest) throw damaged('the proposal is not what was proposed');
      return content;
    },
    fit: (scope: TenantScope, packId: string) => fitOf(kit, scope, packId),
    changeKind: Object.freeze({
      kind: OVERLAY_KIND,
      proposePermission: PROPOSE,
      approvePermission: APPROVE,
      breakGlass: false,
      subjectOf: (payload: JsonObject) => {
        const { pack, digest } = readChange(payload);
        return subject(pack, digest);
      },
      apply: (scope: TenantScope, change: Parameters<OverlayChangeKind['apply']>[1]) => applyChange(deps, kit, scope, change),
    }),
  } satisfies Overlays);
}
