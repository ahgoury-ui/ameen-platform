/** The program that writes the operator's files where a service can mount none. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeTree, repoRoot } from './helpers.js';

function place(env: Record<string, string>): { status: number | null; output: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(repoRoot, 'tools/place-files.mjs')], { env: { ...process.env, ...env }, encoding: 'utf8' });
  return { status, output: (stdout + stderr).trim() };
}

test('each file is written with its text, for reading only, and the reader gets room for its socket', (t) => {
  const base = makeTree(t, {});
  const [into, room] = [join(base, 'config'), join(base, 'reader')];
  mkdirSync(into);
  mkdirSync(room, { mode: 0o755 });
  const { status, output } = place({ PLACE_INTO: into, READER_ROOM: room, PLACE_FILES: JSON.stringify({ 'settings.json': '{"a":"ä\\n"}', 'database-ca.pem': 'x\ny\n' }) });
  assert.equal(status, 0, output);
  assert.equal(output, 'place-files: wrote database-ca.pem, settings.json');
  assert.deepEqual([readFileSync(join(into, 'settings.json'), 'utf8'), readFileSync(join(into, 'database-ca.pem'), 'utf8')], ['{"a":"ä\\n"}', 'x\ny\n']);
  assert.equal(statSync(join(into, 'settings.json')).mode & 0o222, 0, 'nobody may write it');
  if (process.platform !== 'win32') assert.equal(statSync(room).mode & 0o777, 0o777);
});

test('run again in the same place it writes the files anew, although nobody may write the ones that are there', (t) => {
  const into = makeTree(t, {});
  for (const text of ['one', 'two']) {
    const { status, output } = place({ PLACE_INTO: into, PLACE_FILES: JSON.stringify({ 'settings.json': text }) });
    assert.equal(status, 0, output);
    assert.equal(readFileSync(join(into, 'settings.json'), 'utf8'), text);
  }
});

test('a name that leads elsewhere, what is no object, and a missing directory are refused, and no text is repeated', (t) => {
  const into = makeTree(t, {});
  for (const files of ['{"../x":"planted"}', '{"/x":"planted"}', '{".x":"planted"}', '{"a/b":"planted"}', '{"x":7}', '["planted"]', '"planted"', 'planted', '']) {
    const { status, output } = place({ PLACE_INTO: into, PLACE_FILES: files });
    assert.equal(status, 1, files);
    assert.match(output, /^place-files: PLACE_FILES/);
    assert.doesNotMatch(output, /planted/);
  }
  assert.deepEqual(readdirSync(into), []);
  assert.match(place({ PLACE_INTO: '', PLACE_FILES: '{}' }).output, /PLACE_INTO must name/);
});
