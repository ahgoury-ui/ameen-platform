/** What the routes of the wizard ask for: a draft with what is still open in it, its trial, and its way to a second person. */
import type { ConnectorDef, JsonObject, JsonValue, Principal, TenantScope, ActionBinding, ActionDef } from '@ameen/kernel';
import { CONNECTOR_KIND, type ImportedOperation } from '@ameen/action-gateway';
import { currentTenant, isPlatformError, ErrorCodes } from '@ameen/kernel';
import { applyOverlay, createShelf, readOverlay, type LoadedPack, type Overlay } from '@ameen/packs';
import { checkRuleSet, type ChangeRequest } from '@ameen/policy';
import type { Part } from '../bundle/part.js';
import { listOf } from '../bundle/part.js';
import type { ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { digestText } from '../kinds.js';
import { resultsOf } from './classify.js';
import { compileDraft, connectorOf, departures, type Compiled, type CompiledAction, type Problem, type State } from './compile.js';
import { plain, type Choice, type Draft } from './draft.js';
import { explained } from './explain.js';
import { createPublishing, CONNECT_KIND, type Publishing } from './publish.js';
import { sampleOf, type SandboxInput, type SandboxReply, type SandboxTurn } from './sandbox.js';
import { createDrafts, type Drafts, type Kept } from './store.js';

export interface Preview {
  readonly from: 'sample' | 'system';
  readonly result: JsonValue;
  /** Fields of a real answer nobody had described, with a proposal for each. */
  readonly found: JsonObject;
}

export interface Connecting {
  readonly drafts: Drafts;
  readonly publishing: Publishing;
  /** The tenant's packs, with what a choice of agent and language needs. */
  packs(): readonly JsonObject[];
  packOf(id: string): LoadedPack;
  /** The draft with everything somebody has to settle before it can be sent for approval. */
  look(scope: TenantScope, kept: Kept): Promise<JsonObject>;
  preview(scope: TenantScope, by: Principal, id: string, ask: { readonly operation: string; readonly args: JsonObject; readonly customerId?: string; readonly real: boolean }): Promise<Preview>;
  chat(scope: TenantScope, id: string, talk: { readonly turns: readonly SandboxTurn[]; readonly locale: string; readonly signedIn: boolean }): Promise<readonly SandboxReply[]>;
  /** Asks a second person for the connection alone, with the reads that may then be tried on it. */
  askConnection(scope: TenantScope, by: Principal, id: string, version: number, reason: string): Promise<ChangeRequest>;
  /** Asks a second person for all of it. */
  submit(scope: TenantScope, by: Principal, id: string, version: number, reason: string): Promise<ChangeRequest>;
}

/** What a trial may leave open: how it is called, what customers say, and that somebody looked. */
const OPEN_IN_TRIAL: ReadonlySet<string> = new Set(['not_reviewed', 'phrase_missing', 'phrase_unusable', 'title_missing', 'nothing_shown', 'action_taken', 'agent_missing']);

/** An action as the gateway takes it, without what is for the runtime. */
export function definitionOf({ definition }: CompiledAction): ActionDef {
  const { personalFields: _personal, plainFields: _plain, routing: _routing, binding: _binding, ui: _ui, slotHints: _hints, ...def } = definition;
  return { ...def, version: 'draft' } as ActionDef;
}

function described(operation: ImportedOperation, choice: Choice, action: CompiledAction): JsonObject {
  const { slots, confirmation, resultMasking } = action.definition;
  return plain({
    operation: operation.name, action: action.id, does: choice.access, riskTier: choice.risk, confirmation, departures: departures(operation, choice),
    calls: operation.rest ? `${operation.rest.method} ${operation.rest.path}` : `tool ${operation.name}`, described: { title: operation.title, description: operation.description, notes: operation.notes },
    phrases: choice.phrases, asksFor: slots.filter(({ bind }) => bind === undefined).map(({ name }) => name), customerFrom: slots.some(({ bind }) => bind !== undefined) ? 'sign-in' : 'nobody',
    shows: Object.entries(choice.results).filter(([, { use }]) => use !== 'leave_out').map(([from, { name, use, personal }]) => ({ from, as: name, masked: use === 'mask', personal })), masks: resultMasking.length,
  }) as JsonObject;
}

/** What every request needs: the packs, and the draft as the configuration it stands for. */
function kitOf(deps: ControlPlaneDeps, publishing: Publishing) {
  const { gateway } = deps;
  const shelf = createShelf(deps.packs);
  const installed = (): readonly LoadedPack[] => currentTenant().packIds.flatMap((reference) => shelf.find(reference) ?? []);
  const packOf = (id: string): LoadedPack => {
    const pack = installed().find((one) => one.id === id);
    if (!pack) throw invalid('this tenant does not have that pack; the operator of the platform installs packs');
    return pack;
  };
  const versionOf = (value: unknown): string => digestText(deps, plain(value)).slice('sha-256:'.length, 'sha-256:'.length + 16).replace(/[^A-Za-z0-9]/g, '0');
  const compile = async (scope: TenantScope, draft: Draft): Promise<{ readonly state: State; readonly compiled: Compiled; readonly pack: LoadedPack }> => {
    const [state, pack] = [await publishing.state(scope), packOf(draft.pack)];
    return { state, pack, compiled: compileDraft({ draft, pack, state, versionOf }) };
  };
  /** What the modules that will take it say of it now, so that nobody approves what could not be put in force. */
  const refusals = ({ connector, actions, wanted }: Compiled, pack: LoadedPack): readonly Problem[] => {
    const tried = (code: string, run: () => void): readonly Problem[] => {
      try {
        run();
        return [];
      } catch (error) {
        if (!isPlatformError(error) || error.code === ErrorCodes.INTERNAL) throw error;
        return [{ code, field: error.message.slice(0, 400) }];
      }
    };
    return [
      ...(connector ? tried('connection_refused', () => gateway.explore.check(connector, actions.map(({ binding }) => binding))) : []),
      ...tried('actions_refused', () => void applyOverlay(pack.content, overlayOf(wanted, pack), new Set(pack.hooks.keys()))),
      ...(wanted.policies === null ? [{ code: 'rules_missing' }] : checkRuleSet(wanted.policies).slice(0, 1).map(() => ({ code: 'rules_refused' }))),
    ];
  };
  const inputOf = ({ connector, actions, wanted }: Compiled, draft: Draft, pack: LoadedPack): SandboxInput => ({
    tenant: currentTenant(), overlay: overlayOf(wanted, pack), rules: wanted.policies as JsonObject | null,
    // Only what the draft is about: in the sandbox the tenant's other systems are not there.
    connectors: connector ? [connector] : [], bindings: actions.map(({ binding }) => binding as ActionBinding),
    samples: Object.fromEntries((draft.source?.operations ?? []).flatMap((operation) => (draft.choices[operation.name]?.use ? [[`${connector?.id ?? ''}/${operation.name}`, sampleOf(operation, draft.choices[operation.name] as Choice)]] : []))),
  });
  return { installed, packOf, compile, refusals, inputOf };
}

function packView({ id, version, content: { manifest, agents } }: LoadedPack): JsonObject {
  return plain({
    id, version, name: manifest.displayName, description: manifest.description, locales: manifest.locales, defaultLocale: manifest.defaultLocale, notices: manifest.disclosures.map(({ locale, text }) => ({ locale, text })),
    agents: agents.map((agent) => ({ id: agent.id, name: agent.displayName, changes: agent.ceiling === 'L3', subAgents: agent.subAgents.map((sub) => ({ id: sub.id, name: sub.displayName })) })),
  }) as JsonObject;
}

function onlyOne(draft: Draft, operation: string): Draft {
  const choice = draft.choices[operation];
  if (!choice || !draft.source?.operations.some(({ name }) => name === operation)) throw invalid('the draft has no such operation');
  return { ...draft, choices: { [operation]: { ...choice, use: true } } };
}

/** The two requests for a second person. Each is for the draft exactly as whoever asks has seen it. */
function requestsOf(deps: ControlPlaneDeps, { compile, refusals }: ReturnType<typeof kitOf>, drafts: Drafts, publishing: Publishing): Pick<Connecting, 'askConnection' | 'submit'> {
  const { gateway, policy: { approvals } } = deps;
  const submitted = async (scope: TenantScope, id: string, version: number): Promise<Draft> => {
    const kept = await drafts.get(scope, id);
    if (kept.version !== version) throw invalid('the draft was changed since it was looked at');
    return kept.draft;
  };
  return {
    async askConnection(scope, by, id, version, reason) {
      const draft = await submitted(scope, id, version);
      if (!draft.connection) throw invalid('the draft names no connection');
      const reads = (draft.source?.operations ?? []).flatMap((operation): (readonly [ImportedOperation, Choice])[] => ((choice) => (choice?.use && choice.reviewed && choice.access === 'read' ? [[operation, choice]] : []))(draft.choices[operation.name]));
      const now = listOf((await publishing.state(scope)).connectors).find((item) => item['id'] === draft.connection?.id)?.['value'] as JsonObject | undefined;
      const { payload } = await explained(gateway.connectors.propose(scope, connectorOf(draft.connection, reads, now) as ConnectorDef, by));
      return approvals.submit(scope, { kind: CONNECTOR_KIND, payload, reason, maker: by });
    },
    async submit(scope, by, id, version, reason) {
      const draft = await submitted(scope, id, version);
      const { compiled, state, pack } = await compile(scope, draft);
      const [problem] = compiled.problems.length > 0 ? compiled.problems : refusals(compiled, pack);
      if (problem) throw invalid(`the draft is not ready: ${problem.code}`);
      const operations = new Map((draft.source?.operations ?? []).map((operation) => [operation.name, operation]));
      const summary = plain({ title: draft.title, preparedBy: draft.updatedBy, describedBy: draft.source?.title ?? '', system: compiled.connector?.location ?? '', credential: compiled.connector?.credentialRef ?? null, actions: compiled.actions.map((action) => described(operations.get(action.operation) as ImportedOperation, draft.choices[action.operation] as Choice, action)) }) as JsonObject;
      return approvals.submit(scope, { kind: CONNECT_KIND, payload: await publishing.plan(scope, id, summary, state, compiled.wanted), reason, maker: by });
    },
  };
}

export function createConnecting(deps: ControlPlaneDeps, parts: readonly Part[]): Connecting {
  const { gateway, sandbox } = deps;
  const drafts = createDrafts(deps);
  const publishing = createPublishing(deps, parts);
  const kit = kitOf(deps, publishing);
  const { packOf, compile, refusals, inputOf } = kit;
  return Object.freeze({
    drafts, publishing, packOf,
    packs: () => kit.installed().map(packView),
    async look(scope: TenantScope, { draft, version }: Kept) {
      const { compiled, pack } = await compile(scope, draft);
      const problems = compiled.problems.length > 0 ? compiled.problems : refusals(compiled, pack);
      const approved = compiled.connector !== null && refusals({ ...compiled, actions: [] }, pack).every(({ code }) => code !== 'connection_refused') && (await gateway.explore.inForce(scope, compiled.connector));
      return plain({ draft, version, problems, connectionApproved: approved }) as JsonObject;
    },
    async preview(scope, by, id, { operation, args, customerId, real }) {
      const { draft } = await drafts.get(scope, id);
      const one = onlyOne(draft, operation);
      const { compiled, pack } = await compile(scope, one);
      const [action] = compiled.actions;
      const stops = compiled.problems.find(({ code }) => !OPEN_IN_TRIAL.has(code));
      if (!action || !compiled.connector || stops) throw invalid(`this operation cannot be tried yet: ${stops?.code ?? 'connection_missing'}`);
      const read = { action: definitionOf(action), args };
      // What the import itself made of it, as it is stored: not what the person who asks says of it now.
      const proposed = draft.source?.operations.find(({ name }) => name === operation)?.access;
      const trial = real
        ? await explained(gateway.explore.read(scope, { tenant: currentTenant(), connector: compiled.connector, binding: action.binding, ...read, ...(proposed ? { proposed } : {}), ...(customerId === undefined ? {} : { customerId }), by: { kind: by.kind, id: by.id } }))
        : await sandbox.preview(inputOf(compiled, one, pack), read);
      const have = one.choices[operation]?.results ?? {};
      const found = resultsOf(trial.fields.filter(({ pointer }) => pointer !== '' && !Object.hasOwn(have, pointer)).map(({ pointer }) => ({ pointer, name: pointer.split('/').filter((token) => token !== '*').at(-1) ?? '' })), have);
      return { from: real ? 'system' : 'sample', result: trial.result, found: plain(Object.fromEntries(Object.entries(found).filter(([pointer]) => !Object.hasOwn(have, pointer)))) as JsonObject };
    },
    async chat(scope, id, talk) {
      const { draft } = await drafts.get(scope, id);
      const { compiled, pack } = await compile(scope, draft);
      const [problem] = compiled.problems.filter(({ code }) => code !== 'not_reviewed').concat(compiled.problems.length > 0 ? [] : refusals(compiled, pack));
      if (problem) throw invalid(`the draft cannot be tried yet: ${problem.code}`);
      return sandbox.chat(inputOf(compiled, draft, pack), talk);
    },
    ...requestsOf(deps, kit, drafts, publishing),
  } satisfies Connecting);
}

function overlayOf(wanted: State, pack: LoadedPack): Overlay {
  return readOverlay(listOf(wanted.overlays).find((item) => item['pack'] === pack.id));
}
