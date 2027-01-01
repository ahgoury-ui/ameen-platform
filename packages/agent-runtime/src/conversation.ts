/** A conversation, as it is counted: a turn that did something for the customer begins one, and it covers what follows in the same session for a day. */
import type { TurnStatus } from '@ameen/kernel';
import type { SessionRecord } from './session.js';

export const CONVERSATION_MS = 86_400_000;

export const inConversation = ({ conversation }: Pick<SessionRecord, 'conversation'>, at: number): boolean => conversation !== undefined && at < conversation + CONVERSATION_MS;

/** Whether a turn that ends like this begins a conversation. One that was refused, or failed, does not. */
export const opensConversation = (record: Pick<SessionRecord, 'conversation'>, startedAt: number, status: TurnStatus): boolean => status !== 'refused' && status !== 'failed' && !inConversation(record, startedAt);
