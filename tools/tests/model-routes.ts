/** A deployment with two routes to models outside, which are answered here: `now` is in service, `next` is to be brought in. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { candidatesIn, type ModelLifecycle } from '@ameen/evals';
import { cryptoRegistry } from '@ameen/kernel';
import type { Fetcher } from '@ameen/model-gateway';
import { DEVELOPMENT_KEYS, createPackLoader } from '@ameen/packs';
import { packIdentity } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { chooseOffline } from '../lib/arabic-stub.mjs';
import { ROOT } from './server-helpers.js';

const provider = (host: string) => ({ kind: 'openai-compatible', endpoint: `https://${host}.example`, region: 'local', credentialRef: 'none' });
export const ROUTES = {
  providers: { near: provider('near'), far: provider('far'), offline: { kind: 'mock' } },
  routes: [
    { id: 'now', provider: 'near', model: 'now-model', tier: 'small' }, { id: 'next', provider: 'far', model: 'next-model', tier: 'small' },
    { id: 'vectors', provider: 'offline', use: 'embedding', model: 'mock-embedding', tier: 'vectors', price: { input: '0', output: '0' } },
  ],
  tasks: { classify: ['small'], plan: ['small'], compose: ['small'], judge: ['small'], embed: ['vectors'] },
  defaults: { allowedRoutes: '*', budgets: 'unlimited' },
  // One customer of one tenant is all there is in these tests.
  rollout: { minTenants: 1, shadow: { share: 1, minSamples: 20 }, canary: { share: 0.5, minSamples: 20 } },
};

interface Asked {
  readonly model: string;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
}
/** A text, tools to call by the names they were offered under, or nothing at all. */
export type Upstream = (asked: Asked) => string | { readonly calls: readonly { readonly name: string; readonly arguments: object }[] } | undefined;
const said = ({ messages }: Asked, role: string): string => String(messages.findLast((message) => message.role === role)?.content ?? '');

/** Decides by the words a request shares with each choice, as the stand-in of the evaluations does. */
export const byWords: Upstream = (asked) => JSON.stringify({ choice: chooseOffline(said(asked, 'user'), candidatesIn(said(asked, 'system'))) });
export const undecided: Upstream = () => JSON.stringify({ choice: 'none' });
/** Gives no answer at all. */
export const broken: Upstream = () => undefined;

export interface ModelWorld {
  readonly config: { readonly model: { readonly provider: string; readonly routesPath: string } };
  readonly fetcher: Fetcher;
  /** What each model answers from now on. */
  readonly models: Record<string, Upstream>;
  /** Models that were asked, in order. */
  readonly asked: string[];
}

export function modelWorld(t: TestContext, next: Upstream = byWords, routes: object = ROUTES): ModelWorld {
  const directory = mkdtempSync(join(tmpdir(), 'ameen-routes-'));
  t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
  const routesPath = join(directory, 'routes.json');
  writeFileSync(routesPath, JSON.stringify(routes));
  const models: Record<string, Upstream> = { 'now-model': byWords, 'next-model': next };
  const asked: string[] = [];
  const fetcher: Fetcher = async (_url, init) => {
    const body = JSON.parse(String(init.body)) as Asked;
    asked.push(body.model);
    const content = models[body.model]?.(body);
    if (content === undefined) return new Response('{}', { status: 503 });
    const message = typeof content === 'string' ? { content } : { content: '', tool_calls: content.calls.map(({ name, arguments: given }, index) => ({ id: `c${index}`, type: 'function', function: { name, arguments: JSON.stringify(given) } })) };
    return new Response(JSON.stringify({ choices: [{ message, finish_reason: typeof content === 'string' ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 20, completion_tokens: 5 } }));
  };
  return { config: { model: { provider: 'near', routesPath } }, fetcher, models, asked };
}

/** Gives up the second model, names it as a new one and lets it pass, without the examination itself: for tests about what comes after. */
export async function checkedModel(life: ModelLifecycle): Promise<string> {
  const step = { by: { kind: 'staff', id: 'demo-owner' }, reason: 'for the test' } as const;
  const [adopted] = (await life.list()).filter(({ route }) => route === 'next');
  if (adopted) await life.takeBack(adopted.id, step);
  const { id } = await life.register('next', 'now', step);
  const loader = createPackLoader({ trust: { keys: DEVELOPMENT_KEYS.filter(({ alg }) => cryptoRegistry.isAvailable(alg)), developmentKeys: 'accept' }, hooks: PACK_HOOKS });
  const packs = await loader.loadAll(join(ROOT, 'packs'));
  await life.check(id, async () => packs.map((pack) => ({ pack: packIdentity(pack), passed: true, problems: [], sets: [] })), step);
  return id;
}
