/** @jsxRuntime automatic */
/** Shows parts of the console without a browser, and reads what comes out. */
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import type { Access } from '../src/allowed.js';
import type { Api } from '../src/api.js';
import { LANGUAGES, type Language } from '../src/App.js';
import { Around } from '../src/ui/context.js';

const never = async (): Promise<never> => Promise.reject(new Error('nothing is asked for while it is only shown'));
export const noApi: Api = { session: never, description: never, call: never, file: never, signOut: never };
export const all: Access = { may: () => true, isRecorded: () => true };

export function show(node: ReactNode, language: Language = 'en', access: Access = all): string {
  return renderToStaticMarkup(<Around value={{ api: noApi, access, texts: LANGUAGES[language].texts, locale: language, say: () => undefined, ended: () => undefined }}>{node}</Around>);
}

const attribute = (tag: string, name: string): string | undefined => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1];
export const tagsOf = (html: string, ...names: string[]): string[] => [...html.matchAll(new RegExp(`<(?:${names.join('|')})(?= |>)[^>]*>`, 'g'))].map(([tag]) => tag);

/** What a screen reader could make nothing of. */
export function unreadable(html: string): string[] {
  const ids = [...html.matchAll(/ id="([^"]*)"/g)].map(([, id]) => id as string);
  const labelled = new Set(tagsOf(html, 'label').map((tag) => attribute(tag, 'for')));
  const problems = ids.filter((id, index) => ids.indexOf(id) !== index).map((id) => `the id ${id} is there twice`);
  for (const tag of tagsOf(html, 'input', 'select', 'textarea')) if (!labelled.has(attribute(tag, 'id')) && !html.includes(`<label class="language">`)) problems.push(`no label: ${tag}`);
  for (const [, name] of html.matchAll(/ aria-(?:labelledby|describedby)="([^"]*)"/g)) for (const id of (name as string).split(' ')) if (!ids.includes(id)) problems.push(`nothing has the id ${id}`);
  for (const [, inside, text] of html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)) if ((attribute(inside as string, 'aria-label') ?? (text as string).replace(/<[^>]*>/g, '')).trim() === '') problems.push('a button without a name');
  for (const tag of tagsOf(html, 'th')) if (!/ scope="(col|row)"/.test(tag)) problems.push(`no scope: ${tag}`);
  const levels = [...html.matchAll(/<h([1-6])/g)].map(([, level]) => Number(level));
  levels.forEach((level, index) => index > 0 && level > (levels[index - 1] as number) + 1 && problems.push(`a heading of level ${level} after one of ${levels[index - 1]}`));
  return problems;
}
