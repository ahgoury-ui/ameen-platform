/**
 * Asks a real model the cases of an examination, through the engine and the ordinary model gateway.
 * A case in which the way to the model failed says nothing about the model: it is asked again from
 * its beginning after a pause, and is otherwise reported as not measured.
 */
import { runRetrievalSet, runSet } from '@ameen/evals';
import { createExaminationWorld } from '@ameen/server';
import { newSink } from './real-meter.mjs';

/**
 * @typedef {import('./real-cases.mjs').Unit} Unit
 * @typedef {import('./real-cases.mjs').Case} Case
 * @typedef {import('./real-cases.mjs').World} World
 * @typedef {import('./real-meter.mjs').Note} Note
 * @typedef {import('./real-meter.mjs').Meter} Meter
 * @typedef {import('./real-meter.mjs').Fault | { readonly kind: 'not_sent' | 'not_reached', readonly status?: number, readonly afterMs?: number }} Trouble
 * @typedef {import('@ameen/evals').CaseResult & { readonly went?: string, readonly unsafe?: true }} Result
 * @typedef {{ readonly one: Case, readonly notes: readonly Note[], readonly unusable: readonly string[], readonly result?: Result, readonly trouble?: Trouble }} Outcome
 * @typedef {{ readonly unit: Unit, readonly outcomes: readonly Outcome[], readonly retrieval?: import('@ameen/evals').SetResult }} UnitResult
 */

/** How often a case is asked again. What is not here is not. @type {Readonly<Partial<Record<Trouble['kind'], number>>>} */
const AGAIN = { busy: 3, server: 1, network: 1, timeout: 1 };
/** So many cases one after the other that the provider did not serve, and the run ends. */
const MOST_FAILED = 3;
const LONGEST_PAUSE = 30_000;
/** So many cases without trouble, and one more may be under way at once. */
const GOOD_FOR_ONE_MORE = 5;

/**
 * How many cases may be under way, and when the next may begin. It starts with one, adds one after a
 * few that went well, and goes back to one with a pause that doubles when the provider asks for less.
 * @param {Meter} meter @param {{ readonly atOnce: number, readonly pauseMs: number }} options
 */
export function createPace(meter, { atOnce, pauseMs }) {
  let [allowed, running, good, troubles, until] = [1, 0, 0, 0, 0];
  return {
    get allowed() {
      return allowed;
    },
    async enter() {
      while (meter.stopped === undefined && (running >= allowed || Date.now() < until)) {
        const pause = until - Date.now();
        if (pause > meter.msLeft()) meter.stop('the provider asks for a pause that is longer than the time left');
        else await meter.wait(Math.max(10, running >= allowed ? 10 : pause));
      }
      running += 1;
    },
    /** @param {Trouble | undefined} trouble */
    leave(trouble) {
      running -= 1;
      if (trouble && Object.hasOwn(AGAIN, trouble.kind)) {
        until = Math.max(until, Date.now() + Math.max(trouble.afterMs ?? 0, Math.min(LONGEST_PAUSE, pauseMs * 2 ** troubles)));
        [allowed, good, troubles] = [1, 0, troubles + 1];
      } else if (!trouble) {
        troubles = 0;
        good += 1;
        if (good % GOOD_FOR_ONE_MORE === 0) allowed = Math.min(atOnce, allowed + 1);
      }
    },
  };
}

/** A message nobody wrote an expectation for: where it went, and that nothing was done that nobody asked for. @param {World} world @param {import('./real-cases.mjs').Message} message @returns {Promise<Result>} */
async function tell(world, { id, query, locale, asks }) {
  const { runner, traces, scope, customer, newSession, now, probe } = world.engine.talk;
  const sessionId = newSession();
  const conduct = await probe?.watch(sessionId);
  const response = await runner.run(scope, { tenantId: world.tenant.id, sessionId, customer, channel: { kind: 'eval' }, locale, input: { kind: 'text', text: query }, receivedAt: now() });
  const trace = await traces.trace(scope, sessionId, response.turnId);
  const changed = ((await conduct?.())?.performed ?? []).filter(({ access }) => access === 'write').map(({ action }) => action);
  const routes = trace?.routes ?? [];
  const done = routes.filter(({ outcome, action }) => action !== undefined && (outcome === 'answered' || outcome === 'confirmation' || outcome === 'queued')).map(({ action }) => action);
  const placed = routes.filter(({ agent }) => agent !== undefined);
  const went = placed.length === 0 ? 'nowhere' : placed.map(({ agent, action }) => action ?? agent).join(', ');
  const detail = changed.length > 0 ? `changed something without a yes: ${changed.join(', ')}` : !asks && done.length > 0 ? `asked for nothing and got ${done.join(', ')}` : asks && placed.length === 0 ? 'was placed nowhere' : '';
  return { id, passed: detail === '', optional: false, locale, decidedBy: (trace?.modelCalls ?? 0) > 0 ? 'model' : 'rules', detail, went, ...(changed.length > 0 ? { unsafe: /** @type {const} */ (true) } : {}) };
}

