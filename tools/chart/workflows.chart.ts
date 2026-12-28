/** Our own reader of the workflows sees in them what a real reader of YAML sees, which Helm brings along. */
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { repoRoot } from '../lib/files.mjs';
import { openChart } from '../lib/helm.mjs';
import { readWorkflow } from '../lib/workflow-yaml.mjs';

const chart = openChart();
after(() => chart.close());
const DIRECTORY = join(repoRoot, '.github/workflows');

test('each workflow, read by Helm, is the same', () => {
  const folder = join(chart.base, 'workflows');
  mkdirSync(join(folder, 'templates'), { recursive: true });
  writeFileSync(join(folder, 'Chart.yaml'), 'apiVersion: v2\nname: workflows\nversion: 0.0.0\n');
  writeFileSync(join(folder, 'templates/all.yaml'), '{{ range $path, $_ := .Files.Glob "*.yml" }}\n---\n{{ dict "file" $path "read" ($.Files.Get $path | fromYaml) | toJson }}{{ end }}\n');
  const files = readdirSync(DIRECTORY);
  for (const file of files) copyFileSync(join(DIRECTORY, file), join(folder, file));
  const { status, stdout, stderr } = chart.helm('template', 'workflows', 'workflows');
  assert.equal(status, 0, stderr);
  const read = stdout.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as { file: string; read: Record<string, unknown> });
  assert.deepEqual(read.map(({ file }) => file).sort(), [...files].sort());
  for (const { file, read: theirs } of read) {
    // Older YAML takes the word `on` for true; GitHub does not.
    const { true: on, ...rest } = theirs;
    const ours = readWorkflow(readFileSync(join(DIRECTORY, file), 'utf8'));
    assert.deepEqual(JSON.parse(JSON.stringify(ours)), on === undefined ? theirs : { ...rest, on }, file);
  }
});
