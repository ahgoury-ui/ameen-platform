/** The rule that no figure is used before a person compared it with the picture, where changes are asked for, approved and made: whatever the library behind it would allow. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type JsonObject } from '@ameen/kernel';
import type { ControlPlaneDeps } from '../src/deps.js';
import { SOURCE_KIND, knowledgeKinds } from '../src/knowledge/kinds.js';

const SHOP = tenantScope('demo-shop');
const PAYLOAD: JsonObject = { source: 'fees', version: 'v1', terms: {}, passages: 1, characters: 10, hiddenParts: 0, unreadStyles: 0, replaces: null };

/** A library that lets everything through. */
function kindOver(scanned: { readonly open: number } | undefined) {
  const used: unknown[] = [];
  const library = { assertUsable: async () => undefined, use: async (_scope: unknown, payload: unknown) => void used.push(payload), parts: { shelf: { need: async () => ({ record: { waiting: { id: 'v1', ...(scanned ? { scanned } : {}) } }, revision: 1 }) } } };
  const kind = knowledgeKinds({ knowledge: { library, answers: {} } } as unknown as ControlPlaneDeps).find((one) => one.kind === SOURCE_KIND);
  assert.ok(kind?.permits);
  return { used, permits: kind.permits, apply: kind.apply };
}
const figuresOpen = (error: unknown): boolean => (error as { details?: { reason?: string } }).details?.reason === 'figures_open';

test('a text with a figure nobody compared is neither asked for, nor approved, nor put to use', async () => {
  const { used, permits, apply } = kindOver({ open: 1 });
  await assert.rejects(async () => permits(SHOP, {} as never, PAYLOAD, 'propose' as never), figuresOpen);
  await assert.rejects(async () => apply(SHOP, { payload: PAYLOAD, appliedBy: { kind: 'staff', id: 'x' } } as never), figuresOpen);
  assert.deepEqual(used, []);
});

test('a text without pictures goes as before, and so does one whose figures were all compared', async () => {
  for (const scanned of [undefined, { open: 0 }]) {
    const { used, permits, apply } = kindOver(scanned);
    await permits(SHOP, {} as never, PAYLOAD, 'propose' as never);
    await apply(SHOP, { payload: PAYLOAD, appliedBy: { kind: 'staff', id: 'x' } } as never);
    assert.equal(used.length, 1);
  }
});
