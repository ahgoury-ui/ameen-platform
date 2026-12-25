/** A small pack that is valid, ways to spoil it, and the ports the package needs, in memory. */
import { ErrorCodes, PlatformError, createManualClock, cryptoRegistry, tenantIdOf, type AuditEntry, type DocumentStore, type JsonObject, type Principal, type StoredDocument, type TenantId, type TenantScope } from '@ameen/kernel';
import { SIGNATURE_FILE, createPackLoader, signPack, type HookModules, type LoadedPack, type PackHook, type TrustPolicy } from '../src/index.js';

/** A pack as parsed JSON, by path; anything that is not JSON is text. */
export type Tree = Record<string, any>;

const both = (en: string): JsonObject => ({ en, ar: `${en} (ar)` });
const read = { access: 'read', riskTier: 'low', minStrategyLevel: 'L1', maxAutonomy: 'L3', confirmation: 'never', dataClassification: 'personal', idempotent: true };
const write = { access: 'write', riskTier: 'medium', minStrategyLevel: 'L3', maxAutonomy: 'L3', confirmation: 'always', dataClassification: 'personal', idempotent: false };
const customer = { name: 'customerId', type: 'string', required: true, description: 'Whose', bind: 'customer.id' };

export function samplePack(): Tree {
  return structuredClone({
    'pack.json': {
      format: 2, id: 'shop', version: '1.0.0', displayName: both('Shop'), description: 'A sample.', locales: ['en', 'ar'], defaultLocale: 'en', autonomy: { ceiling: 'L3' },
      disclosures: ['en', 'ar'].map((locale) => ({ version: '1', locale, text: `An assistant (${locale}).`, show: 'conversation_start' })),
      retention: { rules: { ledger: 1000, transcripts: 100 } }, rulebook: [{ id: 'human', text: both('A request for a person is granted.') }],
      components: [{ id: 'info_card', version: 1 }], maskedFields: ['cardNumber'],
      evals: [{ id: 'routing', kind: 'routing', threshold: 1, description: 'Where queries go.' }, { id: 'slots', kind: 'slot_fill', threshold: 1, description: 'Questions.' }],
    },
    'agents/orders.json': {
      id: 'orders', displayName: both('Orders'), description: 'Orders.', ceiling: 'L3', routing: { patterns: ['order'], weight: 3 },
      subAgents: [{ id: 'status', displayName: both('Status'), routing: { patterns: ['where'], weight: 3 }, actions: ['orders.track', 'orders.list'] }, { id: 'changes', displayName: both('Changes'), routing: { patterns: ['cancel'], weight: 3 }, actions: ['orders.cancel', 'orders.advise'] }],
    },
    'actions/orders.json': {
      actions: [
        { id: 'orders.list', title: both('My orders'), description: 'Lists orders.', ...read, slots: [customer], resultMasking: [], binding: { target: { kind: 'fixture' } } },
        {
          id: 'orders.track', title: both('Track'), description: 'Where an order is.', ...read, slots: [customer, { name: 'order', type: 'string', required: true, description: 'Which', prompt: both('Which order?') }],
          resultMasking: [{ path: '/card/cardNumber', strategy: 'partial', keepLast: 4 }], ui: { component: 'info_card', version: 1 }, routing: { patterns: ['track'], weight: 4 }, personalFields: ['courier'], plainFields: ['stage'],
          slotHints: { order: { patterns: [{ pattern: '\\b(o-\\d{1,6})\\b' }], options: { action: 'orders.list', path: '/orders/*/id' } } }, binding: { target: { kind: 'fixture' } },
        },
        {
          id: 'orders.cancel', title: both('Cancel'), description: 'Cancels.', ...write, slots: [customer, { name: 'order', type: 'string', required: true, description: 'Which', prompt: both('Which order?') }, { name: 'amount', type: 'amount', required: false, description: 'How much', maximum: 500 }, { name: 'reason', type: 'enum', required: false, description: 'Why', values: ['late', 'other'] }],
          resultMasking: [], binding: { target: { kind: 'fixture' }, approval: { state: 'approved' } },
        },
        { id: 'orders.advise', title: both('Advise'), description: 'Advises.', ...read, dataClassification: 'public', slots: [], resultMasking: [], timeoutMs: 5000, binding: { target: { kind: 'pack', ref: 'advise' } } },
      ],
    },
    'fixtures/orders.json': {
      fixtures: {
        'orders.list': { default: { orders: [{ id: 'o-1' }, { id: 'o-2' }] } },
        'orders.track': { default: { stage: 'packed', card: { cardNumber: '4000000000000002' } }, cases: [{ when: { order: 'o-2' }, result: { stage: 'sent' } }] },
        'orders.cancel': { default: { state: 'cancelled' } },
      },
    },
    'routing.json': { rules: [{ id: 'person', reason: 'A person was asked for.', all: ['\\bhuman\\b'], agent: 'orders', subAgent: 'changes', locked: true }, { id: 'cancel', reason: 'Says cancel.', all: ['cancel'], none: ['policy'], agent: 'orders', subAgent: 'changes', action: 'orders.cancel' }] },
    'rules.json': { schema: 1, version: 'shop-1', rules: [{ id: 'orders', when: { field: 'action.id', op: 'starts_with', value: 'orders.' }, effect: 'allow' }] },
    'data/advice.json': { text: 'Order early.' },
    'workflows/cancel.json': {
      id: 'cancel', title: both('Cancel an order'), description: 'Asks which and cancels it.', start: 'ask',
      steps: [
        { id: 'ask', kind: 'collect', slots: [{ name: 'order', type: 'string', required: true, description: 'Which', prompt: both('Which order?') }], next: 'do' },
        { id: 'do', kind: 'action', action: 'orders.cancel', arguments: { order: { from: '/ask/order' } }, next: 'done', onFailure: 'person' },
        { id: 'done', kind: 'end', text: both('Done.') }, { id: 'person', kind: 'handoff', queue: 'service' },
      ],
    },
    'connections/system.json': { id: 'system', displayName: both('Order system'), kind: 'rest', description: 'A template.', operations: { getOrder: { method: 'GET', path: '/orders/{order}' } }, bindings: [{ actionId: 'orders.track', operation: 'getOrder', argumentMapping: [{ to: '/path/order', from: '/order' }], resultMapping: [{ to: '/stage', from: '/stage' }, { to: '/card', from: '/payment/card' }], resultMasking: [{ path: '/payment/card/pan', strategy: 'partial', keepLast: 4 }] }] },
    'evals/routing.jsonl': '{"id":"r-1","query":"where is my order","expect":{"agent":"orders","subAgent":"status","action":"orders.track"}}\n{"id":"r-2","query":"hi","reject":{"action":"orders.cancel"},"allowNoRoute":true}\n',
    'evals/slots.jsonl': '{"id":"s-1","turns":[{"say":"cancel an order","expect":{"state":"asking","action":"orders.cancel","slot":"order"}},{"fill":{"slot":"order","value":"o-1"},"expect":{"confirmation":true}}]}\n',
    'hooks/index.ts': 'export {};\n',
    'README.md': '# Shop\n',
  });
}

