/** Which weaknesses stop a release, and which lists of parts are none. Reports as grype 0.124 and syft 1.58 write them, cut to what is read. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gaps, librariesOf } from '../release/sbom.mjs';
import { LONGEST_DAYS, checkAccepted, judge } from '../release/verdict.mjs';
import { repoRoot } from './helpers.js';

type Plain = Record<string, any>;
const digest = `sha256:${'a'.repeat(64)}`;
const now = new Date('2026-12-28T10:00:00Z');
const match = (id: string, severity: string, state: string, versions: string[], name = 'lodash', related: string[] = []): Plain => ({ vulnerability: { id, severity, fix: { state, versions } }, relatedVulnerabilities: related.map((one) => ({ id: one })), artifact: { name, version: '4.17.4' } });
const report = (matches: Plain[], over: Plain = {}): Plain => ({ matches, source: { target: { manifestDigest: digest } }, distro: { name: 'debian', version: '13.8' }, descriptor: { db: { status: { built: '2026-12-28T06:27:11Z' } } }, ...over });
const verdict = (of: Plain, accepted: unknown = []) => judge(of, { digest, accepted, now });
const exception = (over: Plain = {}): Plain => ({ id: 'CVE-2019-10744', package: 'lodash', reason: 'nothing calls the function that is weak here', until: '2027-01-31', ...over });
const BAD = match('GHSA-jf85-cpcp-j695', 'Critical', 'fixed', ['4.17.12'], 'lodash', ['CVE-2019-10744']);

test('high or critical with a corrected version stops, and says where it is corrected', () => {
  assert.deepEqual(verdict(report([BAD])).stops, ['GHSA-jf85-cpcp-j695 (critical) in lodash 4.17.4: corrected in 4.17.12']);
  assert.equal(verdict(report([match('CVE-1', 'High', 'fixed', ['2'])])).stops.length, 1);
  assert.equal(verdict(report([match('CVE-1', 'Severe', 'fixed', ['2'])])).stops.length, 1, 'a word nobody knows counts as bad');
  assert.equal(verdict(report([match('CVE-1', 'High', '', ['2'])])).stops.length, 1, 'a version that corrects it is enough');
});

test('without a corrected version, or less than high, it is said and stops nothing', () => {
  const { stops, passes } = verdict(report([match('CVE-1', 'High', 'wont-fix', []), match('CVE-2', 'Medium', 'fixed', ['2'])]));
  assert.deepEqual([stops, passes.length], [[], 2]);
  assert.match(passes[0] ?? '', /there is no corrected version yet/);
});

test('an exception holds for one weakness in one package until its day, by any of the names the weakness has', () => {
  assert.deepEqual(verdict(report([BAD]), [exception()]).stops, []);
  assert.match(verdict(report([BAD]), [exception()]).passes[0] ?? '', /accepted until 2027-01-31, because nothing calls/);
  assert.deepEqual(verdict(report([BAD]), [exception({ until: '2026-12-28' })]).stops, [], 'its last day counts');
  assert.equal(verdict(report([BAD]), [exception({ package: 'pg' })]).stops.length, 1);
  assert.equal(verdict(report([BAD]), [exception({ id: 'CVE-2' })]).stops.length, 1);
});

test('an exception that is over stops the release, also where nothing is found any more', () => {
  assert.match(verdict(report([]), [exception({ until: '2026-12-27' })]).stops.join(), /was over on 2026-12-27/);
});

test('an exception without a reason, without an end, for ever, or twice is none', () => {
  for (const [over, says] of [[{ reason: 'later' }, /no reason/], [{ reason: '' }, /must have/], [{ until: undefined }, /must have/], [{ until: 'soon' }, /no date/], [{ until: '2099-01-01' }, new RegExp(`more than ${LONGEST_DAYS} days`)], [{ note: 'x' }, /nothing else/]] as const) assert.match(checkAccepted([exception(over)], now).join(), says);
  assert.match(checkAccepted([exception(), exception()], now).join(), /there twice/);
  assert.match(checkAccepted(undefined, now).join(), /not a list/);
  assert.match(checkAccepted([null], now).join(), /must have/);
});

test('a report that proves nothing stops the release', () => {
  for (const [over, says] of [[{ matches: undefined }, /no list of findings/], [{ source: { target: { manifestDigest: `sha256:${'b'.repeat(64)}` } } }, /not about sha256:a/], [{ ignoredMatches: [{}] }, /left 1 findings out/], [{ distro: {} }, /looked at none of its packages/], [{ descriptor: { db: { status: { built: '2026-12-20T00:00:00Z' } } } }, /not of the last/], [{ descriptor: {} }, /not of the last/]] as const) assert.match(verdict(report([], over)).stops.join(), says);
});

test('the list of exceptions of this repository is one', () => {
  const { accepted } = JSON.parse(readFileSync(join(repoRoot, 'deploy/release/accepted-weaknesses.json'), 'utf8')) as { accepted: Plain[] };
  // An end that has passed is for the release to notice, and not for everybody's tests on that morning.
  assert.deepEqual(checkAccepted(accepted, new Date(Math.min(Date.now(), ...accepted.map(({ until }) => Date.parse(until))))), []);
});

test('a list of parts has the base, the libraries of our packages and what is built into the console, and is about this image', () => {
  const libraries = librariesOf();
  for (const name of ['pg', 'pdfjs-dist', 'onnxruntime-web', 'react', 'react-dom']) assert.ok(libraries.some((one) => new RegExp(`^${name}@\\d`).test(one)), name);
  const parts = [...libraries, 'libc6@1', 'libssl3t64@1', 'node@24', 'util-linux@1', 'libcap-ng0@1', 'ca-certificates@1'].map((one) => ({ name: one.slice(0, one.lastIndexOf('@')), version: one.slice(one.lastIndexOf('@') + 1) }));
  const list = (components: object[]): Plain => ({ bomFormat: 'CycloneDX', components, metadata: { component: { version: digest } } });
  assert.deepEqual(gaps(list(parts), digest, libraries), []);
  assert.match(gaps(list(parts.filter(({ name }) => name !== 'react')), digest, libraries).join(), /^react@[\d.]+ is missing$/);
  assert.match(gaps(list(parts.filter(({ name }) => name !== 'util-linux')), digest, libraries).join(), /^util-linux is missing$/);
  assert.match(gaps(list(parts), `sha256:${'b'.repeat(64)}`, libraries).join(), /it is about/);
  assert.match(gaps({}, digest, libraries).join(), /no list of CycloneDX/);
});
