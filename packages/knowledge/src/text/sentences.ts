/** The sentences of a text: ends at `.`, `!`, `?`, `؟` or `۔` with a space behind it, not within a figure or a short form. */
export function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?؟۔…])(?<!\b(?:e\.g|i\.e|etc|no|mr|mrs|dr|st|vs|approx)\.)\s+/iu).filter((part) => part !== '');
}

/** The last sentence of a text. Of a very long one its end, marked as such. */
export function lastSentenceOf(text: string, most: number): string {
  const last = sentencesOf(text).at(-1) ?? '';
  if (last.length <= most) return last;
  const end = last.slice(-most);
  return `… ${end.slice(end.indexOf(' ') + 1)}`;
}
