/**
 * Starts the server with the configuration of the environment (docs/guides/server.md).
 * Usage: node tools/serve.mjs [--demo [--site-port <port>] [--pictures <directory>] [--whatsapp] [--call [--telnyx]] [--sign-up]]
 * --demo makes the demo tenants of the packs in PACKS_DIR at <tenant>.localhost and serves a small site that embeds the widget
 * and signs made-up staff in to the consoles. It has operator's settings of its own, so SETTINGS_PATH is not taken with it.
 * --pictures has the demo read pictures too, with the files `npm run models:fetch` put into that directory.
 * --whatsapp adds a telephone to each tenant of the demo, which writes to it as WhatsApp would, without an account (docs/guides/whatsapp.md).
 * --call adds a telephone call to each tenant of the demo, without an account, and the voice to the chat of one (docs/guides/telephone.md).
 * --telnyx gives that call the form of the other provider of lines.
 * --sign-up opens the page on which anybody makes a trial for themselves. Its letters are not sent: the demo's site shows them (docs/guides/trials.md).
 * It is refused in production.
 */
import { parseArgs } from 'node:util';

// Loading the platform is the first thing that can stall. It is announced before it begins, and has the time a start may take.
const loadWithinMs = Number(process.env['START_TIMEOUT_MS']) || 120_000;
/** @param {string} level @param {string} event */
const say = (level, event) => console.error(JSON.stringify({ at: new Date().toISOString(), level, service: process.env['TELEMETRY_SERVICE_NAME'] ?? 'ameen', event, pid: process.pid }));
if ((process.env['LOG_LEVEL'] ?? 'info') === 'info' || process.env['LOG_LEVEL'] === 'debug') say('info', 'process.loading');
const loading = setTimeout(() => {
  say('error', 'process.load.timeout');
  process.exit(1);
}, loadWithinMs);
const { configFromEnv } = await import('@ameen/kernel');
const { runServer } = await import('@ameen/server');

const { values } = parseArgs({ options: { demo: { type: 'boolean', default: false }, 'site-port': { type: 'string', default: '8090' }, pictures: { type: 'string' }, whatsapp: { type: 'boolean', default: false }, call: { type: 'boolean', default: false }, telnyx: { type: 'boolean', default: false }, 'sign-up': { type: 'boolean', default: false } } });
const config = configFromEnv(process.env);
if (values.demo && process.env['APP_ENV'] === 'production') {
  console.error('serve: --demo is refused in production');
  process.exit(1);
}
// The hooks of the packs: built, or as source where the whole process runs from source.
const hooks = process.execArgv.includes('--conditions=ameen-source') ? '../packs/hooks.js' : '../dist/packs/hooks.js';
const { PACK_HOOKS } = await import(hooks);
clearTimeout(loading);

// The site is there first: the operator's settings name it as the sign-in of the demo's staff.
const packsOf = values.demo ? (await import('./lib/demo.mjs')).demoTenantsIn(process.env['PACKS_DIR'] || './packs') : undefined;
const demo = packsOf ? await (await import('./lib/demo-site.mjs')).openDemoSite(Number(values['site-port']), undefined, { whatsapp: values.whatsapp, calls: values.telnyx ? 'telnyx' : values.call, signUp: values['sign-up'], packsOf }) : undefined;

await runServer({
  config,
  environment: { ...process.env, ...demo?.environment },
  hooks: PACK_HOOKS,
  ...(demo ? { settings: values.pictures === undefined ? demo.settings : { ...demo.settings, knowledge: { pictures: { languages: ['en', 'ar'], models: values.pictures } } } } : {}),
  onStarted: async (server) => {
    if (!demo) return;
    await demo.seed(server);
    console.error(`demo: open ${demo.url}`);
    process.send?.({ api: server.address, site: demo.port });
  },
});
