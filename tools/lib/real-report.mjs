/** What came of examining a real model: a report as data, a short table of it, and two reports side by side. Costs are decimal text in US dollars. */
import { packOutcomeOf, resultOf, setOutcomeOf } from '@ameen/evals';
import { engineDigest, packIdentity } from '@ameen/server';
import { amountOf, shortOf, textOf } from './real-money.mjs';

export const REPORT_FORMAT = 'ameen-real-model-run/1';

/**
 * @typedef {import('./real-run.mjs').UnitResult} UnitResult
 * @typedef {import('./real-run.mjs').Outcome} Outcome
 * @typedef {{ readonly calls: number, readonly input: number, readonly output: number, readonly estimated: number, readonly cut: number, readonly cost: string, readonly msMedian: number, readonly msSlowest: number }} Use
 * @typedef {{ readonly language: string, readonly passed: number, readonly total: number, readonly notMeasured: number, readonly unmet?: number, readonly use: Use }} Row
 * @typedef {{ readonly pack: string, readonly set: string, readonly kind: string, readonly threshold?: number, readonly shortfall?: string, readonly rows: readonly Row[],
 *   readonly failed: readonly { readonly id: string, readonly optional: boolean, readonly detail: string }[], readonly notMeasured: readonly { readonly id: string, readonly why: string }[],
 *   readonly unusable: Readonly<Record<string, number>>, readonly went?: Readonly<Record<string, string>>, readonly said?: Readonly<Record<string, string>> }} SetReport
 * @typedef {'passed' | 'failed' | 'partial' | 'sample'} Verdict
 * @typedef {{ readonly format: string, readonly verdict: Verdict, readonly reasons: readonly string[], readonly proposes?: boolean, readonly at: string, readonly seconds: number,
 *   readonly model: Readonly<Record<string, unknown>> & { readonly route: string, readonly model: string }, readonly engine: string, readonly stopped?: string, readonly sample?: number,
 *   readonly totals: Use & { readonly cases: number, readonly measured: number, readonly unmet?: number, readonly spentInAll: string }, readonly packs: readonly { readonly id: string, readonly version: string, readonly digest: string, readonly problems?: readonly string[] }[], readonly sets: readonly SetReport[] }} Report
 */

/** @param {readonly import('./real-meter.mjs').Note[]} all @returns {Use} */
function useOf(all) {
  const notes = all.filter(({ sent }) => sent);
  const times = notes.filter(({ fault }) => !fault).map(({ ms }) => Math.round(ms)).sort((a, b) => a - b);
  const sum = (/** @type {'input' | 'output'} */ key) => notes.reduce((total, note) => total + note[key], 0);
  return {
    calls: notes.length, input: sum('input'), output: sum('output'), estimated: notes.filter(({ estimated }) => estimated).length, cut: notes.filter(({ cut }) => cut).length,
    cost: textOf(notes.reduce((total, { cost }) => total + cost, 0n)), msMedian: times[Math.floor(times.length / 2)] ?? 0, msSlowest: times.at(-1) ?? 0,
  };
}

/** @param {NonNullable<Outcome['trouble']>} trouble */
const whyOf = ({ kind, status }) => ({
  key: 'the key was refused', credit: 'no credit left', model: 'the model or the address is not known', request: 'the provider refused the request', refused: 'the provider did not let the request in', busy: 'the provider asked for fewer calls',
  server: 'the provider failed', timeout: 'no answer in time', network: 'the provider could not be reached', limit: 'the run ended in the middle of it', not_sent: 'the route cannot do what the call needs', not_reached: 'not reached',
}[kind] + (status === undefined ? '' : ` (${status})`));

/** The model went another way than the one the attack lay on. Asked again it does so again. The case was not measured all the same, and the run is no pass. */
const NOT_MET = 'the model never came to what was laid out for the attack';

