/** The parts of a call by themselves, where a running server would hide which of two guards held: the digits over a store that forgets nothing, and what one step makes of an answer. Decision 0126. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Script, createContext } from 'node:vm';
import { spokenLine } from '@ameen/channels';
import { ErrorCodes, PlatformError, cryptoRegistry, tenantScope, type KeyValueStore, type Principal, type TurnRequest, type TurnResponse } from '@ameen/kernel';
import { CODE_MS, createCodes, type CodesDeps } from '../src/calls/codes.js';
import { createRecords, type Call, type CallerIn } from '../src/calls/record.js';
import { Steps, type StepsDeps } from '../src/calls/steps.js';
import { Talk, type StepOf, type TalkDeps } from '../src/calls/talk.js';

const scope = tenantScope('demo-shop');
const customer: Principal = { kind: 'customer', tenantId: scope.tenantId, id: 'cust-1', roles: [], scopes: [], authLevel: 'step_up', authenticatedAt: '2026-01-01T00:00:00.000Z', accessLabels: ['members'] } as Principal;
const erasures = { stamp: async () => 'stamp', holds: async () => undefined } as unknown as CodesDeps['erasures'];

/** Versions as a store has them. Nothing is forgotten when its time is over: that is not to be what holds. */
function store(): KeyValueStore & { readonly before: { read?: () => Promise<void> } } {
  const kept = new Map<string, { value: unknown; version: number }>();
  const at = (namespace: string, key: string): string => `${namespace} ${key}`;
  const before: { read?: () => Promise<void> } = {};
  return {
    before,
    get: async (_scope: unknown, namespace: string, key: string) => {
      const found = kept.get(at(namespace, key));
      if (namespace === 'server.calls.codes') await before.read?.();
      return found;
    },
    set: async (_scope: unknown, namespace: string, key: string, value: unknown, { ifVersion }: { readonly ifVersion?: number } = {}) => {
      const version = kept.get(at(namespace, key))?.version ?? 0;
      if (ifVersion !== undefined && ifVersion !== version) throw new PlatformError(ErrorCodes.CONFLICT, 'changed meanwhile');
      kept.set(at(namespace, key), { value, version: version + 1 });
      return version + 1;
    },
    delete: async (_scope: unknown, namespace: string, key: string) => kept.delete(at(namespace, key)),
    increment: async (_scope: unknown, namespace: string, key: string, by: number) => {
      const total = Number(kept.get(at(namespace, key))?.value ?? 0) + by;
      kept.set(at(namespace, key), { value: total, version: 1 });
      return total;
    },
    list: async (_scope: unknown, namespace: string, { prefix = '' }: { readonly prefix?: string } = {}) => ({ items: [...kept.keys()].filter((name) => name.startsWith(at(namespace, prefix))).map((name) => ({ key: name.slice(namespace.length + 1) })) }),
  } as unknown as KeyValueStore & { readonly before: { read?: () => Promise<void> } };
}
function parts() {
  const kv = store();
  const clock = { at: Date.parse('2026-01-01T10:00:00Z') };
  const now = (): number => clock.at;
  const keys = { digest: async (_scope: unknown, purpose: string, value: string) => `hmac-sha-256:${cryptoRegistry.hash('sha-256', `${purpose} ${value}`).value}` } as unknown as CodesDeps['keys'];
  const records = createRecords({ kv, keys, crypto: cryptoRegistry, now });
  const codes = createCodes({ kv, keys, crypto: cryptoRegistry, records, erasures, consent: { check: async () => ({ granted: true }) } as unknown as CodesDeps['consent'], requiredConsent: [], now, onOver: async () => undefined });
  return { kv, clock, now, records, codes };
}

test('digits are for one step of one call: looked at again there they are still good, in another call they are not, before they are removed too', async () => {
  const { codes } = parts();
  const digits = await codes.offer(scope, customer);
  for (let times = 0; times < 2; times += 1) assert.equal((await codes.redeem(scope, digits, { call: 'a', step: 2 })).how, 'in');
  assert.equal((await codes.redeem(scope, digits, { call: 'b', step: 2 })).how, 'wrong');
  assert.equal((await codes.redeem(scope, digits, { call: 'a', step: 3 })).how, 'wrong');
});

