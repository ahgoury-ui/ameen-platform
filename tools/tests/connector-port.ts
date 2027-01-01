/**
 * What every connector has to hold, whatever system is behind it. One that is written later runs the
 * same: give it a system of your own that is made up, and count there what arrives.
 */
import assert from 'node:assert/strict';
import { ErrorCodes, isPlatformError, type ConnectorAdapter, type ConnectorCall, type ConnectorDef, type JsonObject, type TenantScope } from '@ameen/kernel';

/** How the made-up system answers the next request: as it should, with a refusal, with a fault of its own, with a yes that nobody can read, or never. */
export type Mood = 'well' | 'refuses' | 'breaks' | 'mumbles' | 'silent';

export interface MadeUpSystem {
  next(mood: Mood): void;
  /** Requests that arrived, other than the question whether it is there. */
  arrived(): number;
  /** Changes that were carried out. */
  changes(): number;
  /** Words it says in its refusals and faults. Nobody may repeat them. */
  readonly says: string;
}
export interface ConnectorUnderTest {
  readonly adapter: ConnectorAdapter;
  readonly scope: TenantScope;
  readonly connector: ConnectorDef;
  /** The value behind `credentialRef`. */
  readonly secret: string;
  /** An address that the operator does not permit. */
  readonly closed: string;
  readonly read: { readonly operation: string; readonly params: JsonObject; readonly gives: RegExp };
  readonly write: { readonly operation: string; readonly params: JsonObject };
  readonly system: MadeUpSystem;
}

/** Codes after which the gateway takes the outcome of a write for not known. Every other code says: it was not carried out. */
const NOT_KNOWN: readonly string[] = [ErrorCodes.TIMEOUT, ErrorCodes.UNAVAILABLE, ErrorCodes.INTERNAL, ErrorCodes.OUTCOME_UNKNOWN];

interface Ended {
  readonly code: string;
  readonly completed: boolean;
}

export async function holdsTheConnectorPort({ adapter, scope, connector, secret, closed, read, write, system }: ConnectorUnderTest): Promise<void> {
  const reading: ConnectorCall = { operation: read.operation, access: 'read', params: read.params, timeoutMs: 2000 };
  const writing = (idempotencyKey: string): ConnectorCall => ({ operation: write.operation, access: 'write', params: write.params, idempotencyKey, timeoutMs: 2000 });
  /** How a call ends that must not succeed, and that it tells nothing it should not. */
  const ends = async (call: ConnectorCall, mood: Mood = 'well', changed: Partial<ConnectorDef> = {}): Promise<Ended> => {
    system.next(mood);
    const error = await adapter.invoke(scope, { ...connector, ...changed }, call).then(() => assert.fail(`${call.operation} (${mood}) was taken for a success`), (reason: unknown) => reason);
    system.next('well');
    assert.ok(isPlatformError(error), `${call.operation} (${mood}): an error of the platform, and not ${String(error)}`);
    const told = `${error.message} ${JSON.stringify(error.details ?? {})}`;
    assert.ok(!told.includes(secret), 'an error holds the secret');
    assert.ok(!told.includes(system.says), 'an error repeats what the system said');
    return { code: error.code, completed: error.details?.['completed'] === true };
  };
  const nothingArrives = async (code: string, what: string, call: ConnectorCall, changed: Partial<ConnectorDef> = {}): Promise<void> => {
    const before = system.arrived();
    assert.equal((await ends(call, 'well', changed)).code, code, what);
    assert.equal(system.arrived(), before, `${what}: refused before anything is sent`);
  };

  const offered = new Map((await adapter.discover(scope, connector)).map(({ name, access }) => [name, access]));
  assert.deepEqual([offered.get(read.operation), offered.get(write.operation)], ['read', 'write'], 'it says of each operation whether it changes something');
  const health = await adapter.health(scope, connector);
  assert.equal(health.ok, true);
  assert.ok(!JSON.stringify(health).includes(secret));
  assert.equal(system.arrived(), 0, 'looking changes and asks nothing');

  const found = JSON.stringify((await adapter.invoke(scope, connector, reading)).data);
  assert.match(found, read.gives);
  assert.ok(!found.includes(secret));

  await nothingArrives(ErrorCodes.FORBIDDEN, 'a read on an operation that changes something', { ...writing('k-read'), access: 'read' });
  await nothingArrives(ErrorCodes.BINDING_MISSING, 'an operation that does not exist', { ...reading, operation: 'no-such-operation' });
  await nothingArrives(ErrorCodes.FORBIDDEN, 'an address that is not permitted', reading, { location: closed });
  await nothingArrives(ErrorCodes.CREDENTIAL_MISSING, 'a secret that is not there', reading, { credentialRef: 'env:nobody_has_this' as NonNullable<ConnectorDef['credentialRef']> });
  assert.equal(system.changes(), 0);

  await adapter.invoke(scope, connector, writing('k-once'));
  await adapter.invoke(scope, connector, writing('k-once'));
  assert.equal(system.changes(), 1, 'the key reaches the system: twice under one key is once');

  const refused = await ends(writing('k-refused'), 'refuses');
  assert.ok(!NOT_KNOWN.includes(refused.code), `a refusal of the system says that nothing was done, and ${refused.code} does not`);
  const broken = await ends(writing('k-broken'), 'breaks');
  assert.ok(NOT_KNOWN.includes(broken.code) && !broken.completed, `after a fault of the system nobody knows, and ${broken.code} says otherwise`);
  const mumbled = await ends(writing('k-mumbled'), 'mumbles');
  assert.ok(mumbled.completed, 'a yes that cannot be read is a yes: `completed` in the details');
  assert.ok(!(await ends(reading, 'mumbles')).completed, 'of a read nothing was completed');

  const stop = new AbortController();
  const began = Date.now();
  setTimeout(() => stop.abort(), 50);
  const silent = await ends({ ...writing('k-silent'), signal: stop.signal }, 'silent');
  assert.ok(NOT_KNOWN.includes(silent.code), 'silence is no answer');
  assert.ok(Date.now() - began < 1500, 'it goes when it is told to');
}