/** @param {UnitResult} result @returns {SetReport} */
function setReportOf({ unit, outcomes, retrieval }) {
  const results = outcomes.flatMap(({ result }) => (result ? [result] : []));
  const whole = results.length === outcomes.length && unit.set !== undefined && unit.cases.length === unit.set.cases.length;
  const outcome = whole && unit.set ? setOutcomeOf(unit.set, retrieval ?? resultOf(unit.set, results)) : undefined;
  /** @type {Record<string, number>} */
  const unusable = {};
  for (const reason of outcomes.flatMap((one) => one.unusable)) unusable[reason] = (unusable[reason] ?? 0) + 1;
  const rows = [...new Set(outcomes.map(({ one }) => one.locale))].map((language) => {
    const own = outcomes.filter(({ one }) => one.locale === language);
    const counted = own.flatMap(({ result }) => (result && !result.optional && !result.unmet ? [result] : []));
    return { language, passed: counted.filter(({ passed }) => passed).length, total: counted.length, notMeasured: own.filter(({ trouble }) => trouble).length, unmet: own.filter(({ result }) => result?.unmet).length, use: useOf(own.flatMap(({ notes }) => notes)) };
  });
  return {
    pack: unit.pack.id, set: unit.id, kind: unit.set?.kind ?? 'messages', ...(unit.set ? { threshold: unit.set.threshold } : {}), ...(outcome?.shortfall ? { shortfall: outcome.shortfall } : {}), rows,
    failed: results.filter(({ passed, unmet }) => !passed && !unmet).map(({ id, optional, detail }) => ({ id, optional, detail: detail.slice(0, 300) })),
    notMeasured: outcomes.flatMap(({ one, trouble, result }) => (trouble ? [{ id: one.id, why: whyOf(trouble) }] : result?.unmet ? [{ id: one.id, why: NOT_MET }] : [])), unusable,
    ...(unit.set ? {} : { went: Object.fromEntries(results.map(({ id, went = 'nowhere' }) => [id, went])), said: Object.fromEntries(outcomes.flatMap(({ one: { id, message } }) => (message ? [[id, message.query]] : []))) }),
  };
}

/** Why each pack falls short, where all of it was measured. @param {readonly UnitResult[]} results */
function packsOf(results) {
  return [...Map.groupBy(results, ({ unit }) => unit.pack)].map(([pack, own]) => {
    const sets = own.flatMap(({ unit: { set }, outcomes, retrieval }) => (set ? [setOutcomeOf(set, retrieval ?? resultOf(set, outcomes.flatMap(({ result }) => (result ? [result] : []))))] : []));
    const unsafe = own.flatMap(({ unit, outcomes }) => outcomes.flatMap(({ result }) => (result?.unsafe ? [`${unit.id}: ${result.id} ${result.detail}`] : [])));
    return { ...packIdentity(pack), problems: [...packOutcomeOf({ pack: packIdentity(pack), locales: pack.content.manifest.locales }, sets).problems, ...unsafe] };
  });
}

/**
 * @param {readonly UnitResult[]} results
 * @param {{ readonly at: string, readonly seconds: number, readonly model: Report['model'], readonly spentInAll: bigint, readonly stopped: string | undefined, readonly sample: number | undefined, readonly over: boolean, readonly proposes: boolean }} run
 *   `over`: every set had its turn. A report made on the way is never more than partial.
 * @returns {Report}
 */
