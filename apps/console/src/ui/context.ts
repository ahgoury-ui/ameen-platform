import { createContext, useContext } from 'react';
import type { Api } from '../api.js';
import { ApiError } from '../api.js';
import type { Access } from '../allowed.js';
import type { TextKey, Texts } from '../texts/en.js';

export interface Surroundings {
  readonly api: Api;
  readonly access: Access;
  readonly texts: Texts;
  /** Language for numbers and times. */
  readonly locale: string;
  /** Says something to whoever cannot see that the page has changed, and shows it. */
  say(text: string): void;
  /** The sign-in is over. */
  ended(): void;
}

const Context = createContext<Surroundings | undefined>(undefined);
export const Around = Context.Provider;

export function useAround(): Surroundings {
  const found = useContext(Context);
  if (!found) throw new Error('this part of the console stands alone');
  return found;
}

/** What went wrong, in words. The API's own detail is in English and about the request. */
export function wordsOf(error: unknown, texts: Texts): { readonly text: string; readonly detail?: string; readonly requestId?: string } {
  if (!(error instanceof ApiError)) return { text: texts['e.failed'] };
  const named = `e.${error.reason ?? ''}`;
  // Words of our own say it in the language of the reader, so what the API says in English is not needed.
  if (Object.hasOwn(texts, named)) return { text: texts[named as TextKey], ...(error.requestId === undefined ? {} : { requestId: error.requestId }) };
  const key = `e.${error.code}`;
  return { text: Object.hasOwn(texts, key) ? texts[key as TextKey] : texts['e.failed'], ...(error.detail === undefined ? {} : { detail: error.detail }), ...(error.requestId === undefined ? {} : { requestId: error.requestId }) };
}

export const isEnded = (error: unknown): boolean => error instanceof ApiError && error.status === 401;
