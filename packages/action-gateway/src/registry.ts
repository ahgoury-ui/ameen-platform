/**
 * Configuration that takes effect only through a second person: a tenant's bindings and its
 * connectors. Proposing stores the content under its digest and changes nothing. The content is
 * activated by a change of a registered kind (maker–checker, kept by the policy module), which
 * names the digest it activates and what it replaces; it is applied only over exactly that state.
 * Every step is written to the ledger before it takes effect.
 */
import { ErrorCodes, type ActorRef, type JsonObject, type PageOptions, type Principal, type TenantScope } from '@ameen/kernel';
import { digestOf, fail, invalid, iso, isRecord, isText, keyOf } from './common.js';
import type { Deps } from './types.js';

/**
 * A kind of change that needs a second person. The same shape as the policy module's `ChangeKind`,
 * so the composition root registers it with `approvals.register`; this package does not import
 * a neighbour's implementation for it.
 */
export interface ApprovalKind {
  readonly kind: string;
  readonly proposePermission: string;
  readonly approvePermission: string;
  readonly breakGlass: boolean;
  subjectOf(payload: JsonObject): string;
  apply(scope: TenantScope, change: { readonly id: string; readonly subject: string; readonly payload: JsonObject; readonly appliedBy: ActorRef }): Promise<void>;
}

export interface Proposal {
  readonly id: string;
  /** `sha-256:` digest of the canonical JSON of the content. */
  readonly digest: string;
  /** The content of the change request to submit for approval. */
  readonly payload: JsonObject;
}

export interface ApprovedEntry<T> {
  readonly value: T;
  readonly digest: string;
  readonly state: 'approved' | 'revoked';
  /** The change request that activated it. */
  readonly changeId: string;
  readonly decidedAt: string;
}

export interface Registry<T> {
  /** Stores the content as a proposal. Needs `config.propose`. Nothing takes effect. */
  propose(scope: TenantScope, value: T, by: Principal): Promise<Proposal>;
  /** What was proposed for an id, by its digest, for whoever decides on it. */
  proposal(scope: TenantScope, id: string, digest: string): Promise<T | undefined>;
  /** What is in force for the id, checked against its digest. `integrity_failed` when the stored content no longer matches. */
  active(scope: TenantScope, id: string): Promise<ApprovedEntry<T> | undefined>;
  /** Everything that was ever in force, in no order that means anything. */
  list(scope: TenantScope, options?: PageOptions): Promise<{ readonly items: readonly (ApprovedEntry<T> & { readonly id: string })[]; readonly cursor?: string }>;
  /** Takes what is in force out of use. Needs `config.propose`; it only takes away, so one person may. */
  revoke(scope: TenantScope, id: string, by: Principal): Promise<boolean>;
  readonly changeKind: ApprovalKind;
}

export interface RegistrySpec<T> {
  /** `binding` or `connector`: used in ledger entry types and subjects. */
  readonly name: string;
  readonly collection: string;
  readonly kind: string;
  idOf(value: T): string;
  /** Returns the content in its stored form. `validation_failed` for anything else. */
  check(value: unknown): T;
}

interface StoredActive {
  readonly id: string;
  readonly digest: string;
  readonly value: JsonObject;
  readonly state: 'approved' | 'revoked';
  readonly changeId: string;
  readonly decidedAt: string;
}

const PROPOSE = 'config.propose';
const APPROVE = 'config.approve';

function actorOf(principal: Principal): ActorRef {
  const behind = principal.responsible;
  return behind === undefined ? { kind: principal.kind, id: principal.id } : { kind: principal.kind, id: principal.id, onBehalfOf: { kind: behind.kind, id: behind.id } };
}

interface Replaces {
  readonly digest: string;
  readonly state: string;
}