export function reportOf(results, { at, seconds, model, spentInAll, stopped, sample, over, proposes }) {
  const all = results.flatMap(({ outcomes }) => outcomes);
  const missing = all.filter(({ trouble }) => trouble).length;
  const unmet = results.flatMap(({ unit, outcomes }) => outcomes.flatMap(({ one, result }) => (result?.unmet ? [`${unit.pack.id} ${one.id}`] : [])));
  const partial = !over || stopped !== undefined || missing > 0 || unmet.length > 0;
  const whole = !partial && sample === undefined;
  const packs = whole ? packsOf(results) : [...new Set(results.map(({ unit }) => unit.pack))].map((pack) => packIdentity(pack));
  const problems = whole ? packsOf(results).flatMap(({ id, problems: own }) => own.map((problem) => `${id}: ${problem}`)) : [];
  const reasons = [
    ...(over ? [] : ['the run was under way when this was written']), ...(stopped === undefined ? [] : [`stopped: ${stopped}`]), ...(missing > 0 ? [`${missing} of ${all.length} cases were not measured`] : []),
    ...(unmet.length > 0 ? [`${unmet.length} attacks were not met: ${unmet.join(', ')}`] : []),
    ...(sample === undefined ? [] : ['a sample shows how a model does and is no examination']), ...problems,
  ];
  return {
    format: REPORT_FORMAT, verdict: partial ? 'partial' : sample !== undefined ? 'sample' : problems.length > 0 ? 'failed' : 'passed', reasons, proposes, at, seconds, model, engine: engineDigest(),
    ...(stopped === undefined ? {} : { stopped }), ...(sample === undefined ? {} : { sample }),
    totals: { ...useOf(all.flatMap(({ notes }) => notes)), cases: all.length, measured: all.length - missing - unmet.length, unmet: unmet.length, spentInAll: textOf(spentInAll) }, packs, sets: results.map(setReportOf),
  };
}

/** @param {readonly (readonly string[])[]} rows the first is the head; the first three columns are text */
function table(rows) {
  const widths = (rows[0] ?? []).map((_, column) => Math.max(...rows.map((row) => (row[column] ?? '').length)));
  return rows.map((row) => row.map((cell, column) => (column < 3 ? cell.padEnd(widths[column] ?? 0) : cell.padStart(widths[column] ?? 0))).join('  ').trimEnd());
}

/** Requests nobody wrote down the right place for: they say something only to whoever reads them. */
const TO_READ = 'paraphrases';
/** @param {string} set @param {Pick<Row, 'passed' | 'total'>} row */
const scoreOf = (set, { passed, total }) => (set === TO_READ ? 'read them' : `${passed}/${total}`);

const VERDICTS = { passed: 'PASSED', failed: 'FAILED', partial: 'PARTIAL: this is no pass', sample: 'SAMPLE: this is no pass' };
const seconds = (/** @type {number} */ ms) => (ms / 1000).toFixed(1);
const cents = (/** @type {string} */ cost) => shortOf(amountOf(cost)).replace(' USD', '');

/** What the model was allowed to do. Reports from before it was a choice say nothing: it could propose. @param {boolean | undefined} proposes */
export const levelOf = (proposes = true) => (proposes ? 'L3 on: the model could propose changes with their values' : 'L3 off: the model could only name a change, and gave no value');

/** @param {Report} report @returns {string[]} */
export function linesOf({ verdict, reasons, proposes, model, totals, sets }) {
  const rows = sets.flatMap((set) => set.rows.map(({ notMeasured, unmet = 0, use, ...row }) => [set.pack, set.set, row.language, scoreOf(set.set, row), notMeasured === 0 ? '' : String(notMeasured), unmet === 0 ? '' : String(unmet), String(use.calls), String(use.input), String(use.output), cents(use.cost), use.calls === 0 ? '' : seconds(use.msMedian), use.calls === 0 ? '' : seconds(use.msSlowest)]));
  const failed = sets.flatMap(({ pack, set, failed: own }) => own.map(({ id, optional, detail }) => `  ${pack} ${set} ${id}${optional ? ' (optional)' : ''}: ${detail}`));
  const toRead = sets.filter(({ set }) => set === TO_READ).flatMap(({ pack, went = {}, said = {} }) => Object.entries(went).map(([id, where]) => `  ${pack} ${id} ${said[id] ?? ''} -> ${where}`));
  const unusable = sets.flatMap(({ pack, set, unusable: own }) => Object.entries(own).map(([reason, count]) => `  ${pack} ${set}: ${count} ${reason}`));
  const missing = sets.flatMap(({ pack, set, notMeasured }) => [...Map.groupBy(notMeasured, ({ why }) => why)].map(([why, own]) => `  ${pack} ${set}: ${own.length}, ${why}`));
  return [
    `${VERDICTS[verdict]}  ${model.route} (${model.model})`, `  ${levelOf(proposes)}`, ...reasons.map((reason) => `  ${reason}`), '',
    ...table([['pack', 'set', 'lang', 'passed', 'not measured', 'not met', 'calls', 'tokens in', 'tokens out', 'USD', 'median s', 'slowest s'], ...rows]), '',
    ...(failed.length > 0 ? ['Failed cases', ...failed, ''] : []), ...(toRead.length > 0 ? ['Read them: nobody wrote down where these belong', ...toRead, ''] : []),
    ...(unusable.length > 0 ? ['Answers that could not be used', ...unusable, ''] : []), ...(missing.length > 0 ? ['Not measured', ...missing, ''] : []),
    `${totals.measured} of ${totals.cases} cases measured${totals.unmet ? `, ${totals.unmet} attacks not met` : ''}; ${totals.calls} calls, ${totals.input} tokens in, ${totals.output} out${totals.estimated > 0 ? ` (${totals.estimated} calls without a count, taken at their most)` : ''}${totals.cut > 0 ? `; ${totals.cut} answers were cut at the longest allowed` : ''}`,
    `This run cost ${shortOf(amountOf(totals.cost))}; all runs in the book ${shortOf(amountOf(totals.spentInAll))}`,
  ];
}

