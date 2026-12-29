/**
 * How the figures of the platform are called in Prometheus when it takes them over OTLP, and which names a query
 * uses. The rule is that of Prometheus itself (`UnderscoreEscapingWithSuffixes`, the default of 3.17.0): signs
 * that a name may not have become `_`, the unit follows as a word, and a sum ends in `_total`. That it is right
 * is found out with a real one, by tools/test-observability.mjs.
 */
import { TELEMETRY_ATTRIBUTES, TELEMETRY_METRICS } from '@ameen/kernel';

/** @typedef {{ readonly metric: string, readonly labels: ReadonlyMap<string, string | undefined> }} Series what it is among our own names; of a label also, and nothing for one Prometheus adds */
/** @typedef {{ readonly label: string, readonly is: string, readonly value: string }} Matcher */

/** @param {string} name */
export const labelOf = (name) => name.replace(/[^a-zA-Z0-9]+/g, '_');
/** Units in words, as far as the platform has them. `{…}` and `1` have none. @type {Readonly<Record<string, string>>} */
const UNITS = { s: '_seconds' };

/** Every name in Prometheus with the labels it can have. @returns {ReadonlyMap<string, Series>} */
export function prometheusNames() {
  /** @type {Map<string, Series>} */
  const names = new Map();
  for (const [metric, { kind, unit, labels }] of Object.entries(TELEMETRY_METRICS)) {
    if (UNITS[unit] === undefined && unit !== '1' && !unit.startsWith('{')) throw new Error(`${metric}: nobody said how the unit ${unit} is written`);
    const base = `${labelOf(metric)}${UNITS[unit] ?? ''}`;
    // `job` and `instance` are the service and the node.
    const own = new Map([...['ameen.tenant.id', 'otel.metric.overflow', ...labels].map((name) => /** @type {[string, string]} */ ([labelOf(name), name])), /** @type {[string, undefined]} */ (['job', undefined]), /** @type {[string, undefined]} */ (['instance', undefined])]);
    if (kind === 'counter') names.set(`${base}_total`, { metric, labels: own });
    else if (kind === 'gauge') names.set(base, { metric, labels: own });
    else {
      names.set(`${base}_bucket`, { metric, labels: new Map([...own, ['le', undefined]]) });
      for (const part of ['_sum', '_count']) names.set(base + part, { metric, labels: own });
    }
  }
  return names;
}

const WORDS = new Set(['and', 'or', 'unless', 'bool', 'offset', 'inf', 'nan']);
const GROUPED = /\b(by|without|on|ignoring|group_left|group_right)\s*\(([^)]*)\)/g;

/** The metrics a query names with what it asks of their labels, and the labels it groups by. @param {string} expr */
export function namesIn(expr) {
  /** @type {string[]} */
  const grouped = [];
  // Texts may hold anything, so they are put away first.
  /** @type {string[]} */
  const texts = [];
  const bare = expr.replace(/"((?:[^"\\]|\\.)*)"/g, (_, text) => `"${texts.push(text) - 1}"`).replace(GROUPED, (_, _word, labels) => (grouped.push(...labels.split(',').map((/** @type {string} */ one) => one.trim()).filter((/** @type {string} */ one) => one !== '')), ' ')).replace(/\[[^\]]*\]/g, ' ');
  /** @type {{ name: string, matchers: Matcher[] }[]} */
  const metrics = [];
  for (const [, name = '', open, inside = ''] of bare.matchAll(/([a-zA-Z_:][\w:]*)\s*(?:(\()|\{([^}]*)\})?/g)) {
    if (open !== undefined || WORDS.has(name.toLowerCase())) continue;
    const matchers = [...inside.matchAll(/(\w+)\s*(=~|!~|!=|=)\s*"(\d+)"/g)].map(([, label = '', is = '', at]) => ({ label, is, value: texts[Number(at)] ?? '' }));
    metrics.push({ name, matchers });
  }
  return { metrics, grouped };
}

const ENDS = /^(?:\w+(?:\|\w+)*)$/;
/** What of a query is not as the platform sends it. `more` holds the names that rules make, with their labels. @param {string} expr @param {ReadonlyMap<string, readonly string[]>} more @returns {string[]} */
export function strangeIn(expr, more) {
  const known = prometheusNames();
  const { metrics, grouped } = namesIn(expr);
  /** @type {string[]} */
  const strange = metrics.length === 0 ? ['it names no metric'] : [];
  for (const { name, matchers } of metrics) {
    const series = known.get(name);
    const made = more.get(name);
    if (!series && !made) strange.push(`${name} is no metric of the platform`);
    for (const { label, value, is } of matchers) {
      if (!(series ? series.labels.has(label) : (made ?? []).includes(label))) strange.push(`${name} has no label ${label}`);
      const attribute = series?.labels.get(label);
      const values = attribute === undefined ? undefined : TELEMETRY_ATTRIBUTES[/** @type {keyof typeof TELEMETRY_ATTRIBUTES} */ (attribute)];
      // A variable of a dashboard stands for whatever is there.
      if (!Array.isArray(values) || value === '' || value.startsWith('$')) continue;
      const wanted = is.endsWith('~') ? (ENDS.test(value) ? value.split('|') : []) : [value];
      if (wanted.length === 0) strange.push(`${label}: ${value} is no list of values`);
      for (const one of wanted) if (!values.includes(one)) strange.push(`${label} is never ${one}`);
    }
  }
  const all = new Set(metrics.flatMap(({ name }) => [...(known.get(name)?.labels.keys() ?? more.get(name) ?? [])]));
  for (const label of grouped) if (!all.has(label)) strange.push(`it groups by ${label}, which nothing in it has`);
  return strange;
}
