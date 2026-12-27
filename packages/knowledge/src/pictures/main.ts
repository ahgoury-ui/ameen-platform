/**
 * The program of the process that reads one picture and ends (decision 0085). It is not the one that
 * reads documents, because it needs what that one gives away: code in WebAssembly. Everything else
 * is as closed to it, and it may open its own code and the files it reads pictures with.
 */
import { closeNetwork, limitMemory, limitWebAssembly, silence } from '../reading/alone.js';
import { answerOne, type Told } from '../reading/talk.js';
import type { PictureLanguage } from './scan.js';

/** What is left beside the memory of WebAssembly, for unpacking a picture and for the program itself. */
const BESIDE = 0.25;

silence();
closeNetwork();
answerOne<Told & { readonly languages: readonly PictureLanguage[]; readonly models: string; readonly page?: number }>(async (told, bytes) => {
  limitMemory(told.maxMemory);
  limitWebAssembly(told.maxMemory * (1 - BESIDE));
  const { pictureOf, scan } = await import('./scan.js');
  return scan(await pictureOf(bytes, told.page), told.languages, told.models);
});
