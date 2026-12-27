/** What a model may say of a request that rules leave open: which read answers it, or which change is asked for. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonValue, ModelRequest } from '@ameen/kernel';
import { SECTIONS, harness } from './harness.js';

type Agents = readonly { readonly id: string; readonly subAgents: readonly { readonly id: string; readonly actions: readonly string[] }[] }[];
/** The stand-in pack with one more action in a sub-agent. */
const withAction = (agent: string, subAgent: string, action: string): Readonly<Record<string, JsonValue>> => ({
  agents: (SECTIONS['agents'] as unknown as Agents).map((one) => (one.id !== agent ? one : { ...one, subAgents: one.subAgents.map((sub) => (sub.id === subAgent ? { ...sub, actions: [...sub.actions, action] } : sub)) })) as unknown as JsonValue,
});
const choices = (request: ModelRequest | undefined): readonly string[] => ((request?.output?.schema as { properties?: { choice?: { enum?: readonly string[] } } } | undefined)?.properties?.choice?.enum ?? []);
const each = (names: readonly string[]): readonly string[] => [...new Set(names)];

test('an action that two sub-agents share is given to a model once, as a tool and as a name, and is one of the choices once', async () => {
  const sections = withAction('orders', 'changes', 'orders.list');
  const planned = harness({ sections, model: () => ({}) });
  await planned.tell('something about my parcel ab-1001');
  const tools = planned.modelCalls[0]?.tools?.map(({ name }) => name) ?? [];
  assert.ok(tools.includes('orders.list'));
  assert.deepEqual(tools, each(tools));
  const named = harness({ sections, model: (request) => ({ structured: { choice: choices(request).includes('orders') ? 'orders' : 'none' } }) });
  const { response } = await named.tell('that thing I bought');
  const offered = choices(named.modelCalls.at(-1));
  assert.ok(offered.includes('orders.list'));
  assert.deepEqual(offered, each(offered));
  const shown = response.ui.flatMap(({ actions = [] }) => actions.map(({ id, label }) => `${id} ${label}`));
  assert.deepEqual(shown, each(shown));
});
