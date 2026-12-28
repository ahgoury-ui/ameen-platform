/** The cluster test runs the steps of the guide. This finds out without a cluster that they are there, and that they name what the chart and its examples have. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SECTION, STEPS } from '../cluster/guide.js';
import { ROOT } from './server-helpers.js';

test('the guide has each step of a cluster once, and an update differs from an installation only in its verb', () => {
  assert.equal(STEPS.upgrade, STEPS.install.replace('helm install ameen ', 'helm upgrade "$serves" '));
  // Without it Helm says that all is well while no pod has started.
  for (const step of [STEPS.install, STEPS.upgrade, STEPS.carryOut, STEPS.stop, STEPS.restore]) assert.match(step, /^helm .* --wait --timeout \d+m/m);
  const [, chart = ''] = /helm install ameen (\S+) /.exec(STEPS.install) ?? [];
  assert.ok(existsSync(join(ROOT, chart, 'Chart.yaml')), chart);
  assert.match(STEPS.secrets, /pod-security\.kubernetes\.io\/enforce=restricted/);
  assert.match(STEPS.backup, /cronjob\/\$serves-backup/);
});

test('after the installation no command of the section names one colour: each asks for the release that serves, and without that name does nothing', () => {
  const later = [STEPS.upgrade, STEPS.backup, STEPS.carryOut, STEPS.stop, STEPS.carryIn, STEPS.restore];
  for (const step of later) assert.ok(step.includes('$serves') && !/helm \w+ ameen |\/ameen-/.test(step.replaceAll('/backups/', '')), step);
  assert.doesNotMatch(SECTION.split('serves=ameen')[1]?.replaceAll(/ameen-(?:backups|test)/g, '') ?? 'none', /(?:job|cronjob|deployment)\/ameen-|helm (?:upgrade|rollback|history) ameen /);
});

test('Helm waits longer than the migration may take: it does not give up while the job goes on', () => {
  const values = readFileSync(join(ROOT, 'deploy/helm/ameen/values.yaml'), 'utf8');
  const deadline = Number(/^ {2}deadlineSeconds: (\d+)$/m.exec(values)?.[1]);
  for (const step of [STEPS.install, STEPS.upgrade]) assert.ok(Number(/--timeout (\d+)m\b/.exec(step)?.[1]) * 60 >= deadline + 60, `${deadline} s: ${step}`);
});

test('the secrets that the guide makes are the ones the example names', () => {
  const example = readFileSync(join(ROOT, 'deploy/helm/examples/kubernetes.yaml'), 'utf8');
  const made = [...STEPS.secrets.matchAll(/create secret \S+ (\S+)/g)].map(([, name = '']) => name);
  assert.ok(made.length >= 5, made.join(' '));
  assert.equal([...STEPS.secrets.matchAll(/ --from-(\S+?)=/g)].filter(([, how]) => how !== 'file').length, 0, 'a value on a command line is in the history of the shell');
  assert.equal(made.length, [...STEPS.secrets.matchAll(/create secret generic \S+ --from-file=/g)].length);
  for (const name of made) assert.ok(new RegExp(`\\b${name}\\b(?!-)`).test(example), `${name} is not in the example`);
});

test('every command of the section says its namespace, in the blocks and in the sentences', () => {
  const commands = SECTION.replaceAll(/\\\n/g, ' ').split('\n').flatMap((line) => (/^\s*(inside\(\) \{ )?(helm|kubectl) /.test(line) ? [line] : [...line.matchAll(/`((?:helm|kubectl) [^`]*)`/g)].map(([, command = '']) => command)));
  assert.ok(commands.length >= 20, `${commands.length}`);
  // Names of commands alone, and what is said of the namespace itself.
  const without = commands.filter((command) => !/ --namespace ameen( |$)/.test(command) && !/^\s*kubectl (create|label) namespace ameen/.test(command) && !/^(helm (upgrade|install)|kubectl (scale|cp|debug))$/.test(command));
  assert.deepEqual(without, []);
});
