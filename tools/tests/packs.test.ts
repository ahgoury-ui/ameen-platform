import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { cryptoRegistry, type PrivateKeyRecord, type SignatureAlgorithm } from '@ameen/kernel';
import { DEVELOPMENT_KEYS } from '@ameen/packs';
import { makeTree, repoRoot, runTool } from './helpers.js';

const text = (en: string) => ({ en });
/** The smallest pack that loads. */
const MINI = {
  'packs/mini/pack.json': JSON.stringify({
    format: 2, id: 'mini', version: '1.0.0', displayName: text('Mini'), description: 'x', locales: ['en'], defaultLocale: 'en', autonomy: { ceiling: 'L2' }, retention: { rules: { transcripts: 10 } }, rulebook: [{ id: 'a', text: text('x') }],
    disclosures: [{ version: '1', locale: 'en', text: 'x', show: 'conversation_start' }], evals: [{ id: 'routing', kind: 'routing', threshold: 1, description: 'x' }],
  }),
  'packs/mini/agents/help.json': JSON.stringify({ id: 'help', displayName: text('Help'), description: 'x', ceiling: 'L2', routing: { patterns: ['help'], weight: 1 }, subAgents: [{ id: 'hours', displayName: text('Hours'), routing: { patterns: ['open'], weight: 1 }, actions: ['help.hours'] }] }),
  'packs/mini/actions/help.json': JSON.stringify({ actions: [{ id: 'help.hours', title: text('Hours'), description: 'x', access: 'read', riskTier: 'low', minStrategyLevel: 'L0', maxAutonomy: 'L2', slots: [], confirmation: 'never', resultMasking: [], dataClassification: 'public', idempotent: true, binding: { target: { kind: 'fixture' } } }] }),
  'packs/mini/fixtures/help.json': JSON.stringify({ fixtures: { 'help.hours': { default: { open: '09:00' } } } }),
  'packs/mini/evals/routing.jsonl': '{"id":"r-1","query":"when do you open","expect":{"agent":"help"}}\n',
};

test('packs are signed, load, are left alone when signed again, and fail when a file is changed', async (t) => {
  const root = makeTree(t, MINI);
  const unsigned = await runTool('run-pack-evals.mjs', root);
  assert.equal(unsigned.code, 1, unsigned.output);
  assert.match(unsigned.output, /no signature\.json/);

  const signed = await runTool('sign-packs.mjs', root);
  assert.equal(signed.code, 0, signed.output);
  assert.match(signed.output, /mini 1\.0\.0: signed with pack-development-ed25519/);
  const signature = readFileSync(join(root, 'packs/mini/signature.json'), 'utf8');
  assert.match((await runTool('sign-packs.mjs', root)).output, /its signature holds/);
  assert.equal(readFileSync(join(root, 'packs/mini/signature.json'), 'utf8'), signature);

  const checked = await runTool('run-pack-evals.mjs', root);
  assert.equal(checked.code, 0, checked.output);
  // Reading a set is not running it, and the output must not let anybody think so.
  assert.match(checked.output, /1 packs load; 1 evaluation sets with 1 cases can be read\. NOT RUN/);

  writeFileSync(join(root, 'packs/mini/fixtures/help.json'), JSON.stringify({ fixtures: { 'help.hours': { default: { open: '10:00' } } } }));
  const changed = await runTool('run-pack-evals.mjs', root);
  assert.equal(changed.code, 1, changed.output);
  assert.match(changed.output, /fixtures\/help\.json was changed/);
});

test('a pack that is not valid is named with its mistake, signed or not', async (t) => {
  const root = makeTree(t, { ...MINI, 'packs/mini/evals/routing.jsonl': '{"id":"r-1","query":"x","expect":{"agent":"nobody"}}\n' });
  await runTool('sign-packs.mjs', root);
  const { code, output } = await runTool('run-pack-evals.mjs', root);
  assert.equal(code, 1, output);
  assert.match(output, /packs\/mini\/evals\/routing\.jsonl: r-1: names the agent nobody/);
});

test('another key can sign, and its signature is not taken for the development one', async (t) => {
  const { privateKey } = cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'release-1' });
  const root = makeTree(t, { ...MINI, 'key.json': JSON.stringify({ keys: [cryptoRegistry.exportPrivateKey(privateKey)] }) });
  const { code, output } = await runTool('sign-packs.mjs', root, {}, ['--key', join(root, 'key.json'), 'mini']);
  assert.equal(code, 0, output);
  assert.match(output, /signed with release-1/);
  assert.equal(output.includes(cryptoRegistry.exportPrivateKey(privateKey).pkcs8), false);
  assert.equal((await runTool('run-pack-evals.mjs', root)).code, 1);
  assert.equal((await runTool('sign-packs.mjs', root, {}, ['other'])).code, 1);
});

test('the committed private key is the development one, says so, and the loader knows both its halves', () => {
  const file = JSON.parse(readFileSync(join(repoRoot, 'tools/pack-development-key.json'), 'utf8')) as { warning: string; keys: PrivateKeyRecord<SignatureAlgorithm>[] };
  assert.match(file.warning, /DEVELOPMENT ONLY/);
  assert.deepEqual(file.keys.map(({ kid }) => kid), DEVELOPMENT_KEYS.map(({ kid }) => kid));
  for (const key of file.keys.filter(({ alg }) => cryptoRegistry.isAvailable(alg))) {
    const { spki } = cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(cryptoRegistry.importPrivateKey(key)));
    assert.ok(DEVELOPMENT_KEYS.some((known) => known.spki === spki), key.kid);
  }
});
