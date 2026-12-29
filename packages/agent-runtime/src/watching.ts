/** What the runtime tells telemetry: that a turn ran, how it ended, and what its checks said. Never what was said in it. */
import { ErrorCodes, PlatformError, safeTelemetry, type TelemetryPort, type TurnRequest, type TurnResponse, type TurnTrace } from '@ameen/kernel';

/** Filled in while a turn runs, for its span and for the count of turns. */
export interface TurnWatch {
  trace?: TurnTrace;
  /** The answer is that of a turn which is counted where it ran: no second turn, and no second time or failure of one. */
  repeated?: boolean;
}

/** The turn is one that another node took and ends its own way. */
const LOST = new PlatformError(ErrorCodes.CONFLICT, 'runtime: the turn was taken by another node', { details: { reason: 'turn_lost' } });

/** Runs a turn as one span, with everything it does below it. `lost` says which rejection means that another node has the turn. */
export function watchTurn(port: TelemetryPort | undefined, request: TurnRequest, lost: (error: unknown) => boolean, fn: (watch: TurnWatch) => Promise<TurnResponse>): Promise<TurnResponse> {
  const telemetry = safeTelemetry(port);
  const kind: unknown = request.channel?.kind;
  const channel = typeof kind === 'string' ? { 'ameen.channel': kind } : {};
  return telemetry.span('invoke_workflow', channel, async (span) => {
    const watch: TurnWatch = {};
    let response: TurnResponse;
    try {
      response = await fn(watch);
    } catch (error) {
      if (!lost(error)) {
        // It ended here, without an answer: its time says that it failed, and so does the count.
        telemetry.counter('ameen.turns', 1, { ...channel, 'ameen.turn.status': 'failed', 'ameen.turn.strategy': 'none' });
        throw error;
      }
      // Said first, so that it stays: what is passed on is an error of the runtime's own, which has no reason in it.
      span.recordError(LOST);
      span.setAttributes({ 'ameen.turn.repeated': true });
      throw error;
    }
    const { trace, repeated = false } = watch;
    const { status } = response;
    const strategy = trace?.strategy ?? 'none';
    span.setAttributes({
      'ameen.turn.id': response.turnId, 'ameen.turn.status': status, 'ameen.turn.strategy': strategy, 'ameen.turn.level': response.strategyLevel, 'ameen.turn.repeated': repeated,
      ...(status === 'failed' ? { 'error.type': response.error?.code ?? ErrorCodes.INTERNAL } : {}),
      ...(trace ? { 'ameen.turn.grounding': trace.grounding, 'ameen.turn.guard': trace.guard, 'ameen.turn.model_calls': trace.modelCalls, 'ameen.turn.resumed': trace.resumed } : {}),
    });
    if (!repeated) telemetry.counter('ameen.turns', 1, { ...channel, 'ameen.turn.status': status, 'ameen.turn.strategy': strategy });
    return response;
  });
}

/** Runs a check as a span and counts it. `reasonOf` gives what speaks against it: one word, or nothing when it passed. */
export function watchCheck<T>(port: TelemetryPort | undefined, name: 'input' | 'answer', check: () => T, reasonOf: (result: T) => string | undefined): T {
  const telemetry = safeTelemetry(port);
  const span = telemetry.start('ameen.check', { 'ameen.check.name': name });
  try {
    const result = check();
    const reason = reasonOf(result);
    const about = { 'ameen.check.name': name, 'ameen.check.result': reason === undefined ? 'passed' : 'rejected', 'ameen.check.reason': reason };
    span.setAttributes(about);
    telemetry.counter('ameen.checks', 1, about);
    return result;
  } catch (error) {
    span.recordError(error);
    throw error;
  } finally {
    span.end();
  }
}
