/** What a stopped server leaves behind: nothing that keeps its process, or that of a test, there. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { startServer } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { ROOT } from './server-helpers.js';

test('no clock runs on when a server has stopped, so the process ends then and not when the longest of them is over', async () => {
  const clocks = (): number => process.getActiveResourcesInfo().filter((one) => one === 'Timeout').length;
  const before = clocks();
  const server = await startServer({ config: { environment: 'test', packs: { directory: join(ROOT, 'packs') }, server: { port: 0, shutdownGraceMs: 5000 } }, hooks: PACK_HOOKS, log: () => undefined });
  await server.stop();
  assert.equal(clocks(), before);
});
