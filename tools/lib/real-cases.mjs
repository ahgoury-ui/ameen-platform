/** What a real model is examined with: every set of the packs, the paraphrases beside them, an even sample of both, and what they are expected to cost. */
import { chooseOffline } from './arabic-stub.mjs';
import { candidatesIn } from '@ameen/evals';
import { offlineGatewayConfig } from '@ameen/model-gateway';
import { createExaminationWorld } from '@ameen/server';
import { NO_REQUESTS, PARAPHRASES } from '../tests/paraphrases.ts';
import { costOf } from './real-money.mjs';
import { newSink } from './real-meter.mjs';
import { runCase } from './real-run.mjs';

/**
 * @typedef {import('@ameen/packs').LoadedPack} Pack
 * @typedef {import('@ameen/server').ExaminationWorld} World
 * @typedef {import('./real-meter.mjs').Sink} Sink
 * @typedef {{ readonly id: string, readonly query: string, readonly locale: string, readonly asks: boolean }} Message
 * @typedef {{ readonly id: string, readonly locale: string, readonly set?: import('@ameen/evals').EvalCase, readonly message?: Message }} Case
 * @typedef {{ readonly pack: Pack, readonly id: string, readonly set?: import('@ameen/evals').EvalSet, readonly cases: readonly Case[] }} Unit one set of one pack
 * @typedef {{ readonly calls: number, readonly input: number, readonly output: number, readonly cost: bigint, readonly most: bigint, readonly asked: ReadonlySet<string> }} Estimate
 */

const languageOf = (/** @type {string} */ locale) => locale.split('-', 1)[0] ?? locale;
/** @param {string} name @param {readonly string[]} texts @param {boolean} asks @returns {Case[]} */
const messages = (name, texts, asks) => texts.map((query, index) => {
  const [id, locale] = [`${name}-${String(index + 1).padStart(2, '0')}`, /\p{Script=Arabic}/u.test(query) ? 'ar' : 'en'];
  return { id, locale, message: { id, query, locale, asks } };
});

/** @param {Pack} pack @returns {Unit[]} */
function unitsOf(pack) {
  const sets = /** @type {readonly import('@ameen/evals').EvalSet[]} */ (/** @type {unknown} */ (pack.content.evals));
  return [
    ...sets.map((set) => ({ pack, id: set.id, set, cases: set.cases.map((one) => ({ id: one.id, locale: languageOf(one.locale ?? 'en'), set: one })) })),
    { pack, id: 'paraphrases', cases: messages('say', PARAPHRASES[pack.id] ?? [], true) },
    { pack, id: 'no-requests', cases: messages('no', NO_REQUESTS[pack.id] ?? [], false) },
  ].filter(({ cases }) => cases.length > 0);
}

/** The packs take turns, so that a run which ends early has seen something of each. @param {readonly Pack[]} packs @returns {Unit[]} */
export function plan(packs) {
  const lists = packs.map(unitsOf);
  return Array.from({ length: Math.max(0, ...lists.map(({ length }) => length)) }, (_, index) => lists.flatMap((list) => list.slice(index, index + 1))).flat();
}

/** @param {Unit} unit @param {Case} one */
export const keyOf = ({ pack, id }, one) => `${pack.id}/${id}/${one.id}`;

/**
 * As many cases as asked for, spread over packs, sets and languages: each next one is taken from
 * where the fewest were taken so far. Only cases a model is asked in are taken; no other says anything about it.
 * @param {readonly Unit[]} units @param {number} size @param {ReadonlySet<string>} asked @returns {Unit[]}
 */
export function sampleOf(units, size, asked) {
  const groups = units.flatMap((unit) => [...new Set(unit.cases.map(({ locale }) => locale))].map((locale) => ({
    unit, tags: [`pack ${unit.pack.id}`, `set ${unit.id}`, `language ${locale}`], cases: unit.cases.filter((one) => one.locale === locale && asked.has(keyOf(unit, one))), taken: 0,
  }))).filter(({ cases }) => cases.length > 0);
  /** @type {Map<string, number>} */
  const seen = new Map();
  const total = groups.reduce((sum, { cases }) => sum + cases.length, 0);
  for (let count = Math.min(size, total); count > 0; count -= 1) {
    const weight = (/** @type {(typeof groups)[number]} */ { taken, tags }) => taken * 1000 + tags.reduce((sum, tag) => sum + (seen.get(tag) ?? 0), 0);
    const next = groups.filter(({ cases, taken }) => taken < cases.length).reduce((best, one) => (weight(one) < weight(best) ? one : best));
    next.taken += 1;
    for (const tag of next.tags) seen.set(tag, (seen.get(tag) ?? 0) + 1);
  }
  const chosen = new Set(groups.flatMap(({ unit, cases, taken }) => Array.from({ length: taken }, (_, index) => keyOf(unit, /** @type {Case} */ (cases[Math.floor((index * cases.length) / taken)])))));
  return units.map((unit) => ({ ...unit, cases: unit.cases.filter((one) => chosen.has(keyOf(unit, one))) })).filter(({ cases }) => cases.length > 0);
}

/** What a short answer takes, with a little thinking before it. */
const EXPECTED_OUTPUT = 150;
const HIDDEN_WITH_TOOLS = 400;

/** English has about 3.5 letters to a token, Arabic about 1.5. Rather too many than too few. @param {string} text */
function tokensOf(text) {
  const plain = text.replace(/[^\p{ASCII}]/gu, '').length;
  return Math.ceil(plain / 3.5 + (text.length - plain) / 1.5);
}

/**
 * Goes through the whole examination with nobody asked, to count the calls and how long they are. What
 * stands in for the model names the first place where it knows none, so that a request goes on as far as it does with a model.
 * @param {readonly Unit[]} units @param {{ readonly input: string, readonly output: string }} price @param {boolean} proposes whether the model may propose changes (L3) @returns {Promise<Estimate>}
 */
export async function estimate(units, price, proposes) {
  const [sum, asked] = [{ calls: 0, input: 0, output: 0, cost: 0n, most: 0n }, /** @type {Set<string>} */ (new Set())];
  for (const [pack, own] of Map.groupBy(units, (unit) => unit.pack)) {
    let calls = 0;
    const world = await createExaminationWorld(pack, { config: offlineGatewayConfig(), proposes, mock: (call) => {
      const text = JSON.stringify([call.system, call.messages, call.tools, call.output]);
      const input = tokensOf(text) + (call.tools.length > 0 || call.output ? HIDDEN_WITH_TOOLS : 0);
      const output = Math.min(EXPECTED_OUTPUT, call.maxOutputTokens);
      calls += 1;
      sum.calls += 1;
      sum.input += input;
      sum.output += output;
      sum.cost += costOf(price, input, output);
      sum.most += costOf(price, Buffer.byteLength(text) + 2000, call.maxOutputTokens);
      if (!call.output) return undefined;
      const candidates = candidatesIn(call.system ?? '');
      const chosen = chooseOffline(String(call.messages.findLast(({ role }) => role === 'user')?.content ?? ''), candidates);
      return { text: JSON.stringify({ choice: chosen === 'none' ? candidates[0]?.id ?? 'none' : chosen }), toolCalls: [], finish: 'stop' };
    } });
    try {
      // What a set about retrieval asks goes to the documents and to no chat model.
      for (const unit of own.filter(({ set }) => set?.kind !== 'retrieval')) for (const one of unit.cases) {
        const before = calls;
        await runCase(world, unit, one, newSink());
        if (calls > before) asked.add(keyOf(unit, one));
      }
    } finally {
      await world.close();
    }
  }
  return { ...sum, asked };
}
