/** The table that lays the platform beside laws and standards: it holds together, names what exists, claims nothing and shows its gaps. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadFrameworks, readFrameworks, standingOf } from '@ameen/control-plane';
import { ROOT } from './server-helpers.js';

const DIRECTORY = join(ROOT, 'frameworks');
const raw = (): Map<string, any> => new Map(readdirSync(DIRECTORY).map((name) => [name, JSON.parse(readFileSync(join(DIRECTORY, name), 'utf8'))]));
/** The source of every package and tool in one text, to look a type of record up in. */
const source = (): string => (readdirSync(join(ROOT, 'packages'), { recursive: true }) as string[]).filter((path) => /^[a-z-]+[\\/]src[\\/].*\.ts$/.test(path)).map((path) => readFileSync(join(ROOT, 'packages', path), 'utf8')).join('\n');

test('the frameworks of the build plan are there, and what a control names exists', async () => {
  const { controls, frameworks } = await loadFrameworks(DIRECTORY);
  assert.deepEqual(frameworks.map(({ id }) => id), ['cbuae', 'eu-ai-act', 'gdpr', 'iso-27001', 'iso-42001', 'nist-ai-rmf', 'soc-2', 'uae-pdpl']);
  assert.deepEqual(controls.flatMap(({ id, shownBy }) => shownBy.filter((path) => !existsSync(join(ROOT, path))).map((path) => `${id}: ${path}`)), []);
  const text = source();
  // A type is written out, or put together of its beginning and what happened: `consent.${what}`.
  const missing = controls.flatMap(({ id, records }) => records.filter((type) => !['receipt', 'checkpoint'].includes(type) && (type.endsWith('.*') ? !text.includes(type.slice(0, -1)) : !text.includes(`'${type}'`) && !text.includes(`${type.slice(0, type.lastIndexOf('.') + 1)}\${`))).map((type) => `${id}: ${type}`));
  assert.deepEqual(missing, []);
  const used = new Set(frameworks.flatMap(({ rows }) => rows.flatMap((row) => row.controls)));
  assert.deepEqual(controls.filter(({ id }) => !used.has(id)).map(({ id }) => id), [], 'a control no clause asks for');
});

test('gaps stay visible, and nothing is confirmed that nobody read', async () => {
  const { frameworks } = await loadFrameworks(DIRECTORY);
  for (const framework of frameworks) {
    const { rows, fit, mark } = standingOf(framework);
    assert.equal(mark.confirmed + mark.secondary + mark.not_confirmed, rows, framework.id);
    assert.ok(fit.customer > 0, `${framework.id}: something is always left to whoever uses it`);
  }
  assert.ok(frameworks.reduce((sum, one) => sum + standingOf(one).fit.not_met, 0) > 0, 'a table without a gap was written to please');
  // The texts of these have to be bought: whatever is said of them comes from others.
  for (const id of ['iso-42001', 'iso-27001']) assert.equal(standingOf(frameworks.find((one) => one.id === id) as (typeof frameworks)[number]).mark.confirmed, 0, id);
});

test('a control that finds only some things, or that a setting switches off, says so', async () => {
  const { controls } = await loadFrameworks(DIRECTORY);
  const limits = new Map(controls.map(({ id, limits: said }) => [id, said ?? '']));
  const wanted: Readonly<Record<string, RegExp>> = {
    K04: /One person is enough for roles/, K12: /Names and addresses in free text are not found[^]*switch the replacing off \(privacy\.anonymiseModelInput\)/, K13: /does not restrict its regions/, K14: /unlimited/, K16: /Without a schedule nothing is removed/,
    K19: /not recognised/, K21: /inner network/, K24: /only once the operator has set them up/, K30: /only where the repository is set/, K34: /until the operator has set up/,
  };
  for (const [id, said] of Object.entries(wanted)) assert.match(limits.get(id) as string, said, id);
  // The settings these rest on are named as the code names them.
  assert.ok(source().includes('anonymiseModelInput'));
});

test('no row, note or title says that anything is met or that anybody attested it', () => {
  // Words that claim, unless the sentence denies them. `Conformity` is the name of a procedure in one of the laws.
  const claims = /\b(?:is|are|fully|we) compliant\b|\bcomplies with\b|\bguarantee[sd]?\b|\bensures? compliance\b|\baccredited\b|\battested\b|\b100 ?%/i;
  for (const [name, content] of raw()) {
    const found = [...JSON.stringify(content).matchAll(new RegExp(claims, 'gi'))].map(([word]) => word);
    assert.deepEqual(found, [], name);
  }
});

test('a table that contradicts itself, names what is not there or hides something is refused', async () => {
  const broken = (name: string, change: (content: any) => void): Map<string, unknown> => {
    const files = raw();
    change(files.get(name));
    return files;
  };
  const row = (change: (row: any, all: any) => void) => broken('gdpr.json', (content) => change(content.rows[0], content));
  const cases: Readonly<Record<string, readonly [Map<string, unknown>, RegExp]>> = {
    'a control that is not there': [row((one) => one.controls.push('K99')), /K99, which is not known/],
    'contributing without saying by what': [row((one) => (one.controls = [])), /without saying by what/],
    'a control without contributing': [row((one) => (one.fit = ['customer'])), /without saying by what/],
    'nobody it is for': [row((one) => ([one.fit, one.controls] = [[], []])), /whose it is/],
    'a mark that is not one': [row((one) => (one.mark = 'met')), /how far it was confirmed/],
    'no mark': [row((one) => delete one.mark), /has no mark/],
    'confirmed by nothing': [row((one) => (one.sources = [])), /confirmed by nothing/],
    'a source that is not there': [row((one) => one.sources.push('X9')), /X9, which is not known/],
    'something nobody would see': [row((one) => (one.hidden = 'x')), /hidden that is not known/],
    'the same clause twice': [row((one, all) => all.rows.push(one)), /a clause twice/],
    'nothing that shows it': [broken('controls.json', (content) => (content[0].shownBy = [])), /nothing shows it/],
    'a limit that says nothing': [broken('controls.json', (content) => (content[0].limits = ' ')), /limits: is not a usable text/],
    'a control twice': [broken('controls.json', (content) => content.push(content[0])), /a control twice/],
    'another name than its file': [broken('gdpr.json', (content) => (content.id = 'other')), /not named as what it holds/],
  };
  for (const [name, [files, why]] of Object.entries(cases)) assert.throws(() => readFrameworks(files), why, name);

  const directory = await mkdtemp(join(tmpdir(), 'ameen-frameworks-'));
  try {
    assert.deepEqual(await loadFrameworks(join(directory, 'none')), { controls: [], frameworks: [] });
    mkdirSync(join(directory, 'some'));
    writeFileSync(join(directory, 'some', 'controls.json'), '[');
    await assert.rejects(loadFrameworks(join(directory, 'some')), /cannot be read as JSON/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