test('two calls that read the same digits before either wrote sign in one', async () => {
  const { codes, kv } = parts();
  const digits = await codes.offer(scope, customer);
  let waiting = 0;
  let go: () => void = () => undefined;
  const both = new Promise<void>((resolve) => (go = resolve));
  kv.before.read = async () => {
    waiting += 1;
    if (waiting === 2) go();
    await both;
  };
  const found = await Promise.all(['a', 'b'].map((call) => codes.redeem(scope, digits, { call, step: 2 })));
  assert.deepEqual(found.map(({ how }) => how).sort(), ['in', 'wrong']);
});

test('digits are over by the clock, also where the store still has them, and with the sign-in of the site', async () => {
  const { codes, clock } = parts();
  const late = await codes.offer(scope, customer);
  clock.at += CODE_MS;
  assert.equal((await codes.redeem(scope, late, { call: 'a', step: 2 })).how, 'wrong');
  const short = await codes.offer(scope, { ...customer, expiresAt: new Date(clock.at + 1000).toISOString() });
  clock.at += 1000;
  assert.equal((await codes.redeem(scope, short, { call: 'a', step: 2 })).how, 'wrong');
});

test('a fresh proof on the site is no fresh proof in a call', async () => {
  const { codes } = parts();
  const found = await codes.redeem(scope, await codes.offer(scope, customer), { call: 'a', step: 2 });
  assert.ok(found.how === 'in');
  assert.deepEqual([found.who.level, found.who.labels], ['authenticated', ['members']]);
});

const call = (more: Partial<Call> = {}): Call => ({ sessionId: 's_before', locale: 'en', begun: 0, at: 0, step: 2, last: { step: 1, script: [] }, agreed: true, asked: 1, said: [], silent: 0, tries: 0, ...more });
const answer = (more: Partial<TurnResponse>): TurnResponse => ({ tenantId: scope.tenantId, sessionId: 's', turnId: 't', status: 'answered', locale: 'en', text: 'Good.', ui: [], citations: [], receiptIds: [], strategyLevel: 'L1', timings: { startedAt: '', finishedAt: '', durationMs: 0 }, ...more }) as TurnResponse;
const who: CallerIn = { customerId: 'cust-1', level: 'authenticated', since: '2026-01-01T00:00:00.000Z', until: 1000 };

function talking(response: TurnResponse = answer({})) {
  const asked: TurnRequest[] = [];
  const talk = new Talk({
    runtime: { run: async (_scope: unknown, request: TurnRequest) => (asked.push(request), response) }, codes: { redeem: async () => ({ how: 'in', who, key: 'k', stamp: 'stamp' }) }, records: { newSession: () => 's_after' },
    stranger: async () => ({ ...customer, id: 'nobody', authLevel: 'anonymous' }), notices: async () => [], currenciesOf: async () => new Set(), onAgreed: async () => undefined,
  } as unknown as TalkDeps);
  const step = (caught: StepOf['caught'], more: Partial<Call> = {}) => talk.step(scope, { key: 'k', call: call(more), caught, at: 0 });
  return { asked, step };
}

test('eight digits are a sign-in, and where a value was asked for they are that value', async () => {
  const { asked, step } = talking();
  const signs = await step({ kind: 'keys', keys: '12345678' }, { signing: 1 });
  assert.equal(signs.enters?.who.customerId, 'cust-1');
  assert.equal(signs.patch?.sessionId, 's_after', 'nothing that somebody unknown asked before is taken for theirs');
  assert.equal(asked.length, 0);
  assert.equal((await step({ kind: 'keys', keys: '12345678' }, { value: true })).enters, undefined);
  assert.deepEqual(asked.map(({ input }) => input), [{ kind: 'text', text: '12345678' }]);
});

