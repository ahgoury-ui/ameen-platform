/** What a search tells telemetry: that there was one, how long it took and how much it found. Never the question or a passage. */
import { safeTelemetry, type TelemetryAttributes, type TelemetryPort } from '@ameen/kernel';

export function watchSearch<T>(port: TelemetryPort | undefined, kind: 'passages' | 'approved_answer', about: TelemetryAttributes, search: () => Promise<T>, foundIn: (result: T) => number): Promise<T> {
  return safeTelemetry(port).span('retrieval', { 'gen_ai.operation.name': 'retrieval', 'ameen.knowledge.kind': kind, ...about }, async (span) => {
    const result = await search();
    span.setAttributes({ 'ameen.knowledge.found': foundIn(result) });
    return result;
  });
}
