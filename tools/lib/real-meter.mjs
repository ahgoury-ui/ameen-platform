/**
 * Stands between the model gateway and the network while a real model is examined. No request is
 * sent that could pass a limit; what each one used is counted; and what went wrong outside is told
 * apart from what the model did. It keeps nothing that a provider wrote in an error.
 */
import { performance } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { costOf } from './real-money.mjs';

/**
 * @typedef {'key' | 'credit' | 'model' | 'request' | 'refused' | 'busy' | 'server' | 'timeout' | 'network' | 'limit'} FaultKind
 * @typedef {{ readonly kind: FaultKind, readonly status?: number, readonly afterMs?: number }} Fault
 * @typedef {object} Note one call to the model
 * @property {number} ms
 * @property {number} input
 * @property {number} output
 * @property {bigint} cost
 * @property {boolean} sent
 * @property {boolean} [estimated] the provider gave no count that can be used, so the most the call can have used is counted
 * @property {boolean} [cut] the answer ended at the most output it may have
 * @property {Fault} [fault]
 * @typedef {{ readonly notes: Note[], readonly open: Set<Promise<unknown>> }} Sink what one case came to
 * @typedef {{ readonly cost: bigint, readonly calls: number, readonly ms: number }} Limits
 */

/** With tools or a form for the answer, a provider adds instructions of its own to a call. */
const HIDDEN_TOKENS = 2000;
/** After these no other call can fare better. */
const FINAL = { key: 'the provider refused the key', credit: 'the provider says that there is no credit left', model: 'the provider does not know this model or address' };

/** @returns {Sink} */
export const newSink = () => ({ notes: [], open: new Set() });

/** @param {unknown} value @returns {Readonly<Record<string, unknown>>} */
const objectOf = (value) => (typeof value === 'object' && value !== null ? /** @type {Record<string, unknown>} */ (value) : {});
/** @param {unknown} value */
const countOf = (value) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined);

/** @param {number} status @returns {FaultKind} */
function kindOf(status) {
  if (status === 401) return 'key';
  if (status === 402) return 'credit';
  if (status === 404) return 'model';
  if (status === 403) return 'refused';
  if (status === 429) return 'busy';
  if (status === 408 || status === 504) return 'timeout';
  return status >= 500 ? 'server' : 'request';
}

/** @param {string} text @returns {Readonly<Record<string, unknown>>} */
function parsed(text) {
  try {
    return objectOf(JSON.parse(text));
  } catch {
    return {};
  }
}

/** Whether there is an answer of a model in it, in either format. @param {Readonly<Record<string, unknown>>} body @param {Readonly<Record<string, unknown>>} choice */
const isAnswer = (body, choice) => Array.isArray(body['content']) || (typeof choice['message'] === 'object' && choice['message'] !== null);

/** An error can come in an answer that says 200: some services answer before the model has, and something on the way can answer in their place. @param {number} status @param {Readonly<Record<string, unknown>>} body @param {string | null} after @returns {Fault | undefined} */
function faultOf(status, body, after) {
  const choice = objectOf(Array.isArray(body['choices']) ? body['choices'][0] : undefined);
  const error = body['error'] ?? choice['error'];
  if (status < 300 && (error === undefined || error === null) && choice['finish_reason'] !== 'error' && isAnswer(body, choice)) return undefined;
  const inside = Number(objectOf(error)['code']);
  const real = status >= 300 ? status : inside >= 400 && inside < 600 ? inside : 502;
  return { kind: kindOf(real), status: real, ...(after !== null && /^\d{1,6}$/.test(after) ? { afterMs: Number(after) * 1000 } : {}) };
}

/** Both formats name their counts differently. Tokens a provider kept from before are part of what was read. @param {Readonly<Record<string, unknown>>} body */
function usageOf(body) {
  const usage = objectOf(body['usage']);
  const [input, output] = [countOf(usage['input_tokens'] ?? usage['prompt_tokens']), countOf(usage['output_tokens'] ?? usage['completion_tokens'])];
  if (input === undefined || output === undefined) return undefined;
  const kept = (countOf(usage['cache_read_input_tokens']) ?? 0) + (countOf(usage['cache_creation_input_tokens']) ?? 0);
  const { cost } = usage;
  return { input: input + kept, output, billed: typeof cost === 'number' && cost >= 0 && cost < 1e6 ? BigInt(Math.ceil(cost * 1e12)) : 0n };
}

/** @param {Readonly<Record<string, unknown>>} body */
const wasCut = (body) => body['stop_reason'] === 'max_tokens' || objectOf(Array.isArray(body['choices']) ? body['choices'][0] : undefined)['finish_reason'] === 'length';

/** The most a call can use: a token is at least one byte. @param {string} body */
function mostOf(body) {
  const call = parsed(body);
  const output = countOf(call['max_completion_tokens'] ?? call['max_tokens']);
  return output === undefined ? undefined : { input: Buffer.byteLength(body) + HIDDEN_TOKENS, output };
}

