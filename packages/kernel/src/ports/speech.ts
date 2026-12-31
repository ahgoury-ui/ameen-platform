import type { Locale } from '../contracts/common.js';
import type { TenantScope } from '../tenant/scope.js';

/** Sound, in memory only. */
export interface Sound {
  /** Its media type, such as `audio/wav`. */
  readonly type: string;
  readonly bytes: Uint8Array;
}

export interface SpeechFeatures {
  readonly hears: boolean;
  readonly speaks: boolean;
  /** Whether it says how sure it was. Without that, nothing it heard is taken for a yes. */
  readonly certainty: boolean;
}

/** Words that were made of a sound. They are what the customer said, and nothing else: text from outside, like anything typed. */
export interface HeardWords {
  readonly text: string;
  /** From 0 to 1. */
  readonly certainty?: number;
}

/**
 * Makes words of a sound, and a sound of words. There is no operation that gives an answer, on
 * purpose: a provider that would talk by itself has nowhere to put what it says. What `hear`
 * returns is taken for the words of the customer and is never spoken; what `speak` is given is the
 * answer of a governed turn or a fixed sentence of the platform. Decision 0125.
 */
export interface SpeechPort {
  readonly features: SpeechFeatures;
  /** `text` is empty when nothing was said. */
  hear(scope: TenantScope, asked: { readonly sound: Sound; readonly locale: Locale }): Promise<HeardWords>;
  speak(scope: TenantScope, asked: { readonly text: string; readonly locale: Locale }): Promise<Sound>;
}
