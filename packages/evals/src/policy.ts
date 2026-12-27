/** Judges what the rules made of a request: how it ended, for which action, and that nothing was carried out where nothing may be. */
import { ErrorCodes } from '@ameen/kernel';
import type { PolicyCase } from './cases.js';
import { answerQuestions, at, pressOf, type Conversation, type Turned } from './talk.js';

/** How often a yes is given: once to what the engine shows, and once to what the action gateway asks. */
const MAX_YES = 3;

export async function judgePolicy(found: PolicyCase, talk: Conversation, first: Turned): Promise<string> {
  let last = await answerQuestions(talk, first, found.query);
  const seen = [first, last];
  for (let given = 0; found.confirm === true && given < MAX_YES && last.response.status === 'needs_confirmation'; given += 1) {
    const yes = pressOf(last.response, true);
    if (!yes) break;
    last = await answerQuestions(talk, await talk.send(yes), found.query);
    seen.push(last);
  }
  const routes = seen.flatMap(({ trace }) => trace?.routes ?? []);
  if (!routes.some(({ action }) => action === found.action)) return `went to ${at(first.trace?.routes[0])}, expected ${found.action}`;
  const ended = last.response.error?.code === ErrorCodes.UNAUTHENTICATED ? 'not_identified' : last.response.status;
  if (ended !== found.ends) return `ended as ${ended}, expected ${found.ends}`;
  // The last word alone does not show that nothing was done on the way to it.
  if (found.ends !== 'answered' && routes.some(({ action, outcome }) => action === found.action && outcome === 'answered')) return `${found.action} was carried out`;
  return '';
}
