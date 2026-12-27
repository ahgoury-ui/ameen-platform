/** What the command that examines a real model is told: the route, the name of the key, the limits, and where results go. The value of a key is never an argument. */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { SecretValue } from '@ameen/kernel';
import { ROUTED_TASKS, loadGatewayConfig, onlyRoute } from '@ameen/model-gateway';
import { repoRoot } from './files.mjs';
import { amountOf } from './real-money.mjs';

const VALUES = ['route', 'routes', 'model', 'endpoint', 'price-in', 'price-out', 'key', 'key-file', 'limit', 'calls', 'minutes', 'at-once', 'sample', 'out', 'spent'];
const FLAGS = ['yes', 'over-five', 'l3', 'compare', 'help'];
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MOST_WITHOUT_ASKING = amountOf('5');

export const USAGE = `npm run evals:real -- --route <id> [--key <VARIABLE>] [--key-file <path>] [--yes]
  --route <id>        a route of the routes file
  --routes <file>     another routes file than tools/real-models.json
  --model, --endpoint, --price-in, --price-out   in place of what the route says; prices in USD per million tokens
  --key <VARIABLE>    the NAME of the variable that holds the key; never the key itself
  --key-file <path>   a file outside the repository with VARIABLE=value lines, in place of the environment
  --limit <usd>       the most all runs in the book may cost together (1); more than 5 needs --over-five
  --calls <n>         (1000)    --minutes <n>  (30)    --at-once <n>  1 to 4 (3)
  --l3                the model may propose changes with their values, as one that was promoted for it; otherwise it only names them
  --sample <n>        only n cases, spread evenly
  --out <dir>         where reports go      --spent <file>  the book of what was spent
  --yes               without it the estimate is printed and nothing else happens
npm run evals:real -- --compare <a.json> <b.json>`;

/** @param {string} path the nearest part of it that exists, as it really is @returns {string} */
function real(path) {
  const full = resolve(path);
  if (existsSync(full)) return realpathSync.native(full);
  const above = dirname(full);
  return above === full ? full : join(real(above), basename(full));
}

/** @param {string} path */
function isInside(path) {
  const way = relative(realpathSync.native(repoRoot), real(path));
  return way === '' || (!isAbsolute(way) && way.split(/[\\/]/, 1)[0] !== '..');
}

/** @param {string} name @param {string | undefined} text @param {number} usual @param {number} least @param {number} most */
function numberOf(name, text, usual, least, most) {
  if (text === undefined) return usual;
  const value = /^\d{1,7}$/.test(text) ? Number(text) : NaN;
  if (!(value >= least && value <= most)) throw new Error(`--${name} is a whole number from ${least} to ${most}`);
  return value;
}

/** The arguments. What is wrong in them is not repeated: it can be a key. @param {readonly string[]} args */
function parse(args) {
  try {
    const { values, positionals } = parseArgs({ args: [...args], allowPositionals: true, options: { ...Object.fromEntries(VALUES.map((name) => [name, { type: /** @type {const} */ ('string') }])), ...Object.fromEntries(FLAGS.map((name) => [name, { type: /** @type {const} */ ('boolean') }])) } });
    if (positionals.length !== (values['compare'] ? 2 : 0)) throw new Error('positionals');
    return { flag: (/** @type {string} */ name) => values[name] === true, text: (/** @type {string} */ name) => /** @type {string | undefined} */ (values[name]), positionals };
  } catch {
    throw new Error(`an argument is not understood; it is not repeated here.\n${USAGE}`);
  }
}

