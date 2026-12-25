/**
 * The hooks this build contains, by pack. A deployment imports this file and gives it to the pack
 * loader. It is the only way from a pack to code: a name in a pack's JSON is looked up here and
 * never imported, so data cannot bring in code that is not listed. Decision 0036.
 */
import type { HookModules } from '@ameen/packs';
import { HOOKS as bank } from './bank/hooks/index.js';

export const PACK_HOOKS: HookModules = Object.freeze({ bank });