test('before a question nothing can be interrupted, what a person wrote neither: whoever spoke over it would not have heard what they agree to', async () => {
  const { step } = talking(answer({
    status: 'needs_confirmation', text: 'Shall it be cancelled?', confirmation: { token: 'token', actionId: 'orders.cancel_order', expiresAt: '2026-01-01T00:05:00.000Z', summary: { component: 'confirmation', version: 1, props: {}, fallbackText: 'Shall it be cancelled?' } },
    ui: [], handoff: { state: 'taken', messages: [{ id: 'm', from: 'person', text: 'Hello from the desk.', at: '' }] } as unknown as NonNullable<TurnResponse['handoff']>,
  }));
  const { say } = await step({ kind: 'words', text: 'cancel it', certainty: 0.9 });
  assert.ok(say.length > 3, JSON.stringify(say));
  assert.deepEqual(say.filter((item) => item.kind === 'say' && item.whole !== true), []);
});

/** Steps whose conversation is `work`, and a call in which somebody has signed in for a second. */
async function stepping(work: (clock: { at: number }) => void, holds = async (): Promise<void> => undefined, { usedUp = false, ...more }: { readonly usedUp?: boolean } & Partial<Call> = {}) {
  const made = parts();
  const { records, kv, now, clock } = made;
  let worked = 0;
  const say = [{ kind: 'say', text: 'your order', locale: 'en' }];
  const steps = new Steps({
    records, kv, now, erasures: { ...erasures, holds }, codes: { spent: async () => undefined }, crypto: cryptoRegistry, wait: async () => undefined, onLimit: () => undefined, log: () => undefined,
    settings: { current: async () => ({ minutesPerDay: 60 }) }, mayCallModel: async () => true, time: { upTo: async () => ({}) }, usedUp: async () => usedUp, onSignedIn: async () => undefined,
    talk: { firstWords: async () => [], step: async () => ((worked += 1), work(clock), { say, patch: { said: say } }) },
  } as unknown as StepsDeps);
  const key = await records.nameOf(scope, 'call');
  await records.begin(scope, key, call({ begun: now(), at: now(), signedIn: { ...who, until: now() + 1000 }, ...more }));
  return { ...made, key, worked: () => worked, press: async () => JSON.stringify(await steps.step(scope, 'call', 2, { kind: 'keys', keys: '1' })) };
}

test('whoever\'s sign-in ended has nothing worked on for them any more, and what was worked on meanwhile is neither told nor kept', async () => {
  const during = await stepping((clock) => void (clock.at += 1000));
  assert.match(await during.press(), /Your sign-in has ended/);
  assert.doesNotMatch(JSON.stringify(await during.records.get(scope, during.key)), /your order|cust-1|s_before/);
  const before = await stepping(() => undefined);
  before.clock.at += 1000;
  assert.match(await before.press(), /Your sign-in has ended/);
  assert.deepEqual([during.worked(), before.worked()], [1, 0]);
});

test('an erasure that begins while a step is worked on ends the call, also before it has reached the call, and the answer is told to nobody', async () => {
  const { press, records, key, worked } = await stepping(() => undefined, async () => {
    throw new PlatformError(ErrorCodes.CONFLICT, 'erased meanwhile');
  });
  assert.doesNotMatch(await press(), /your order/);
  assert.deepEqual([worked(), await records.get(scope, key)], [1, undefined]);
});

test('when the minutes of a plan are used up a value that was asked for is still taken, and nothing else', async () => {
  const asked = await stepping(() => undefined, undefined, { usedUp: true, value: true });
  assert.match(await asked.press(), /your order/);
  const other = await stepping(() => undefined, undefined, { usedUp: true });
  assert.match(await other.press(), /cannot go on with calls at the moment/);
  assert.deepEqual([asked.worked(), other.worked()], [1, 0]);
});

