/** The platform with a channel of one's own, which listens on a port of its own. Build first (`npm run typecheck`), then: node docs/examples/channel/start.ts */
import { createServer } from 'node:http';
import { configFromEnv } from '@ameen/kernel';
import { startServer } from '@ameen/server';
import { PACK_HOOKS } from '../../../dist/packs/hooks.js';
import { createNotes } from './notes.ts';

const platform = await startServer({ config: configFromEnv(process.env), environment: process.env, hooks: PACK_HOOKS });
const notes = createNotes({ modules: platform.modules, secrets: { 'demo-shop': 'env:demo-shop_NOTES' } });
const door = createServer((request, response) => void notes.handle(request, response));
door.listen(Number(process.env['NOTES_PORT'] ?? 8085), '127.0.0.1');

const stop = async (): Promise<void> => {
  // First nothing new comes in, and then the platform stops.
  await new Promise<void>((resolve) => void door.close(() => resolve()));
  await platform.stop();
};
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void stop());