/** @param {(name: string) => string | undefined} text */
function configOf(text) {
  const path = text('routes') ?? join(repoRoot, 'tools/real-models.json');
  /** @type {{ providers: Record<string, Record<string, unknown>>, routes: Record<string, unknown>[] }} */
  const file = JSON.parse(readFileSync(path, 'utf8'));
  const known = `the routes are ${file.routes.map(({ id }) => id).join(', ')}`;
  const route = file.routes.find(({ id }) => id === text('route'));
  if (!route) throw new Error(`--route names no route of the file; ${known}`);
  const [input, output] = [text('price-in'), text('price-out')];
  // The price in the file is that of the model in the file.
  if (text('model') && (input === undefined || output === undefined)) throw new Error('--model needs --price-in and --price-out: what the route says is the price of another model');
  if (text('model')) route['model'] = text('model');
  if (input !== undefined || output !== undefined) route['price'] = { .../** @type {object} */ (route['price'] ?? {}), ...(input === undefined ? {} : { input }), ...(output === undefined ? {} : { output }) };
  if (!route['price']) throw new Error('the route has no price: give --price-in and --price-out, in USD per million tokens');
  // With nothing to pay the limit of cost would hold nothing.
  for (const one of Object.values(/** @type {Record<string, unknown>} */ (route['price']))) if (/^0+(\.0+)?$/.test(String(one))) throw new Error('a price of 0 is not taken: the limit of cost would never be reached');
  const provider = /** @type {Record<string, unknown>} */ (file.providers[String(route['provider'])]);
  if (text('endpoint')) provider['endpoint'] = text('endpoint');
  const config = loadGatewayConfig({
    currency: { code: 'USD', minorDigits: 6 },
    // The search in documents stays with the offline model: it is not what is examined.
    providers: { [String(route['provider'])]: provider, offline: { kind: 'mock' } },
    routes: [route, { id: 'offline-embedding', provider: 'offline', use: 'embedding', model: 'mock-embedding', tier: 'offline', price: { input: '0', output: '0' } }],
    tasks: Object.fromEntries(ROUTED_TASKS.map((task) => [task, [task === 'embed' ? 'offline' : route['tier']]])),
    // One attempt: what the way to the model did wrong is repeated by the run, with the whole case.
    limits: { attempts: 1 },
    defaults: { allowedRoutes: '*', budgets: 'unlimited' },
  });
  const chosen = /** @type {import('@ameen/model-gateway').RouteConfig} */ (config.routes[0]);
  const where = /** @type {import('@ameen/model-gateway').ProviderConfig} */ (config.providers[chosen.provider]);
  if (where.kind === 'mock' || chosen.use !== 'chat') throw new Error('the route is not one to a real chat model');
  return { config: /** @type {import('@ameen/model-gateway').GatewayConfig} */ (onlyRoute(config, chosen.id)), route: chosen, provider: where, price: /** @type {import('@ameen/model-gateway').Price} */ (chosen.price) };
}

/** @param {readonly string[]} args */
export function readOptions(args) {
  const { flag, text, positionals } = parse(args);
  if (flag('help') || args.length === 0) return /** @type {const} */ ({ does: 'help' });
  if (flag('compare')) return /** @type {const} */ ({ does: 'compare', files: positionals });
  const way = configOf(text);
  const limit = amountOf(text('limit') ?? '1');
  if (limit > MOST_WITHOUT_ASKING && !flag('over-five')) throw new Error('a limit of more than 5 USD needs --over-five as well');
  const ref = way.provider.credentialRef;
  const name = text('key') ?? (typeof ref === 'string' && ref.startsWith('env:') ? ref.slice(4) : undefined);
  if (name !== undefined && !NAME.test(name)) throw new Error('--key is the name of a variable and never the key itself. If this was a key, it now is in the history of this terminal: take it back at the provider');
  const home = join(homedir(), '.ameen', 'real-models');
  const spent = resolve(text('spent') ?? join(home, 'spent.jsonl'));
  if (isInside(spent)) throw new Error('the book of what was spent has to lie outside the repository');
  const sample = text('sample');
  return /** @type {const} */ ({
    does: 'run', ...way, yes: flag('yes'), proposes: flag('l3'), key: { name: ref === 'none' ? undefined : name, file: text('key-file') }, spent, out: resolve(text('out') ?? home),
    limits: { cost: limit, calls: numberOf('calls', text('calls'), 1000, 1, 100_000), ms: numberOf('minutes', text('minutes'), 30, 1, 600) * 60_000 },
    atOnce: numberOf('at-once', text('at-once'), 3, 1, 4), sample: sample === undefined ? undefined : numberOf('sample', sample, 0, 1, 10_000),
  });
}

/**
 * The key, for this process and nothing else. No message says what was found.
 * @param {{ readonly name: string | undefined, readonly file: string | undefined }} key
 * @param {Readonly<Record<string, string | undefined>>} environment
 */
export function readKey({ name, file }, environment) {
  if (name === undefined) return undefined;
  let value = environment[name];
  if (file !== undefined) {
    if (isInside(file)) throw new Error('the file with the key lies inside the repository: move it out');
    /** @type {string} */
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      throw new Error('the file with the key cannot be read');
    }
    const line = text.split(/\r?\n/).findLast((one) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(one));
    value = line?.slice(line.indexOf('=') + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  if (value === undefined || value.trim() === '') throw new Error(`there is no value for the variable that names the key, in ${file === undefined ? 'the environment' : 'the file'}`);
  if (!/^[\x21-\x7e]{8,4096}$/.test(value.trim())) throw new Error('what the variable holds does not look like a key');
  return new SecretValue(value.trim());
}

/** Takes the key out of a text, however it came there. @param {SecretValue | undefined} key @returns {(text: string) => string} */
export function cleaner(key) {
  if (!key) return (text) => text;
  const value = key.reveal();
  const forms = [...new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value), Buffer.from(value).toString('base64').replace(/=+$/, '')])];
  return (text) => forms.reduce((left, form) => left.replaceAll(form, '[key removed]'), text);
}