/** @type {readonly FaultKind[]} What was refused at the door was not worked on. What broke later may have been. */
const FREE = ['key', 'credit', 'model', 'request', 'refused', 'busy'];

/**
 * Reads an answer, notes what it used and what was wrong, and gives the gateway a clean copy: the
 * headers of a provider are not passed on, because they can repeat what was sent.
 * @param {Response} response @param {Note} note @param {{ readonly input: string, readonly output: string }} price @param {bigint} reserved
 */
async function receive(response, note, price, reserved) {
  const text = await response.text();
  const body = parsed(text);
  const fault = faultOf(response.status, body, response.headers.get('retry-after'));
  const used = usageOf(body);
  if (used) {
    const counted = costOf(price, used.input, used.output);
    Object.assign(note, { input: used.input, output: used.output, estimated: false, cost: used.billed > counted ? used.billed : counted });
  } else if (fault && FREE.includes(fault.kind)) Object.assign(note, { input: 0, output: 0, cost: 0n, estimated: false });
  if (fault) note.fault = fault;
  else delete note.fault;
  if (wasCut(body)) note.cut = true;
  const over = note.cost > reserved ? 'the provider counts more than a call can cost at the given prices' : fault && Object.hasOwn(FINAL, fault.kind) ? FINAL[/** @type {keyof typeof FINAL} */ (fault.kind)] : undefined;
  const status = fault && response.status < 300 ? (fault.status ?? 502) : response.status;
  return { answer: new Response(text === '' ? null : text, { status, headers: { 'content-type': 'application/json' } }), over };
}

/** What says whether one more call may be sent, and when nothing more is. @param {Limits} limits @param {import('./real-money.mjs').Book} book */
function createGate(limits, book) {
  const began = performance.now();
  const halt = new AbortController();
  /** @type {string | undefined} */
  let stopped;
  let calls = 0;
  const msLeft = () => limits.ms - (performance.now() - began);
  /** @param {string} reason */
  const stop = (reason) => {
    stopped ??= reason;
    halt.abort();
  };
  return {
    stop,
    msLeft,
    /** Ends early when the run does. @param {number} ms */
    wait: (ms) => wait(ms, undefined, { signal: halt.signal }).catch(() => undefined),
    get stopped() {
      return stopped;
    },
    get calls() {
      return calls;
    },
    /** Puts a call into the book before it is sent, at the most it can cost. Throws where it may not be sent. @param {bigint} most */
    admit(most) {
      if (stopped === undefined) {
        if (calls + 1 > limits.calls) stop(`the limit of ${limits.calls} calls is reached`);
        else if (msLeft() <= 0) stop('the limit of time is reached');
        else if (book.spent + most > limits.cost) stop('the next call could pass the limit of cost');
      }
      if (stopped !== undefined) throw new Error('not sent: the run has ended');
      calls += 1;
      return book.begin(most);
    },
  };
}

/**
 * @param {object} options
 * @param {{ readonly input: string, readonly output: string }} options.price
 * @param {Limits} options.limits
 * @param {import('./real-money.mjs').Book} options.book
 * @param {import('@ameen/model-gateway').Fetcher} options.fetcher
 */
export function createMeter({ price, limits, book, fetcher }) {
  const gate = createGate(limits, book);
  /** @param {string} url @param {import('@ameen/model-gateway').FetchInit} init @param {Note} note */
  const exchange = async (url, init, note) => {
    const most = mostOf(init.body ?? '');
    if (!most) throw new Error('a call without a limit on its answer is not sent');
    const reserved = costOf(price, most.input, most.output);
    const call = gate.admit(reserved);
    Object.assign(note, { ...most, cost: reserved, sent: true, estimated: true, fault: { kind: 'network' } });
    const started = performance.now();
    try {
      const { answer, over } = await receive(await fetcher(url, init), note, price, reserved);
      if (over) gate.stop(over);
      return answer;
    } catch (error) {
      if (init.signal.aborted) note.fault = { kind: 'timeout' };
      throw error;
    } finally {
      note.ms = performance.now() - started;
      book.end(call, note.cost);
    }
  };
  /** The way to the network for one case after the other. @param {() => Sink} sinkOf @returns {import('@ameen/model-gateway').Fetcher} */
  const fetcherFor = (sinkOf) => (url, init) => {
    const { notes, open } = sinkOf();
    /** @type {Note} */
    const note = { ms: 0, input: 0, output: 0, cost: 0n, sent: false, fault: { kind: 'limit' } };
    notes.push(note);
    const done = exchange(url, init, note);
    const settled = done.then(() => undefined, () => undefined).finally(() => open.delete(settled));
    open.add(settled);
    return done;
  };
  return Object.assign(gate, { fetcherFor });
}

/** @typedef {ReturnType<typeof createMeter>} Meter */