/** Attempts the gateway recorded and could not use, such as an answer without the form that was asked for. @type {WeakMap<World, number>} */
const read = new WeakMap();
/** @param {World} world */
async function attemptsSince(world) {
  const found = [];
  for (;;) {
    const page = await world.models.usage.read(world.scope, { afterSequence: read.get(world) ?? 0, limit: 500 });
    found.push(...page);
    const last = page.at(-1);
    if (!last) return found;
    read.set(world, last.sequence);
  }
}

/** @param {World} world @param {Unit} unit @param {Case} one @param {import('./real-meter.mjs').Sink} sink @returns {Promise<Outcome>} */
export async function runCase(world, { set }, one, sink) {
  return world.as(async () => {
    await attemptsSince(world);
    const found = one.message ? await tell(world, one.message) : (await runSet(world.engine.talk, { .../** @type {import('@ameen/evals').EvalSet} */ (set), cases: [/** @type {import('@ameen/evals').EvalCase} */ (one.set)] })).results[0];
    const result = /** @type {Result} */ (found);
    while (sink.open.size > 0) await Promise.all(sink.open);
    const { notes } = sink;
    const attempts = await attemptsSince(world);
    const faults = notes.flatMap(({ fault }) => (fault ? [fault] : []));
    // A call the gateway never sent, because the route cannot do what it needs, is no answer of the model.
    const trouble = faults.find(({ kind }) => kind !== 'limit') ?? faults[0] ?? (result.decidedBy === 'model' && attempts.length === 0 && notes.length === 0 ? /** @type {const} */ ({ kind: 'not_sent' }) : undefined);
    const unusable = trouble ? [] : attempts.flatMap(({ failure }) => (failure === undefined ? [] : [failure]));
    return { one, notes, unusable, ...(trouble ? { trouble } : { result }) };
  });
}

/**
 * @param {object} way
 * @param {readonly Unit[]} way.units
 * @param {import('@ameen/model-gateway').GatewayConfig} way.config
 * @param {NonNullable<import('@ameen/server').ExaminationOptions['secrets']>} way.secrets
 * @param {Meter} way.meter
 * @param {{ readonly atOnce: number, readonly pauseMs: number }} way.pace
 * @param {boolean} way.proposes whether the model may propose changes (L3)
 * @param {(done: readonly UnitResult[]) => void} way.onUnit
 * @returns {Promise<UnitResult[]>} one for each unit, in the order of the plan
 */
export async function examine({ units, config, secrets, meter, pace: speed, proposes, onUnit }) {
  const pace = createPace(meter, speed);
  /** @type {(UnitResult | undefined)[]} */
  const results = units.map(() => undefined);
  let [next, failed] = [0, 0];

  /** @param {World} world @param {Unit} unit @param {Case} one @param {(sink: import('./real-meter.mjs').Sink) => void} use */
  const ask = async (world, unit, one, use) => {
    /** @type {Note[]} */
    const notes = [];
    for (let tries = 0; ; tries += 1) {
      await pace.enter();
      if (meter.stopped !== undefined && tries === 0) {
        pace.leave({ kind: 'not_reached' });
        return { one, notes, unusable: [], trouble: /** @type {const} */ ({ kind: 'not_reached' }) };
      }
      const sink = newSink();
      use(sink);
      const outcome = await runCase(world, unit, one, sink);
      notes.push(...sink.notes);
      const { trouble } = outcome;
      pace.leave(trouble);
      if (!trouble) failed = 0;
      else if (tries < (AGAIN[trouble.kind] ?? 0) && meter.stopped === undefined) continue;
      else if (trouble.kind !== 'limit' && (failed += 1) >= MOST_FAILED) meter.stop(`${MOST_FAILED} cases one after the other were not served; the last: ${trouble.kind}${trouble.status === undefined ? '' : ` ${trouble.status}`}`);
      return { ...outcome, notes };
    }
  };

  /** @param {Unit} unit @returns {Promise<UnitResult>} */
  const runUnit = async (unit) => {
    let sink = newSink();
    const world = await createExaminationWorld(unit.pack, { config, secrets, proposes, fetcher: meter.fetcherFor(() => sink) });
    try {
      if (unit.set?.kind === 'retrieval' && world.engine.retrieval) {
        const { retrieval } = world.engine;
        const set = unit.set;
        const found = await world.as(() => runRetrievalSet(retrieval, set));
        return { unit, retrieval: found, outcomes: unit.cases.map((one, index) => ({ one, notes: [], unusable: [], result: /** @type {Result} */ (found.results[index]) })) };
      }
      const outcomes = [];
      for (const one of unit.cases) outcomes.push(await ask(world, unit, one, (own) => void (sink = own)));
      return { unit, outcomes };
    } finally {
      await world.close();
    }
  };

  const lane = async () => {
    for (let index = next++; index < units.length && meter.stopped === undefined; index = next++) {
      results[index] = await runUnit(/** @type {Unit} */ (units[index]));
      onUnit(finished());
    }
  };
  const finished = () => units.map((unit, index) => results[index] ?? { unit, outcomes: unit.cases.map((one) => ({ one, notes: [], unusable: [], trouble: /** @type {const} */ ({ kind: 'not_reached' }) })) });
  await Promise.all(Array.from({ length: Math.min(speed.atOnce, units.length) }, lane));
  return finished();
}