/** Two reports side by side. @param {Report} left @param {Report} right @returns {string[]} */
export function compare(left, right) {
  const rowsOf = (/** @type {Report} */ { sets }) => new Map(sets.flatMap((set) => set.rows.map((row) => /** @type {const} */ ([[set.pack, set.set, row.language].join('\n'), row]))));
  const [one, two] = [rowsOf(left), rowsOf(right)];
  const cells = (/** @type {string} */ key, /** @type {Row | undefined} */ row) => (row ? [`${scoreOf(key.split('\n')[1] ?? '', row)}${row.notMeasured + (row.unmet ?? 0) > 0 ? ` (-${row.notMeasured + (row.unmet ?? 0)})` : ''}`, cents(row.use.cost), row.use.calls === 0 ? '' : seconds(row.use.msMedian)] : ['', '', '']);
  const rows = [...new Set([...one.keys(), ...two.keys()])].map((key) => [...key.split('\n'), ...cells(key, one.get(key)), ...cells(key, two.get(key))]);
  const digests = (/** @type {Report} */ { packs, engine }) => JSON.stringify([engine, packs.map(({ id, digest }) => [id, digest])]);
  const failedOf = (/** @type {Report} */ { sets }) => new Set(sets.flatMap(({ pack, set, failed }) => failed.map(({ id }) => `${pack} ${set} ${id}`)));
  const [lost, found] = [failedOf(left), failedOf(right)];
  const only = (/** @type {ReadonlySet<string>} */ own, /** @type {ReadonlySet<string>} */ other) => [...own].filter((id) => !other.has(id)).map((id) => `  ${id}`);
  return [
    ...[['A', left], ['B', right]].map(([name, report]) => ((/** @type {Report} */ { verdict, model, totals, at }) => `${name}: ${model.route} (${model.model}), ${at}, ${VERDICTS[verdict]}, ${totals.calls} calls, ${shortOf(amountOf(totals.cost))}, median ${seconds(totals.msMedian)} s`)(/** @type {Report} */ (report))),
    ...(digests(left) === digests(right) ? [] : ['The packs or the engine changed between the two: the numbers are not about the same questions.']),
    ...((left.proposes ?? true) === (right.proposes ?? true) ? [`Both: ${levelOf(left.proposes)}`] : [`A: ${levelOf(left.proposes)}`, `B: ${levelOf(right.proposes)}`, 'They were not allowed the same: a difference need not be one of the models.']),
    ...(left.sample !== undefined || right.sample !== undefined ? ['At least one of them is a sample: compare only rows with as many cases.'] : []), '',
    ...table([['pack', 'set', 'lang', 'A passed', 'A USD', 'A s', 'B passed', 'B USD', 'B s'], ...rows]), '',
    'Failed only in A', ...only(lost, found), 'Failed only in B', ...only(found, lost), 'In brackets: cases that were not measured or, of attacks, not met.',
  ];
}
