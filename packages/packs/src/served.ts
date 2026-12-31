/** From the content of a pack to what the rest of the platform takes: the kernel's contracts, and named sections. */
import { deepFreeze, type ActionBinding, type ActionDef, type JsonObject, type JsonValue } from './kernel.js';
import type { PackContent } from './content.js';
import { ADDED_PREFIX, type ActionDoc, type DisclosureDoc, type FixtureDoc, type WorkflowDoc } from './format.js';
import { hookRef } from './hooks.js';

/** The sections a registry offers, and what each holds. Lists keep the order of the tenant's packs; every item says which `pack` it is from. */
export const SECTIONS = Object.freeze(['agents', 'routing', 'tools', 'workflows', 'rulebook', 'rules', 'disclosures', 'components', 'data-classes', 'knowledge', 'synonyms', 'connections', 'autonomy', 'retention', 'locales'] as const);
export type SectionName = (typeof SECTIONS)[number];

export interface Served {
  readonly actions: ReadonlyMap<string, ActionDef>;
  readonly bindings: ReadonlyMap<string, ActionBinding>;
  readonly fixtures: ReadonlyMap<string, FixtureDoc>;
  readonly lists: Readonly<Record<Exclude<SectionName, 'autonomy' | 'retention' | 'locales'>, readonly JsonObject[]>>;
  readonly manifest: PackContent['manifest'];
}

function defOf(action: ActionDoc, version: string): ActionDef {
  const { routing: _routing, binding: _binding, ui: _ui, personalFields: _personal, plainFields: _plain, slotHints: _hints, notifies: _notifies, handsOver: _handsOver, ...def } = action;
  return { ...def, version };
}

function bindingOf(action: ActionDoc, packId: string, version: string): ActionBinding | undefined {
  const { binding } = action;
  if (!binding) return undefined;
  const { kind, ref = '' } = binding.target;
  return {
    actionId: action.id, version, source: kind,
    target: { kind, ref: kind === 'pack' ? hookRef(packId, ref) : action.id },
    argumentMapping: binding.argumentMapping ?? [], resultMapping: binding.resultMapping ?? [],
    // For a write the pack had to say it. A read needs nobody's approval to run on the pack's own code or data.
    approval: { state: binding.approval?.state ?? 'approved' }, secrets: {},
  };
}

/**
 * One text for each language and occasion: the pack's own, and after it what the tenant adds. So a
 * tenant can say more at the start of a conversation and never takes away what the pack says there.
 */
function told(notices: readonly DisclosureDoc[]): readonly DisclosureDoc[] {
  const found = new Map<string, DisclosureDoc>();
  for (const notice of notices) {
    const key = `${notice.locale} ${notice.show}`;
    const before = found.get(key);
    found.set(key, before ? { ...before, version: `${before.version}+${notice.version}`, text: `${before.text}\n${notice.text}` } : notice);
  }
  return [...found.values()];
}

/** In the words of format 3, so that what follows a workflow knows one word for each step. */
const inWords = (flow: WorkflowDoc): WorkflowDoc => ({ ...flow, steps: flow.steps.map((step) => (step.kind === 'collect' ? { ...step, kind: 'ask' as const } : step)) });

/** `changed`: names the tenant's overlay in the version of every action it touches, so that a receipt says which definition was used. */
export function serve(content: PackContent, shipped: PackContent, overlayDigest: string | undefined): Served {
  const { manifest } = content;
  const own = new Map(shipped.actions.map((action) => [action.id, action]));
  const marked = overlayDigest === undefined ? manifest.version : `${manifest.version}+${overlayDigest.slice('sha-256:'.length, 'sha-256:'.length + 12)}`;
  const versionOf = (action: ActionDoc): string => (own.get(action.id) === action || JSON.stringify(own.get(action.id)) === JSON.stringify(action) ? manifest.version : marked);
  const from = <T extends object>(items: readonly T[]): readonly JsonObject[] => items.map((item) => ({ pack: manifest.id, ...item }) as unknown as JsonObject);
  // What a tenant added runs on its own system, and the pack cannot say what that one counts in.
  const counted = (id: string) => (manifest.currency && !id.startsWith(ADDED_PREFIX) ? { currency: manifest.currency } : {});
  const tools = content.actions.map(({ id, routing, ui, personalFields = [], plainFields = [], slotHints = {}, notifies, handsOver }) => ({ actionId: id, personalFields, plainFields, slotHints, ...counted(id), ...(notifies ? { notifies } : {}), ...(handsOver === undefined ? {} : { handsOver }), ...(ui ? { ui } : {}), ...(routing ? { routing } : {}) }));
  return deepFreeze({
    actions: new Map(content.actions.map((action) => [action.id, deepFreeze(defOf(action, versionOf(action)))])),
    bindings: new Map(content.actions.flatMap((action) => {
      const binding = bindingOf(action, manifest.id, manifest.version);
      return binding ? [[action.id, deepFreeze(binding)] as const] : [];
    })),
    fixtures: new Map(Object.entries(content.fixtures)),
    lists: {
      agents: from(content.agents), routing: from(content.routing), tools: from(tools), workflows: from(content.workflows.map(inWords)), rulebook: from(manifest.rulebook),
      rules: content.rules ? [{ pack: manifest.id, ruleSet: content.rules }] : [],
      disclosures: from(told(manifest.disclosures)), components: from(manifest.components ?? []), 'data-classes': from(manifest.dataClasses ?? []),
      knowledge: from((manifest.knowledgeLanes ?? []).map((id) => ({ id }))), synonyms: from((manifest.synonyms ?? []).map((words) => ({ words }))), connections: from(content.connections),
    },
    manifest,
  });
}

/** The demonstration answer for these arguments: the first case whose values all match, else the default. */
export function answerOf(fixture: FixtureDoc, args: JsonObject): JsonValue {
  const found = fixture.cases?.find(({ when }) => Object.entries(when).every(([name, value]) => Object.hasOwn(args, name) && String(args[name]).toLowerCase() === String(value).toLowerCase()));
  return found?.result ?? fixture.default;
}
