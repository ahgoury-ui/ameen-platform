/** The configuration printed in docs/guides/model-gateway.md is one the gateway takes. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadGatewayConfig } from '../src/index.js';

test('the example in the guide loads', () => {
  const guide = readFileSync(new URL('../../../docs/guides/model-gateway.md', import.meta.url), 'utf8');
  const example = /```json\r?\n([\s\S]*?)```/.exec(guide)?.[1] ?? '';
  const config = loadGatewayConfig(JSON.parse(example));
  assert.deepEqual(config.routes.map((route) => route.id), ['large', 'small', 'vectors']);
});
