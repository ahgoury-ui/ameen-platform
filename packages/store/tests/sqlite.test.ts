import { after } from 'node:test';
import { registerConformance, sqliteTarget, temporaryDirectory } from './helpers.js';

const directory = temporaryDirectory();
after(directory.remove);
registerConformance('sqlite', sqliteTarget(directory.path));