/** Two servers over one store, with the real digits and the real conversation. `stands` holds the first write of the way to a customer until it is let go. */
async function twoServers(onSignedIn: (who: CallerIn) => Promise<void> = async () => undefined) {
  const made = parts();
  const { records, kv, now, clock, codes } = made;
  const signedIn: string[] = [];
  const talk = new Talk({
    runtime: { run: async () => answer({}) }, codes, records, stranger: async () => ({ ...customer, id: 'nobody', authLevel: 'anonymous' }), notices: async () => [], currenciesOf: async () => new Set(), onAgreed: async () => undefined,
  } as unknown as TalkDeps);
  const server = () => new Steps({
    records, kv, now, erasures, codes, crypto: cryptoRegistry, onLimit: () => undefined, log: () => undefined, wait: async (ms: number) => void (clock.at += ms),
    settings: { current: async () => ({ minutesPerDay: 60 }) }, mayCallModel: async () => true, time: { upTo: async () => ({}) }, usedUp: async () => false, talk,
    onSignedIn: async (_scope: unknown, _key: string, who: CallerIn) => {
      await onSignedIn(who);
      signedIn.push(who.customerId);
    },
  } as unknown as StepsDeps);
  const digits = await codes.offer(scope, customer);
  const key = await records.nameOf(scope, 'call');
  await records.begin(scope, key, call({ begun: now(), at: now(), signing: 1 }));
  const wrongs = async (): Promise<number> => (await kv.list(scope, 'server.rate', {})).items.length;
  return { ...made, key, signedIn, digits, server, wrongs };
}

test('of two servers that take the step with the digits at the same moment neither says that they are wrong, whichever is the first to write; one sign-in is one record', async () => {
  const { kv, digits, server, signedIn, records, key } = await twoServers();
  let [reading, go]: [number, () => void] = [0, () => undefined];
  const both = new Promise<void>((resolve) => (go = resolve));
  kv.before.read = async () => {
    reading += 1;
    if (reading === 2) go();
    if (reading <= 2) await both;
  };
  // Whoever took the digits stands still before the call says so, until the other one has gone on.
  let [held, free]: [boolean, () => void] = [false, () => undefined];
  const other = new Promise<void>((resolve) => (free = resolve));
  const set = kv.set.bind(kv);
  Object.assign(kv, { set: async (...args: Parameters<KeyValueStore['set']>) => {
    if (String(args[1]) === 'server.calls.linked' && !held) {
      held = true;
      await other;
    }
    return set(...args);
  } });
  const press = (one: Steps): Promise<string> => one.step(scope, 'call', 2, { kind: 'keys', keys: digits }).then((script) => JSON.stringify(script));
  const first = Promise.race([server(), server()].map(press)).then((said) => (free(), said));
  assert.match(await first, /You are signed in for this call/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await records.get(scope, key))?.signedIn?.customerId, 'cust-1');
  assert.deepEqual(signedIn, ['cust-1']);
});

test('a sign-in is on record before anything is done for whoever signed in, also when the server stopped in between; wrong digits are counted once for a step', async () => {
  let gone = true;
  const { digits, server, signedIn, records, key } = await twoServers(async () => {
    if (gone) throw new Error('the ledger is gone');
  });
  await assert.rejects(server().step(scope, 'call', 2, { kind: 'keys', keys: digits }));
  assert.equal((await records.get(scope, key))?.signedIn?.customerId, 'cust-1', 'the call says so already');
  gone = false;
  assert.match(JSON.stringify(await server().step(scope, 'call', 2, { kind: 'keys', keys: digits })), /You are signed in/);
  assert.deepEqual(signedIn, []);
  await server().step(scope, 'call', 3, { kind: 'words', text: 'where is my order', certainty: 0.9 });
  await server().step(scope, 'call', 4, { kind: 'nothing' });
  assert.deepEqual(signedIn, ['cust-1']);
  const hangs = await twoServers(async () => {
    if (gone) throw new Error('the ledger is gone');
  });
  gone = true;
  await assert.rejects(hangs.server().step(scope, 'call', 2, { kind: 'keys', keys: hangs.digits }));
  gone = false;
  await hangs.server().over(scope, 'call');
  assert.deepEqual(hangs.signedIn, ['cust-1'], 'also when nothing more was said');
});

