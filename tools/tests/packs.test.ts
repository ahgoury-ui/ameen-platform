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
  'packs/mini/evals/routing.jsonl': '{"id":"r-1","query":"help, when do you open","expect":{"agent":"help","action":"help.hours"}}\n',
};
/** The same with a set that only a model settles, as the gate asks for in every language of a pack. */
function examined(locales: readonly string[] = ['en'], cases = 8): Record<string, string> {
  const manifest = JSON.parse(MINI['packs/mini/pack.json']) as { evals: object[]; disclosures: object[] };
  const disclosures = locales.map((locale) => ({ version: '1', locale, text: 'x', show: 'conversation_start' }));
  return {
    ...MINI,
    'packs/mini/pack.json': JSON.stringify({ ...manifest, locales, disclosures, evals: [...manifest.evals, { id: 'open', kind: 'routing', needsModel: true, threshold: 0.5, description: 'x' }] }),
    'packs/mini/agents/help.json': MINI['packs/mini/agents/help.json'].replace('"description":"x"', '"description":"Parcels and letters."'),
    'packs/mini/evals/open.jsonl': Array.from({ length: cases }, (_, index) => `${JSON.stringify({ id: `o-${index}`, query: `parcels ${index}`, expect: { agent: 'help' }, locale: 'en' })}\n`).join(''),
  };
}

test('packs are signed, load, are left alone when signed again, and fail when a file is changed', async (t) => {
  const root = makeTree(t, examined());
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
  // The set is run against the turn engine, and the output says what stands in for a model.
  assert.match(checked.output, /1 packs load; 2 evaluation sets with 9 cases\. Offline model; where rules leave a request open: keyword-overlap stub \(not a model\)/);
  assert.match(checked.output, /mini routing: 1 of 1, no baseline; 1 by rules, 0 by the stub/);
  assert.match(checked.output, /mini open: 8 of 8, no baseline; 0 by rules, 8 by the stub/);
  assert.match(checked.output, /2 sets ran and none is below its threshold or its baseline/);

  writeFileSync(join(root, 'packs/mini/fixtures/help.json'), JSON.stringify({ fixtures: { 'help.hours': { default: { open: '10:00' } } } }));
  const changed = await runTool('run-pack-evals.mjs', root);
  assert.equal(changed.code, 1, changed.output);
  assert.match(changed.output, /fixtures\/help\.json was changed/);
});

test('a set whose cases the engine does not pass fails the stage: below its threshold, or below the baseline its pack records', async (t) => {
  const elsewhere = '{"id":"r-1","query":"help, when do you open","expect":{"agent":"help","action":"help.hours"}}\n{"id":"r-2","query":"something else entirely","expect":{"agent":"help"}}\n';
  const root = makeTree(t, { ...MINI, 'packs/mini/evals/routing.jsonl': elsewhere });
  await runTool('sign-packs.mjs', root);
  const below = await runTool('run-pack-evals.mjs', root);
  assert.equal(below.code, 1, below.output);
  assert.match(below.output, /mini routing: 1 of 2, no baseline; .* -- FAILED: 1 of 2 is below the threshold of 1/);
  assert.match(below.output, /FAIL r-2 \(\w+\): went to/);
  assert.match(below.output, /1 of 1 sets are below their threshold or their baseline/);
  // With a threshold it meets, the baseline still holds it.
  const manifest = JSON.parse(MINI['packs/mini/pack.json']) as { evals: { threshold: number; baseline?: unknown }[] };
  manifest.evals[0] = { ...manifest.evals[0], threshold: 0.5, baseline: { passed: 2, total: 2 } } as (typeof manifest.evals)[number];
  const held = makeTree(t, { ...MINI, 'packs/mini/evals/routing.jsonl': elsewhere, 'packs/mini/pack.json': JSON.stringify(manifest) });
  await runTool('sign-packs.mjs', held);
  const baseline = await runTool('run-pack-evals.mjs', held);
  assert.equal(baseline.code, 1, baseline.output);
  assert.match(baseline.output, /FAILED: 1 of 2 is below the baseline of 2 of 2/);
});

test('a pack whose sets would let any model pass fails the stage, though each of its sets is reached', async (t) => {
  for (const [files, why] of [
    [MINI, /the model took part in no case; no set shows whether the model reads the language en/],
    [examined(['en'], 7), /no set shows whether the model reads the language en/],
    [examined(['en', 'ar']), /no set shows whether the model reads the language ar/],
  ] as const) {
    const root = makeTree(t, files);
    await runTool('sign-packs.mjs', root);
    const { code, output } = await runTool('run-pack-evals.mjs', root);
    assert.equal(code, 1, output);
    assert.match(output, why);
    assert.match(output, /1 of 1 packs would tell nothing of a model/);
  }
});

test('a case for the model that is not written in the language it is said to be in does not load', async (t) => {
  const files = examined(['en', 'ar']);
  const root = makeTree(t, { ...files, 'packs/mini/evals/open.jsonl': (files['packs/mini/evals/open.jsonl'] ?? '').replace('"locale":"en"', '"locale":"ar"') });
  const { code, output } = await runTool('run-pack-evals.mjs', root);
  assert.equal(code, 1, output);
  assert.match(output, /open\.jsonl: o-0: is said to be in Arabic and is not written in it/);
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
