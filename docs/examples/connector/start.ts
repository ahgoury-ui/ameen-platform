/** The platform with a connector of one's own. Build first (`npm run typecheck`), then: node docs/examples/connector/start.ts */
import { configFromEnv } from '@ameen/kernel';
import { runServer } from '@ameen/server';
import { PACK_HOOKS } from '../../../dist/packs/hooks.js';
import { createStockroomConnector } from './stockroom.ts';

await runServer({
  config: configFromEnv(process.env),
  environment: process.env,
  hooks: PACK_HOOKS,
  connectors: ({ outbound, secrets, clock }) => [createStockroomConnector({ outbound, secrets, now: () => clock.now() })],
});
