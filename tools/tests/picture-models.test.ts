/** The command that fetches the files pictures are read with keeps nothing but the files it should. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cryptoRegistry } from '@ameen/kernel';
import { PICTURE_MODELS, type ModelFile } from '@ameen/knowledge';
import { fetchModels } from '../lib/picture-models.mjs';

const model = (name: string, text: string): ModelFile => ({ name, from: `https://files.example/${name}`, size: text.length, digest: Buffer.from(cryptoRegistry.hash('sha-256', text).value, 'base64url').toString('hex') });

test('a file is kept only where its size and its digest are right, and is fetched once', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'models-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const models = [model('one', 'first'), model('two', 'second')];
  const asked: string[] = [];
  let answers: Record<string, string> = { one: 'first', two: 'secone' };
  const ask = async (address: unknown): Promise<Response> => {
    const name = String(address).split('/').at(-1) as string;
    asked.push(name);
    return new Response(answers[name] ?? '', { status: answers[name] === undefined ? 404 : 200 });
  };
  await assert.rejects(fetchModels(directory, models, { ask }), /two: .*digest/);
  assert.deepEqual(readdirSync(directory), ['one']);
  answers = { two: 'second and more' };
  await assert.rejects(fetchModels(directory, models, { ask }), /two: more came/);
  answers = {};
  await assert.rejects(fetchModels(directory, models, { ask }), /two: the address answered 404/);
  answers = { two: 'second' };
  await fetchModels(directory, models, { ask });
  assert.deepEqual([asked, readFileSync(join(directory, 'two'), 'utf8')], [['one', 'two', 'two', 'two', 'two'], 'second']);
  // One that was changed since is fetched again.
  writeFileSync(join(directory, 'one'), 'fixst');
  answers = { one: 'first' };
  await fetchModels(directory, models, { ask });
  assert.equal(readFileSync(join(directory, 'one'), 'utf8'), 'first');
});

test('every file comes from one state of the publisher that cannot change, and has a size and a digest', () => {
  for (const { from, size, digest } of Object.values(PICTURE_MODELS)) {
    assert.match(from, /^https:\/\/huggingface\.co\/PaddlePaddle\/[\w-]+\/resolve\/[0-9a-f]{40}\/inference\.(?:onnx|yml)$/);
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.ok(size > 0 && size < 30_000_000);
  }
});
