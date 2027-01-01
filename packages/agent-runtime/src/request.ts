/** A request as it comes in: whether it is one at all, and what of it is kept in the record of the turn. */
import type { JsonObject, TurnRequest } from '@ameen/kernel';

/** The request as it is kept in the record: without the caller's token, which lives for the turn only. */
export function storedRequest(request: TurnRequest): JsonObject {
  const { principal, ...rest } = request;
  const { subjectToken: _never, ...who } = principal ?? ({} as NonNullable<TurnRequest['principal']>);
  return JSON.parse(JSON.stringify({ ...rest, ...(principal ? { principal: who } : {}) })) as JsonObject;
}

export function soundRequest(request: TurnRequest): boolean {
  const { input } = request;
  const text = (value: unknown, most: number): boolean => typeof value === 'string' && value.length > 0 && value.length <= most;
  if (!text(request.sessionId, 256) || !text(request.locale, 35) || typeof request.customer !== 'object' || request.customer === null || typeof input !== 'object' || input === null) return false;
  if (input.kind === 'text') return typeof input.text === 'string';
  if (input.kind === 'confirmation') return text(input.token, 1024) && typeof input.accepted === 'boolean';
  return input.kind === 'ui_action' && text(input.actionId, 256);
}
