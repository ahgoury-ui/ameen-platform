/**
 * A STUB, NOT A MODEL. Offline there is no model to ask which of several things a text is about,
 * so evaluations put this in its place: it counts the words a text shares with each candidate's
 * name and description and takes the one with the most, or none. It stands in the place the
 * previous platform's evaluation used the same kind of stub. What it decides says nothing about
 * what a real model would decide, and reports count its decisions apart from those of rules.
 */
export const CLASSIFIER_STUB_LABEL = 'keyword-overlap stub (not a model)';

const SMALL = new Set('a an the my your of to for in on at is are do does can could i me you it and or with what which how please want need would like show tell get give'.split(' '));
const wordsOf = (text: string): string[] => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length > 2 && !SMALL.has(word));

export interface StubCandidate {
  readonly id: string;
  readonly description: string;
}

/** The candidate that shares the most words with the text; `none` when no candidate shares one, or two share equally many. */
export function chooseByOverlap(text: string, candidates: readonly StubCandidate[]): string {
  const said = new Set(wordsOf(text));
  const scored = candidates
    .map(({ id, description }) => ({ id, points: new Set(wordsOf(`${id.replace(/[._-]/g, ' ')} ${description}`).filter((word) => said.has(word))).size }))
    .sort((a, b) => b.points - a.points);
  const [first, second] = scored;
  return !first || first.points === 0 || first.points === second?.points ? 'none' : first.id;
}

/** The candidates a classification call lists in its instructions, one a line as `- id: description`. */
export function candidatesIn(instructions: string): StubCandidate[] {
  const task = instructions.slice(Math.max(0, instructions.lastIndexOf('Task:')));
  return [...task.matchAll(/^- ([A-Za-z0-9][\w.-]*): (.*)$/gm)].map((match) => ({ id: match[1] as string, description: match[2] as string }));
}
