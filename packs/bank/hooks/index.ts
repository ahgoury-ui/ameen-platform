/** The hooks of the bank pack. They read their tables and their arguments, and reach nothing else. */
import type { HookModule } from '@ameen/packs';
import { financeHooks } from './finance.js';
import { guidanceHooks } from './guidance.js';
import { suggestionHooks } from './next-best-action.js';
import { zakatHooks } from './zakat.js';

export const HOOKS: HookModule = {
  pack: 'bank',
  version: '1.0.0',
  create: (tables) => ({ ...financeHooks(tables), ...guidanceHooks(tables), ...suggestionHooks(tables), ...zakatHooks(tables) }),
};
