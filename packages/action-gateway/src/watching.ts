/** What the action gateway tells telemetry: that an action was asked for, what policy said, how long the system took and what became of it. Never an argument or a result. */
import { errorTypeOf, safeTelemetry, type ActionDef, type ActionOutcome, type PolicyDecision, type TelemetryPort } from '@ameen/kernel';

/** Told which action it is once that is known: what a caller only named is not repeated. */
export type Known = (action: Pick<ActionDef, 'id' | 'access' | 'riskTier'>) => void;

const failureOf = (outcome: ActionOutcome): { readonly 'error.type'?: string } => (outcome.status === 'failed' ? { 'error.type': outcome.error.code } : {});

/** One request, or one answer to a confirmation, from its arrival to its receipt. */
export function watchRequest(port: TelemetryPort | undefined, run: (known: Known) => Promise<ActionOutcome>): Promise<ActionOutcome> {
  const telemetry = safeTelemetry(port);
  return telemetry.span('ameen.action', {}, async (span) => {
    let about = {};
    const count = (more: object): void => telemetry.counter('ameen.action.requests', 1, { ...about, ...more });
    try {
      const outcome = await run(({ id, access, riskTier }) => {
        about = { 'gen_ai.tool.name': id, 'ameen.action.access': access };
        span.setAttributes({ ...about, 'ameen.action.risk': riskTier });
      });
      const ended = { 'ameen.action.outcome': outcome.status, ...failureOf(outcome) };
      span.setAttributes(ended);
      count(ended);
      return outcome;
    } catch (error) {
      count({ 'ameen.action.outcome': 'failed', 'error.type': errorTypeOf(error) });
      throw error;
    }
  });
}

export function watchPolicy(port: TelemetryPort | undefined, decide: () => Promise<PolicyDecision>): Promise<PolicyDecision> {
  return safeTelemetry(port).span('ameen.policy', {}, async (span) => {
    const decision = await decide();
    span.setAttributes({ 'ameen.policy.effect': decision.effect });
    return decision;
  });
}

/** The call to the system itself, repeated attempts of a read included. */
export function watchExecution<T>(port: TelemetryPort | undefined, action: Pick<ActionDef, 'id' | 'access'>, executor: string, run: () => Promise<T>): Promise<T> {
  return safeTelemetry(port).span('execute_tool', { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': action.id, 'ameen.action.access': action.access, 'ameen.action.executor': executor }, run);
}