/** `digest: null` takes the tenant's own entry away altogether, so that a binding of the pack holds again. */
function readPayload(payload: JsonObject): { id: string; digest: string | null; replaces: Replaces | null } {
  const { id, digest, replaces } = payload as Record<string, unknown>;
  const fits = isRecord(payload) && Object.keys(payload).every((key) => ['id', 'digest', 'replaces'].includes(key)) && isText(id, 256) && (digest === null ? isRecord(replaces) : isText(digest, 128) && digest.startsWith('sha-256:'));
  const replaced = replaces === null || (isRecord(replaces) && isText(replaces['digest'], 128) && (replaces['state'] === 'approved' || replaces['state'] === 'revoked'));
  if (!fits || !replaced) throw invalid('change_payload_invalid');
  return { id: id as string, digest: digest as string | null, replaces: replaces as Replaces | null };
}

/** What the operations of one registry share. */
interface Kit<T> {
  readonly deps: Deps;
  readonly spec: RegistrySpec<T>;
  readonly drafts: string;
  digestText(value: unknown): string;
  docId(id: string): string;
  subject(id: string, digest: string): string;
  record(scope: TenantScope, type: string, actor: ActorRef, id: string, digest: string, data?: JsonObject): Promise<unknown>;
  stored(scope: TenantScope, id: string): Promise<{ version: number; active: StoredActive } | undefined>;
}

function kitOf<T>(deps: Deps, spec: RegistrySpec<T>): Kit<T> {
  const { storage, crypto, ledger, clock } = deps;
  const digestText = (value: unknown): string => crypto.formatDigest(digestOf(crypto, value));
  const docId = (id: string): string => keyOf(crypto, spec.name, id);
  const subject = (id: string, digest: string): string => `${spec.name}:${id.slice(0, 256)}@${digest}`;
  return {
    deps,
    spec,
    drafts: `${spec.collection}.drafts`,
    digestText,
    docId,
    subject,
    record: (scope, type, actor, id, digest, data = {}) => ledger.append(scope, { type: `action.${spec.name}.${type}`, actor, subject: subject(id, digest), data: { digest, ...data }, occurredAt: iso(clock.now()) }),
    async stored(scope, id) {
      const doc = await storage.documents.get<JsonObject>(scope, spec.collection, docId(id));
      if (!doc) return undefined;
      const active = doc.value as unknown as StoredActive;
      if (active.id !== id || !isRecord(active.value) || digestText(active.value) !== active.digest || (active.state !== 'approved' && active.state !== 'revoked')) {
        throw fail(ErrorCodes.INTEGRITY_FAILED, `${spec.name}_record_changed`);
      }
      return { version: doc.version, active };
    },
  };
}

/** A stored proposal, and only if it is still the content its digest names. */
async function readProposal<T>({ deps, spec, drafts, docId, digestText }: Kit<T>, scope: TenantScope, id: string, digest: string): Promise<T | undefined> {
  const draft = await deps.storage.documents.get<JsonObject>(scope, drafts, `${docId(id)}.${digest.slice('sha-256:'.length)}`);
  if (!draft) return undefined;
  if (digestText(draft.value['value']) !== digest) throw fail(ErrorCodes.INTEGRITY_FAILED, 'proposal_changed');
  return spec.check(draft.value['value']);
}

