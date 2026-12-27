/**
 * The program of the process that reads one document and ends (decision 0081): `talk.ts` says how it
 * is told what to read and how it answers.
 */
import { closeNetwork, limitMemory, silence, withoutWebAssembly } from './alone.js';
import type { ReadRequest } from './port.js';
import { readDocument } from './read.js';
import { answerOne, type Told } from './talk.js';

silence();
closeNetwork();
withoutWebAssembly();
answerOne<Omit<ReadRequest, 'bytes'> & Told>((told, bytes) => {
  limitMemory(told.maxMemory);
  return readDocument({ ...told, bytes });
});
