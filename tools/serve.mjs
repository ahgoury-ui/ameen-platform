/**
 * Starts the server with the configuration of the environment (docs/guides/server.md).
 * Usage: node tools/serve.mjs [--demo [--site-port <port>]]
 * --demo makes the four demo tenants at <tenant>.localhost and serves a small site that embeds the widget.
 * It is refused in production.
 */
import { parseArgs } from 'node:util';
import { configFromEnv } from '@ameen/kernel';
import { runServer } from '@ameen/server';

const { values } = parseArgs({ options: { demo: { type: 'boolean', default: false }, 'site-port': { type: 'string', default: '8090' } } });
const config = configFromEnv(process.env);
if (values.demo && process.env['APP_ENV'] === 'production') {
  console.error('serve: --demo is refused in production');
  process.exit(1);
}
// The hooks of the packs: built, or as source where the whole process runs from source.
const hooks = process.execArgv.includes('--conditions=ameen-source') ? '../packs/hooks.js' : '../dist/packs/hooks.js';
const { PACK_HOOKS } = await import(hooks);

await runServer({
  config,
  environment: process.env,
  hooks: PACK_HOOKS,
  onStarted: async (server) => {
    if (!values.demo) return;
    const { startDemo } = await import('./lib/demo-site.mjs');
    const site = await startDemo(server, Number(values['site-port']));
    console.error(`demo: open ${site.url}`);
    process.send?.({ api: server.address, site: site.port });
  },
});
