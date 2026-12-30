/**
 * The threat model as data (security/threat-model.json): what it must say to be one, and what the
 * results of a test run say of the tests its controls name. Nothing here runs a test.
 */

export const STRIDE = ['spoofing', 'tampering', 'repudiation', 'information_disclosure', 'denial_of_service', 'elevation_of_privilege'];

/**
 * A test by the file it is written in and its full name. `skippedWhere`: it may be skipped, and where. `standIn`: the
 * skipped test that stands in its place there, for tests that are not even told of where they cannot run.
 * @typedef {{ file: string, name: string, standIn?: { file: string, name: string }, skippedWhere?: string }} Link
 */
/** @typedef {{ id: string, title: string, layer: string, stride: string[], owasp?: string[], tests: Link[], limits?: string }} Control */
/** @typedef {{ layer?: string, stride?: string, owasp?: string, why: string }} Open */
/** @typedef {{ sources: { name: string, edition: string, url: string, opened: string }[], layers: { id: string, name: string }[], owasp: { id: string, title: string }[], controls: Control[], open: Open[], remaining: { id: string, title: string }[] }} ThreatModel */
/** @typedef {{ file: string, name: string, result: string, reason?: string }} Result */

const isText = (/** @type {unknown} */ value) => typeof value === 'string' && value.trim() !== '';
const isList = (/** @type {unknown} */ value) => Array.isArray(value);

/**
 * @param {unknown} link
 * @param {string} where
 * @param {(path: string) => boolean} exists
 * @returns {string[]}
 */
function linkProblems(link, where, exists) {
  const { file, name, standIn, skippedWhere } = /** @type {Partial<Link>} */ (link ?? {});
  if (!isText(file) || !isText(name)) return [`${where}: a test is named by its file and its name`];
  /** @type {string[]} */
  const problems = [];
  if (!exists(/** @type {string} */ (file))) problems.push(`${where}: ${file} does not exist`);
  if (skippedWhere !== undefined && !isText(skippedWhere)) problems.push(`${where}: "skippedWhere" says where the test is skipped and why`);
  if (standIn !== undefined && (skippedWhere === undefined || !isText(standIn?.file) || !isText(standIn?.name) || !exists(standIn.file))) problems.push(`${where}: a stand-in is a test by its file and its name, and "skippedWhere" says where it stands in`);
  return problems;
}

/**
 * @param {ThreatModel} model
 * @param {(path: string) => boolean} exists
 * @returns {string[]}
 */
function controlProblems(model, exists) {
  const layers = new Set(model.layers.map(({ id }) => id));
  const entries = new Set(model.owasp.map(({ id }) => id));
  const seen = new Set();
  return model.controls.flatMap((control, index) => {
    const where = isText(control?.id) ? control.id : `control ${index + 1}`;
    /** @type {string[]} */
    const problems = [];
    if (!isText(control?.id) || !isText(control?.title)) problems.push(`${where}: a control has an id and a title`);
    if (seen.has(control?.id)) problems.push(`${where}: this id is used twice`);
    seen.add(control?.id);
    if (!layers.has(control?.layer)) problems.push(`${where}: "${control?.layer}" is no layer of the model`);
    if (!isList(control?.stride) || control.stride.length === 0 || control.stride.some((kind) => !STRIDE.includes(kind))) problems.push(`${where}: "stride" names at least one of ${STRIDE.join(', ')}`);
    if (control?.owasp !== undefined && (!isList(control.owasp) || control.owasp.some((id) => !entries.has(id)))) problems.push(`${where}: "owasp" names entries of the list in the model`);
    if (!isList(control?.tests) || control.tests.length === 0) problems.push(`${where}: a control names at least one test`);
    else problems.push(...control.tests.flatMap((link) => linkProblems(link, where, exists)));
    return problems;
  });
}

/**
 * What is wrong with the model itself: its form, and every place it leaves empty without saying so.
 * A cell of layer and kind of threat has a control or a line under "open" that says why not; so has every entry of the OWASP list.
 * @param {unknown} value
 * @param {(path: string) => boolean} exists
 * @returns {string[]}
 */
