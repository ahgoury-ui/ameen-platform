import { toCase, type CaseDefinition, type ConformanceCase, type ConformanceGroup, type ConformanceTarget } from './harness.js';
import { crowdingCases } from './crowding.js';
import { holdingCases, holdingIsolationCases } from './holdings.js';
import { isolationCases } from './isolation.js';
import { lifecycleCases } from './lifecycle.js';
import { blobCases, documentCases, kvCases } from './records.js';
import { durabilityCases, platformCases, textCases, vectorCases } from './rest.js';
import { scopeCases } from './scope.js';
import { changeCases, eventCases } from './streams.js';
import { jobCases, platformJobCases } from './work.js';

export type { ConformanceCase, ConformanceGroup, ConformanceTarget } from './harness.js';

const GROUPS: readonly (readonly [ConformanceGroup, readonly CaseDefinition[]])[] = [
  ['scope', scopeCases],
  ['isolation', [...isolationCases, ...holdingIsolationCases, ...crowdingCases]],
  ['holdings', holdingCases],
  ['kv', kvCases],
  ['documents', documentCases],
  ['events', eventCases],
  ['changes', changeCases],
  ['jobs', jobCases],
  ['vectors', vectorCases],
  ['blobs', blobCases],
  ['platform', [...platformCases, ...platformJobCases]],
  ['text', textCases],
  ['durability', durabilityCases],
  ['lifecycle', lifecycleCases],
];

/**
 * The cases every storage adapter must pass. They are independent of the test runner: register
 * each with `test(name, run)`. Cases of one target share its data and must run one at a time.
 */
export function storeConformance(target: ConformanceTarget): readonly ConformanceCase[] {
  return GROUPS.flatMap(([group, definitions]) =>
    definitions.filter((definition) => target.persistent || !definition.persistentOnly).map((definition) => toCase(target, group, definition)));
}
