/**
 * One circuit per tenant and connector, kept in this process. After a number of failures in a row
 * the connector is left alone for a while; then one call may try it, and its result decides.
 * Time comes from the injected clock.
 */
import type { Clock } from '@ameen/kernel';

interface Circuit {
  failures: number;
  /** While set and in the future, calls are refused. */
  openUntil?: number;
  /** When the one trial call after an open period was handed out. A trial nobody reports on is given up after another period. */
  trying?: number;
}

export interface Breaker {
  /** Whether a call may go out now. A `true` after an open period hands out the one trial. */
  allow(key: string): boolean;
  success(key: string): void;
  failure(key: string): void;
}

const MAX_CIRCUITS = 10_000;

export function createBreaker(clock: Clock, threshold: number, openMs: number): Breaker {
  const circuits = new Map<string, Circuit>();
  const circuitOf = (key: string): Circuit => {
    let circuit = circuits.get(key);
    if (!circuit) {
      // Bounded: the oldest circuit goes. Forgetting one closes it, which is the state of a connector nobody has called.
      if (circuits.size >= MAX_CIRCUITS) circuits.delete(circuits.keys().next().value as string);
      circuit = { failures: 0 };
      circuits.set(key, circuit);
    }
    return circuit;
  };
  return {
    allow(key) {
      const circuit = circuits.get(key);
      if (!circuit || circuit.openUntil === undefined) return true;
      const now = clock.now();
      if (now < circuit.openUntil || (circuit.trying !== undefined && now - circuit.trying < openMs)) return false;
      circuit.trying = now;
      return true;
    },
    success(key) {
      circuits.delete(key);
    },
    failure(key) {
      const circuit = circuitOf(key);
      circuit.failures += 1;
      if (circuit.trying !== undefined || circuit.failures >= threshold) {
        circuit.openUntil = clock.now() + openMs;
        delete circuit.trying;
      }
    },
  };
}