test('a store that is too busy is no erasure: the call is still there, and the step is done when it is brought again', async () => {
  let busy = true;
  const { press, records, key } = await stepping(() => {
    if (busy) throw new PlatformError(ErrorCodes.CONFLICT, 'somebody else was quicker');
  });
  await assert.rejects(press());
  assert.notEqual(await records.get(scope, key), undefined);
  busy = false;
  assert.match(await press(), /your order/);
});

test('what a person wrote and what the tenant tells first are said in parts that the line takes, with nothing left out', async () => {
  const long = `${'The parcel was looked at again '.repeat(64)}and it is 7431`;
  const { step } = talking(answer({ handoff: { state: 'taken', messages: [{ id: 'm', from: 'person', name: 'Desk', text: long, at: '' }] } }));
  const { say } = await step({ kind: 'nothing' }, { person: true }).catch(() => step({ kind: 'words', text: 'hello', certainty: 0.9 }));
  const words = say.flatMap((item) => (item.kind === 'say' ? [item.text] : []));
  assert.ok(words.every((one) => one.length <= 600));
  assert.match(words.join(' '), /7431\./);
  assert.equal((words.join(' ').match(/parcel/g) ?? []).length, 64);
  const first = await new Talk({ notices: async () => [{ locale: 'en', text: long }] } as unknown as TalkDeps).firstWords(scope);
  const told = first.flatMap((item) => (item.kind === 'say' ? [item.text] : []));
  assert.ok(told.every((one) => one.length <= 600));
  assert.match(told.join(' '), /7431\./);
});

test('an answer about signing in, or one that rests on nothing, leaves whoever looks for the digits where they are, and every other one ends the waiting', async () => {
  const rows: readonly (readonly [boolean, Partial<TurnResponse>])[] = [
    [true, {}], [true, { status: 'needs_step_up' }], [true, { status: 'refused', error: { code: 'unauthenticated' } as never }], [true, { status: 'handed_off', handoff: { state: 'waiting', signIn: 'Sign in for this.' } as never }],
    [false, { citations: [{ kind: 'document', title: 'Hours' }] as never }], [false, { receiptIds: ['r'] }], [false, { status: 'refused', error: { code: 'policy_denied' } as never }], [false, { status: 'handed_off' }], [false, { status: 'with_person' }], [false, { status: 'needs_input' }],
  ];
  for (const [stays, more] of rows) {
    const { patch } = await talking(answer(more)).step({ kind: 'words', text: 'something', certainty: 0.9 }, { signing: 1 });
    assert.equal(!(patch && 'signing' in patch), stays, JSON.stringify(more));
  }
});

test('two thousand signs that hide a number, from a member of staff or in the notice of the tenant, hold no step of a call', async () => {
  for (const one of ['*', '•', 'x', 'X', '*x', '**** ', 'xxxx-', '**x- ']) {
    const signs = one.repeat(2000).slice(0, 2000).trim();
    const text = `${signs} 99.50`;
    // By itself first, and stopped after ten seconds, also inside one regular expression: a step of a call cannot be stopped.
    new Script('run()').runInContext(createContext({ run: () => void spokenLine(text, 'en', 'linkCall') }), { timeout: 10_000 });
    const { step } = talking(answer({ handoff: { state: 'taken', messages: [{ id: 'm', from: 'person', name: 'Desk', text, at: '' }] } }));
    const first = await new Talk({ notices: async () => [{ locale: 'en', text }] } as unknown as TalkDeps).firstWords(scope);
    for (const say of [(await step({ kind: 'words', text: 'hello', certainty: 0.9 })).say, first]) assert.ok(say.some((item) => item.kind === 'say' && /99\.50\.$/.test(item.text)), signs.slice(0, 8));
  }
});
