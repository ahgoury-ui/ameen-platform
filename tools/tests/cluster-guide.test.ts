/** The cluster test runs the steps of the guide. This finds out without a cluster that they are there, and that they name what the chart and its examples have. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { STEPS } from '../cluster/guide.js';
import { ROOT } from './server-helpers.js';

test('the guide has each step of a cluster once, and an update differs from an installation only in its verb', () => {
  assert.equal(STEPS.upgrade, STEPS.install.replace('helm install', 'helm upgrade'));
  const [, chart = ''] = /helm install ameen (\S+) /.exec(STEPS.install) ?? [];
  assert.ok(existsSync(join(ROOT, chart, 'Chart.yaml')), chart);
  assert.match(STEPS.secrets, /pod-security\.kubernetes\.io\/enforce=restricted/);
  assert.match(STEPS.backup, /cronjob\/ameen-backup/);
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
  for (const name of made) assert.ok(new RegExp(`\\b${name}\\b(?!-)`).test(example), `${name} is not in the example`);
});
