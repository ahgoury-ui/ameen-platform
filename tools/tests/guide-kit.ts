/** What the guides for authors say, read so that a test can hold it against what is there. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from './helpers.js';

export const GUIDES = ['editions', 'write-a-pack', 'write-a-connector', 'write-a-channel'] as const;
export type GuideName = (typeof GUIDES)[number];

const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8').replaceAll('\r\n', '\n');
export const guide = (name: GuideName): string => read(`docs/guides/${name}.md`);
export const pathOf = (name: GuideName): string => `docs/guides/${name}.md`;

export interface Block {
  /** What stands after the three backticks: the language, and perhaps the file it is quoted from. */
  readonly language: string;
  readonly file: string | undefined;
  readonly text: string;
}
export const blocksOf = (text: string): Block[] => [...text.matchAll(/^```(\w*)(?: (\S+))?\n([\s\S]*?)^```$/gm)].map(([, language = '', file, body = '']) => ({ language, file, text: body }));

/** Without the spaces that every line begins with. */
function flush(lines: readonly string[]): string {
  const least = Math.min(...lines.filter((line) => line.trim() !== '').map((line) => line.length - line.trimStart().length));
  return lines.map((line) => line.slice(least).trimEnd()).join('\n');
}

/** Whether the lines stand in the file as they are quoted, one after the other, however far they are moved in there. */
export function isQuoted(quoted: string, file: string): boolean {
  const wanted = quoted.trimEnd().split('\n');
  const lines = read(file).split('\n');
  return lines.some((_, at) => at + wanted.length <= lines.length && flush(lines.slice(at, at + wanted.length)) === flush(wanted));
}

/** The commands a reader is told to type: every line of a block without a language or of a shell, without its comment. */
export const commandsOf = (text: string): string[] => blocksOf(text).filter(({ language, file }) => file === undefined && ['', 'sh', 'bash', 'powershell'].includes(language))
  .flatMap(({ text: body }) => body.split('\n')).map((line) => line.replace(/\s+#.*$/, '').trim()).filter((line) => line !== '' && !line.startsWith('#'));

/** The rows of the table under a heading, cell by cell, without its head. */
export function rowsUnder(text: string, heading: string): string[][] {
  const from = text.indexOf(`\n${heading}\n`);
  const section = from < 0 ? '' : text.slice(from + heading.length + 2).split(/^#{1,6} /m, 1)[0] ?? '';
  return section.split('\n').filter((line) => line.startsWith('|')).slice(2).map((line) => line.slice(1, -1).split(' | ').map((cell) => cell.trim()));
}