export const HOOKS: HookModules = {
  shop: { pack: 'shop', version: '1.0.0', create: (tables): Record<string, PackHook> => ({ advise: async () => ({ advice: (tables['advice'] as { text: string }).text }) }) },
};

export function filesOf(tree: Tree): Map<string, string> {
  return new Map(Object.entries(tree).map(([path, value]) => [path, typeof value === 'string' ? value : JSON.stringify(value, null, 2)]));
}

export const KEYS = cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'release-1' });
export const TRUST: TrustPolicy = { keys: [cryptoRegistry.exportPublicKey(KEYS.publicKey)] };

/** The files with a signature over them. */
export function signed(tree: Tree, identity = { id: String(tree['pack.json']?.id), version: String(tree['pack.json']?.version) }): Map<string, string> {
  const files = filesOf(tree);
  files.set(SIGNATURE_FILE, JSON.stringify(signPack(cryptoRegistry, identity, files, [KEYS.privateKey])));
  return files;
}

export const loadTree = (tree: Tree, hooks: HookModules = HOOKS): LoadedPack => createPackLoader({ trust: TRUST, hooks }).loadFiles(signed(tree), String(tree['pack.json']?.id));

export const codeOf = (code: string, message?: RegExp) => (error: unknown): boolean => {
  if (!(error instanceof PlatformError) || error.code !== code || (message && !message.test(error.message))) throw error;
  return true;
};

const conflict = (): PlatformError => new PlatformError(ErrorCodes.CONFLICT, 'version');

/** Documents by tenant, as the kernel's port promises. */
export class FakeDocuments {
  readonly rows = new Map<string, StoredDocument>();
  key(scope: TenantScope, collection: string, id: string): string {
    return JSON.stringify([tenantIdOf(scope), collection, id]);
  }
  readonly documents = {
    get: async (scope: TenantScope, collection: string, id: string) => structuredClone(this.rows.get(this.key(scope, collection, id))),
    put: async (scope: TenantScope, collection: string, id: string, value: JsonObject, options: { ifVersion?: number } = {}) => {
      const key = this.key(scope, collection, id);
      const version = this.rows.get(key)?.version ?? 0;
      if (options.ifVersion !== undefined && options.ifVersion !== version) throw conflict();
      const row = { id, value: structuredClone(value), version: version + 1, createdAt: '', updatedAt: '' };
      this.rows.set(key, row);
      return row;
    },
    delete: async (scope: TenantScope, collection: string, id: string) => this.rows.delete(this.key(scope, collection, id)),
    query: async (scope: TenantScope, collection: string) => {
      const mine = JSON.stringify([tenantIdOf(scope), collection]).slice(0, -1);
      return { items: [...this.rows].filter(([key]) => key.startsWith(`${mine},`)).map(([, row]) => structuredClone(row)) };
    },
  } as unknown as DocumentStore;
}

export class FakeLedger {
  readonly entries: { tenant: string; entry: AuditEntry }[] = [];
  readonly append = async (scope: TenantScope, entry: AuditEntry) => {
    this.entries.push({ tenant: tenantIdOf(scope), entry });
    return { sequence: this.entries.length, hash: cryptoRegistry.hash('sha-256', 'x') };
  };
}

export const CLOCK = createManualClock(Date.parse('2026-12-25T08:00:00.000Z'));
export const staff = (id: string, tenant: string): Principal => ({ kind: 'staff', id, tenantId: tenant as TenantId, authLevel: 'authenticated', roles: ['engineer'], scopes: [], authenticatedAt: '2026-12-25T08:00:00.000Z' });
/** Lets `alice` propose and nobody else. */
export const IDENTITY = {
  authorize: async (_scope: TenantScope, principal: Principal, permission: string): Promise<void> => {
    if (principal.id !== 'alice' || permission !== 'config.propose') throw new PlatformError(ErrorCodes.FORBIDDEN, 'no');
  },
};