/** Puts an approved change into force: the stored proposal, and only over the state the approval named. */
async function applyChange<T>(kit: Kit<T>, scope: TenantScope, change: Parameters<ApprovalKind['apply']>[1]): Promise<void> {
  const { spec, deps } = kit;
  const { id, digest, replaces } = readPayload(change.payload);
  const value = digest === null ? undefined : await readProposal(kit, scope, id, digest);
  if (digest !== null && value === undefined) throw fail(ErrorCodes.NOT_FOUND, 'proposal_missing');
  const current = await kit.stored(scope, id);
  const inForce = current ? { digest: current.active.digest, state: current.active.state } : null;
  if (inForce?.digest !== replaces?.digest || inForce?.state !== replaces?.state) throw fail(ErrorCodes.CONFLICT, 'state_changed_since_approval');
  if (digest === null) {
    if (!current) throw fail(ErrorCodes.CONFLICT, 'state_changed_since_approval');
    await kit.record(scope, 'removed', change.appliedBy, id, current.active.digest, { changeId: change.id });
    return void (await deps.storage.documents.delete(scope, spec.collection, kit.docId(id), { ifVersion: current.version }));
  }
  if (value === undefined || spec.idOf(value) !== id) throw fail(ErrorCodes.INTEGRITY_FAILED, 'proposal_changed');
  await kit.record(scope, 'activated', change.appliedBy, id, digest, { changeId: change.id });
  const next: StoredActive = { id, digest, value: value as unknown as JsonObject, state: 'approved', changeId: change.id, decidedAt: iso(deps.clock.now()) };
  await deps.storage.documents.put(scope, spec.collection, kit.docId(id), next as unknown as JsonObject, { ifVersion: current?.version ?? 0 });
}

export function createRegistry<T extends object>(deps: Deps, spec: RegistrySpec<T>): Registry<T> {
  const { storage, clock } = deps;
  const kit = kitOf(deps, spec);
  const authorise = async (scope: TenantScope, by: Principal): Promise<void> => {
    if (!deps.identity) throw fail(ErrorCodes.FORBIDDEN, 'identity_missing');
    await deps.identity.authorize(scope, by, PROPOSE);
  };

  return {
    async propose(scope, input, by) {
      await authorise(scope, by);
      const value = spec.check(input);
      const id = spec.idOf(value);
      const digest = kit.digestText(value);
      const current = await kit.stored(scope, id);
      await kit.record(scope, 'proposed', actorOf(by), id, digest);
      await storage.documents.put(scope, kit.drafts, `${kit.docId(id)}.${digest.slice('sha-256:'.length)}`, { id, digest, value: value as unknown as JsonObject, proposedBy: actorOf(by) as unknown as JsonObject, proposedAt: iso(clock.now()) });
      return { id, digest, payload: { id, digest, replaces: current ? { digest: current.active.digest, state: current.active.state } : null } };
    },
    proposal: (scope, id, digest) => readProposal(kit, scope, id, digest),
    async active(scope, id) {
      const found = await kit.stored(scope, id);
      if (!found) return undefined;
      const { digest, state, changeId, decidedAt } = found.active;
      return { value: spec.check(found.active.value), digest, state, changeId, decidedAt };
    },
    async list(scope, options = {}) {
      const page = await storage.documents.query<JsonObject>(scope, spec.collection, options);
      const items = page.items.map(({ value }) => {
        const { id, digest, state, changeId, decidedAt, value: content } = value as unknown as StoredActive;
        if (kit.digestText(content) !== digest) throw fail(ErrorCodes.INTEGRITY_FAILED, `${spec.name}_record_changed`);
        return { id, value: spec.check(content), digest, state, changeId, decidedAt };
      });
      return { items, ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
    },
    async revoke(scope, id, by) {
      await authorise(scope, by);
      const current = await kit.stored(scope, id);
      if (!current || current.active.state !== 'approved') return false;
      await kit.record(scope, 'revoked', actorOf(by), id, current.active.digest);
      await storage.documents.put(scope, spec.collection, kit.docId(id), { ...current.active, state: 'revoked' } as unknown as JsonObject, { ifVersion: current.version });
      return true;
    },
    changeKind: Object.freeze({
      kind: spec.kind,
      proposePermission: PROPOSE,
      approvePermission: APPROVE,
      breakGlass: false,
      subjectOf: (payload: JsonObject) => {
        const { id, digest } = readPayload(payload);
        return kit.subject(id, digest ?? 'none');
      },
      apply: (scope: TenantScope, change: Parameters<ApprovalKind['apply']>[1]) => applyChange(kit, scope, change),
    }),
  };
}
