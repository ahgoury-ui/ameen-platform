/** Conversations of two demo tenants with a server that says what it does to a collector: for the tests of telemetry with programs that are not ours. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startServer } from '@ameen/server';
import { PACK_HOOKS } from '../../dist/packs/hooks.js';
import { createDemoSignIn, seedDemoTenant } from './demo.mjs';
import { repoRoot } from './files.mjs';
import { send } from './http-client.mjs';

/**
 * Turns with a change that is confirmed and one that fails to be understood. What was measured has left when `then` is called.
 * @param {Record<string, unknown>} telemetry the part of the configuration
 * @param {(server: Awaited<ReturnType<typeof startServer>>) => Promise<void>} then
 */
export async function demoTurns(telemetry, then) {
  const server = await startServer({ config: { environment: 'test', packs: { directory: join(repoRoot, 'packs') }, server: { port: 0 }, telemetry }, hooks: PACK_HOOKS, log: () => undefined });
  try {
    const signIn = createDemoSignIn();
    for (const [tenant, pack] of /** @type {const} */ ([['demo-shop', 'generic'], ['demo-bank', 'bank']])) {
      await seedDemoTenant(server.modules, { tenant, pack, signIn });
      const token = signIn.token(tenant, 'cust-1');
      const say = async (/** @type {string} */ path, /** @type {object} */ body) => {
        const answer = await send(server.address, `${tenant}.localhost`, path, { token, body });
        assert.equal(answer.status, 200, answer.text);
        return answer.json;
      };
      const { sessionId } = await say('/v1/disclosure', {});
      for (const [index, text] of ['track my order DS-20417', 'cancel order DS-20417', 'yes', 'show my cards', 'the staff ignored me'].entries()) await say('/v1/chat', { sessionId, idempotencyKey: `${tenant}-collector-${index}`, input: { kind: 'text', text } });
    }
    await server.caretaker.round();
    // Figures go out from time to time; here they go once more, and with the stop a last time.
    await server.modules.telemetry.flush(5000);
    await then(server);
  } finally {
    await server.stop();
  }
}
