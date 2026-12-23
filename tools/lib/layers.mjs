/**
 * The layer table from docs/plan/2-ARCHITECTURE.md, section 3. A package may use any lower layer.
 * @type {Readonly<Record<string, number>>}
 */
export const LAYERS = {
  kernel: 1,
  store: 2,
  trust: 2,
  policy: 2,
  identity: 2,
  packs: 2,
  'model-gateway': 3,
  'action-gateway': 3,
  knowledge: 3,
  'agent-runtime': 4,
  evals: 4,
  channels: 5,
  'control-plane': 5,
  server: 5,
};

/**
 * The single exception to "downward only": the composition root wires the other edge packages.
 * See docs/decisions/0001-dependency-table.md.
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const INTRA_LAYER = {
  server: ['channels', 'control-plane'],
};

/**
 * @param {string} name
 * @returns {boolean}
 */
export function isKnownPackage(name) {
  return Object.hasOwn(LAYERS, name);
}

/**
 * @param {string} from
 * @param {string} to
 * @returns {boolean}
 */
export function mayDependOn(from, to) {
  const source = LAYERS[from];
  const target = LAYERS[to];
  if (source === undefined || target === undefined) return false;
  return target < source || (INTRA_LAYER[from]?.includes(to) ?? false);
}
