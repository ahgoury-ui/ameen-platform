/** The guide about the key exchange at the edge and the recipes agree: each recipe is named with what is known and from where, and no recipe sets what the guide says it leaves alone. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { repoRoot } from './helpers.js';

const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8').replaceAll('\r\n', '\n');
const GUIDE = read('docs/guides/edge.md');
const part = (title: string): string => GUIDE.split(/^### /m).find((text) => text.startsWith(`${title}\n`)) ?? '';
const ROWS = ['Compose', 'One machine with systemd', 'Helm on Kubernetes', 'Helm on OpenShift', 'Google Cloud, without a cluster', 'AWS, without a cluster', 'Azure, without a cluster'];

test('the guide names every recipe, and each part gives a source for what it says of an edge', () => {
  for (const row of ROWS) assert.match(GUIDE, new RegExp(`^\\| ${row} \\|`, 'm'), row);
  for (const title of ['Caddy (Compose, systemd)', 'Kubernetes', 'OpenShift', 'Google Cloud', 'AWS', 'Azure']) assert.match(part(title), /<https:\/\/[^>]+>/, title);
  assert.match(GUIDE, /^Looked up on \d{4}-\d{2}-\d{2}\./m);
});

test('Caddy keeps its own groups in the recipes, as the guide says', () => {
  assert.match(part('Caddy (Compose, systemd)'), /sets no `curves`/);
  assert.doesNotMatch(read('deploy/caddy/Caddyfile'), /^\s*curves\b/m);
  const [, version = ''] = /The image of the Compose recipe is Caddy (\d+\.\d+)/.exec(GUIDE) ?? [];
  const [major = 0, minor = 0] = version.split('.').map(Number);
  assert.ok(major > 2 || (major === 2 && minor >= 10), `Caddy ${version}`);
  assert.match(read('deploy/compose/compose.yaml'), /image: docker\.io\/library\/caddy:2-alpine@sha256:[0-9a-f]{64}/);
});

test('the policy the guide names for AWS is the one of the module, and its tests hold it', () => {
  const [, policy = ''] = /uses the security policy `([\w-]+)`/.exec(part('AWS')) ?? [];
  assert.match(policy, /-PQ-/);
  assert.ok(read('deploy/terraform/aws/front.tf').includes(`ssl_policy = "${policy}"`) || new RegExp(`ssl_policy\\s+= "${policy}"`).test(read('deploy/terraform/aws/front.tf')));
  assert.ok(read('deploy/terraform/aws/tests/serverless.tftest.hcl').includes(`== "${policy}"`));
  const [, before = ''] = /The policy the module had before, `([\w-]+)`/.exec(part('AWS')) ?? [];
  assert.ok(before !== '' && read('tools/clouds/breaches-aws.ts').includes(`"${before}"`), 'a test of the module puts the policy of before back');
});

test('Google is left at its default, and nothing is promised for Azure, in the guide and beside the resource', () => {
  assert.doesNotMatch(read('deploy/terraform/gcp/front.tf').replace(/^\s*#.*$/gm, ''), /post_quantum|DEFERRED/i);
  assert.match(part('Azure'), /\*\*So this recipe is not post-quantum-ready as far as anybody has written down\.\*\*/);
  assert.match(GUIDE, /^\| Azure, without a cluster \|[^\n]*\*\*not promised/m);
  assert.match(read('deploy/terraform/azure/apps.tf'), /# [^\n]*docs\/guides\/edge\.md/);
});

test('the chart, the image and the guides point at the script', () => {
  assert.match(read('deploy/helm/ameen/templates/NOTES.txt'), /tools\/check-edge\.mjs/);
  assert.match(read('tools/lib/image-parts.mjs'), /'check-edge\.mjs'/);
  for (const guide of ['deploy.md', 'clouds.md', 'README.md']) assert.match(read(`docs/guides/${guide}`), /\]\(edge\.md/, guide);
  for (const tool of ['tools/test-compose.mjs', 'tools/test-vm.mjs']) assert.match(read(tool), /check-edge|probeEdge/, tool);
});
