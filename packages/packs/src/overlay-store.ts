/**
 * Where tenants' overlays are kept, and how one takes effect. Proposing stores the overlay under
 * its digest and changes nothing. It is activated by a change of a registered kind, which a second
 * person approves (the policy module's approvals): the change names the digest and what it
 * replaces, and is applied only over exactly that. Every step is on the ledger before it counts.
 */
import {
  ErrorCodes, PlatformError, canonicalJson, deepFreeze, isPlainObject,
  type ActorRef, type AuditLedgerPort, type Clock, type CryptoRegistry, type IdentityPort, type JsonObject, type Principal, type StoragePort, type TenantScope,
} from './kernel.js';
import type { LoadedPack } from './loader.js';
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

export interface Overlays {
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
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
}

interface Change {
  readonly pack: string;
  readonly digest: string;
  readonly replaces: string | null;
}

const invalid = (detail: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `pack overlay: ${detail}`);
const damaged = (detail: string): PlatformError => new PlatformError(ErrorCodes.INTEGRITY_FAILED, `pack overlay: ${detail}`);

function readChange(payload: JsonObject): Change {
  const { pack, digest, replaces } = payload as Record<string, unknown>;
  const isDigest = (value: unknown): value is string => typeof value === 'string' && /^sha-256:[A-Za-z0-9_-]{43}$/.test(value);
  if (Object.keys(payload).sort().join() !== 'digest,pack,replaces' || typeof pack !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(pack) || !isDigest(digest) || (replaces !== null && !isDigest(replaces))) throw invalid('this is not a change of an overlay');
  return { pack, digest, replaces };
}

const subject = (pack: string, digest: string): string => `overlay:${pack}@${digest}`;

/** What proposing, reading and applying share. */
function kitOf(deps: OverlayDeps) {
  const { storage, ledger, crypto, clock } = deps;
  const packs = new Map(deps.packs.map((pack) => [pack.id, pack]));
  const digestOf = (value: unknown): string => crypto.formatDigest(crypto.hash('sha-256', canonicalJson(value)));
  const at = (): string => new Date(clock.now()).toISOString();

  const checked = (value: unknown): Overlay => {
    const overlay = readOverlay(value);
    const pack = packs.get(overlay.pack);
    if (!pack) throw invalid(`the pack ${overlay.pack} is not loaded`);
    applyOverlay(pack.content, overlay, new Set(pack.hooks.keys()), deps);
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
  return { digestOf, at, checked, stored, record };
}
type Kit = ReturnType<typeof kitOf>;

/** Puts an approved overlay into force, only over what the approval named. */
async function applyChange({ storage }: OverlayDeps, { digestOf, at, checked, stored, record }: Kit, scope: TenantScope, change: Parameters<OverlayChangeKind['apply']>[1]): Promise<void> {
  const { pack, digest, replaces } = readChange(change.payload);
  const draft = await storage.documents.get<JsonObject>(scope, DRAFTS, `${pack}.${digest.slice('sha-256:'.length)}`);
  if (!draft) throw new PlatformError(ErrorCodes.NOT_FOUND, 'pack overlay: there is no such proposal');
  const content = draft.value['overlay'];
  if (digestOf(content) !== digest) throw damaged('the proposal is not what was approved');
  // Checked again: the pack may have been replaced by another version since it was proposed.
  const overlay = checked(content);
  if (overlay.pack !== pack) throw damaged('the proposal is for another pack');
  const current = await stored(scope, pack);
  if ((current?.digest ?? null) !== replaces) throw new PlatformError(ErrorCodes.CONFLICT, 'pack overlay: another one took effect since this was approved');
  await record(scope, 'activated', change.appliedBy, pack, digest, { changeId: change.id });
  await storage.documents.put(scope, OVERLAYS, pack, { digest, overlay: overlay as unknown as JsonObject, changeId: change.id, activatedAt: at() }, { ifVersion: current?.version ?? 0 });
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
      const overlay = checked(value);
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
