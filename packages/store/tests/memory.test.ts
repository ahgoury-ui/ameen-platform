import { MemoryStore } from '../src/index.js';
import { registerConformance } from './helpers.js';

registerConformance('memory', { persistent: false, reset: async () => {}, open: async (options) => new MemoryStore(options) });
