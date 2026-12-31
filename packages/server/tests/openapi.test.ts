/** The description of the public API names every state a client can be told, and none that does not exist. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { HandoffView, TurnStatus } from '@ameen/kernel';

/** The compiler holds these to the types: a state that is added there is missing here until it is named. */
const STATES: Readonly<Record<HandoffView['state'], true>> = { waiting: true, taken: true, none: true, unknown: true };
const STATUSES: Readonly<Record<TurnStatus, true>> = { answered: true, needs_input: true, needs_confirmation: true, needs_step_up: true, handed_off: true, with_person: true, refused: true, failed: true };

test('the description of the API has every state of a request for a person and every status of an answer', async () => {
  const { components: { schemas } } = JSON.parse(await readFile(new URL('../openapi.json', import.meta.url), 'utf8'));
  assert.deepEqual([...schemas.Handoff.properties.state.enum].sort(), Object.keys(STATES).sort());
  assert.deepEqual([...schemas.Reply.properties.status.enum].sort(), Object.keys(STATUSES).sort());
});
