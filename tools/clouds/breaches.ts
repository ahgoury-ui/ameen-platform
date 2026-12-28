/** Breaches of the modules, each with the words of the test that must notice it. */
import type { Change } from '../lib/tofu.mjs';
import { AWS } from './breaches-aws.js';
import { AZURE } from './breaches-azure.js';
import { GCP } from './breaches-gcp.js';

export type Breach = readonly [noticed: string, change: Change];
/** By the file of the tests that must notice them, in its first run. */
export interface Breaches {
  readonly serverless: readonly Breach[];
  readonly cluster: readonly Breach[];
}
export const BREACHES: Readonly<Record<string, Breaches>> = { gcp: GCP, aws: AWS, azure: AZURE };
