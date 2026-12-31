/** What was said before a case was opened, from the answers a session keeps for a day. With queues they are kept with the customer's message and what the gateway did. */
import { ErrorCodes, createPersonIndex, type AuthLevel, type CryptoRegistry, type KeyValueStore, type TenantScope, type TurnInput, type TurnResponse } from '@ameen/kernel';
import type { Findings } from '../intake.js';
import { RESULTS } from '../session.js';
import { cut, isRecord } from '../text.js';
import type { Dialogue, Part } from '../types.js';
import { CASE_BOUNDS, type Deed, type Line } from './types.js';

const PERSON_SESSIONS = 'runtime.person_sessions';

/** The customer's message as the way in left it. */
export interface Message {
  readonly text: string;
  readonly at: string;
  readonly level: AuthLevel;
  readonly marks?: readonly string[];
}
export interface Exchange {
  readonly message?: Message;
  readonly deeds?: readonly Deed[];
}

/** What a message says, for somebody who reads it later. A press says which button, or the value it was for, and never the id it carried. */
export function messageOf(input: TurnInput, findings: Findings, at: string, level: AuthLevel): Message {
  const marks = [...(input.kind === 'text' ? [] : ['press']), ...(findings.cards > 0 ? ['card_number'] : []), ...(findings.secrets > 0 ? ['secret'] : []), ...(findings.blocked === undefined ? [] : [findings.blocked])];
  const value = input.kind === 'ui_action' && isRecord(input.value) ? input.value['value'] : undefined;
  const text = input.kind === 'text' ? input.text : input.kind === 'confirmation' ? (input.accepted ? 'confirm' : 'cancel') : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : input.actionId;
  return { text: cut(text, CASE_BOUNDS.lineChars), at, level, ...(marks.length > 0 ? { marks } : {}) };
}

const outcomeOf = ({ status, outcome, error, acted, result }: Part): Pick<Deed, 'outcome' | 'reason'> => {
  if (status === 'handed_off') return { outcome: 'passed_on' };
  if (outcome === 'confirmation') return { outcome: 'asked' };
  if (error?.code === ErrorCodes.OUTCOME_UNKNOWN) return { outcome: 'unknown', reason: error.code };
  if (status === 'refused' || status === 'needs_step_up') return { outcome: 'refused', reason: error?.code ?? status };
  if (error) return { outcome: 'failed', reason: error.code };
  return result === undefined && acted !== true ? { outcome: 'refused', reason: 'declined' } : { outcome: 'done' };
};

/** What the gateway did in a turn, from what the turn recorded of its answers, and the question the turn left open. A confirmation of the gateway is among the first already, and what a run asks is with the run. */
export const deedsOf = (told: readonly Part[], { question }: Pick<Dialogue, 'question'>, at: string): Deed[] => [...told.flatMap((part) => (part.route.action ? [{ action: part.route.action.id, ...outcomeOf(part), receipts: part.receiptIds, at }] : [])), ...(question && question.kind !== 'step' && question.kind !== 'confirmation' ? [{ action: question.action, outcome: 'asked' as const, receipts: [], at }] : [])];

export const answerLine = (turnId: string, text: string, at: string, level: AuthLevel, deeds: readonly Deed[] = []): Line => ({ key: `a:${turnId}`, from: 'assistant', text: cut(text, CASE_BOUNDS.lineChars), at, level, ...(deeds.length > 0 ? { deeds } : {}) });
export const customerLine = (turnId: string, message: Message): Line => ({ key: `t:${turnId}`, from: 'customer', ...message });

interface Stored extends Exchange {
  readonly response?: TurnResponse;
}

/** The last exchanges of these sessions, in the order they were had. `missing`: there was more, or some of it was not kept. */
export async function historyOf(kv: Pick<KeyValueStore, 'list'>, scope: TenantScope, sessions: readonly string[], now: string): Promise<{ readonly lines: readonly Line[]; readonly missing: boolean }> {
  const found: (Stored & { readonly response: TurnResponse })[] = [];
  for (const session of sessions) {
    let cursor: string | undefined;
    do {
      const page: Awaited<ReturnType<KeyValueStore['list']>> = await kv.list(scope, RESULTS, { prefix: `${session}.`, limit: 200, ...(cursor === undefined ? {} : { cursor }) });
      for (const { value } of page.items) if ((value as unknown as Stored).response) found.push(value as unknown as Stored & { readonly response: TurnResponse });
      cursor = page.cursor;
    } while (cursor !== undefined);
  }
  found.sort((a, b) => (a.response.timings.finishedAt < b.response.timings.finishedAt ? -1 : 1));
  const last = found.slice(-CASE_BOUNDS.exchanges);
  const lines = last.flatMap(({ message, deeds, response }) => [
    ...(message ? [customerLine(response.turnId, message)] : []),
    ...(response.text === '' ? [] : [answerLine(response.turnId, response.text, response.timings.finishedAt ?? now, message?.level ?? 'anonymous', deeds)]),
  ]);
  return { lines, missing: found.length > last.length || last.some(({ message }) => message === undefined) };
}

/** The sessions of a person, by the keys their records have. */
export const sessionsOf = (kv: KeyValueStore, crypto: CryptoRegistry, scope: TenantScope, customerId: string): Promise<readonly string[]> => createPersonIndex(kv, crypto, PERSON_SESSIONS).names(scope, customerId);