export function modelProblems(value, exists) {
  const model = /** @type {ThreatModel} */ (value);
  for (const part of ['sources', 'layers', 'owasp', 'controls', 'open', 'remaining']) {
    if (!isList(/** @type {Record<string, unknown>} */ (model ?? {})[part])) return [`the model has no list "${part}"`];
  }
  const problems = controlProblems(model, exists);
  for (const source of model.sources) if (!isText(source?.name) || !isText(source?.edition) || !/^https:\/\//.test(source?.url ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(source?.opened ?? '')) problems.push(`source ${source?.name ?? '?'}: a source has a name, an edition, an address and the day it was opened`);
  if (model.sources.length === 0) problems.push('the model names no source');
  if (model.owasp.length !== 10) problems.push(`the list of OWASP has ten entries, and the model has ${model.owasp.length}`);
  for (const one of model.open) if (!isText(one?.why) || (one.owasp === undefined && (one.layer === undefined || !STRIDE.includes(one.stride ?? '')))) problems.push(`open: every line names a layer and a kind of threat, or an entry of OWASP, and says why (${JSON.stringify(one)})`);
  for (const one of model.remaining) if (!isText(one?.id) || !isText(one?.title)) problems.push('remaining: every risk that remains has an id and a title');
  for (const { id } of model.layers) {
    for (const kind of STRIDE) {
      const held = model.controls.some((control) => control?.layer === id && isList(control.stride) && control.stride.includes(kind));
      if (!held && !model.open.some((one) => one?.layer === id && one.stride === kind)) problems.push(`${id}, ${kind}: no control, and nothing under "open" says why`);
    }
  }
  for (const { id } of model.owasp) {
    const held = model.controls.some((control) => isList(control?.owasp) && /** @type {string[]} */ (control.owasp).includes(id));
    if (!held && !model.open.some((one) => one?.owasp === id)) problems.push(`${id}: no control, and nothing under "open" says why`);
  }
  return problems;
}

/**
 * The lines of a results file. Undefined where the run it tells of did not end.
 * @param {string} text
 * @returns {{ results: Result[], started: string, status: number } | undefined}
 */
export function readResults(text) {
  const lines = text.split('\n').filter((line) => line !== '').map((line) => {
    try {
      return /** @type {Record<string, unknown>} */ (JSON.parse(line));
    } catch {
      return {};
    }
  });
  const [first, last] = [lines[0], lines.at(-1)];
  if (typeof first?.['started'] !== 'string' || typeof last?.['ended'] !== 'string' || typeof last['status'] !== 'number') return undefined;
  return { results: /** @type {Result[]} */ (/** @type {unknown} */ (lines.filter((line) => typeof line['file'] === 'string' && typeof line['name'] === 'string'))), started: first['started'], status: last['status'] };
}

/**
 * What the run says of one named test: `passed`, `skipped` with the reason, or what is wrong.
 * A test that is skipped counts as that only where the model says where it is skipped; otherwise it is a fault.
 * @param {Link} link
 * @param {readonly Result[]} results
 * @returns {{ passed: true } | { skipped: string } | { wrong: string }}
 */
export function judgeLink(link, results) {
  const own = results.filter(({ file, name }) => file === link.file && name === link.name);
  // The stand-in counts only where the test itself is not told of, and only as skipped: a stand-in that ran says nothing of the test.
  const found = own.length > 0 || link.standIn === undefined ? own : results.filter(({ file, name, result }) => file === link.standIn?.file && name === link.standIn.name && result === 'skip');
  if (found.length === 0) return { wrong: 'is not among the tests that ran: it was renamed or removed, or its file did not run' };
  if (found.some(({ result }) => result === 'fail')) return { wrong: 'failed' };
  const idle = found.filter(({ result }) => result !== 'pass');
  if (idle.length === 0) return { passed: true };
  if (link.skippedWhere === undefined) return { wrong: `was ${idle[0]?.result === 'todo' ? 'only marked as to do' : 'skipped'}, and the model does not say that it may be${idle[0]?.reason ? ` (${idle[0].reason})` : ''}` };
  return { skipped: `${link.skippedWhere}${idle[0]?.reason ? `; the test says: ${idle[0].reason}` : ''}` };
}

/**
 * Every control against the results: the faults, the tests that were skipped where the model says they may be,
 * and the controls of which no test passed in this run.
 * @param {ThreatModel} model
 * @param {readonly Result[]} results
 */
export function judgeModel(model, results) {
  /** @type {string[]} */
  const faults = [];
  /** @type {string[]} */
  const skipped = [];
  /** @type {string[]} */
  const notShown = [];
  let passed = 0;
  for (const control of model.controls) {
    let own = 0;
    for (const link of control.tests) {
      const said = judgeLink(link, results);
      if ('wrong' in said) faults.push(`${control.id}: ${link.file}: "${link.name}" ${said.wrong}`);
      else if ('skipped' in said) skipped.push(`${control.id}: ${link.file}: "${link.name}": ${said.skipped}`);
      else own += 1;
    }
    passed += own;
    if (own === 0) notShown.push(control.id);
  }
  return { faults, skipped, notShown, passed };
}
