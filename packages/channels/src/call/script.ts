/**
 * The telephone as the platform sees it: what the provider of a line tells, and what it is told to
 * do next. A provider that brings the words of a caller and says ours is one more `CallLine`.
 * There is no place in a script for a model of the provider that answers by itself. Decision 0126.
 */
import type { JsonValue } from '@ameen/kernel';

export type ScriptItem =
  /** `whole`: it cannot be interrupted, and what follows begins after its end. */
  | { readonly kind: 'say'; readonly text: string; readonly locale: string; readonly whole?: true }
  /** Listens for words and keys, or for keys only, and brings them as this step. `one`: the first key is all there is. `digits`: somebody copies so many from another screen, which takes them longer. */
  | { readonly kind: 'listen'; readonly step: number; readonly locale: string; readonly speech: boolean; readonly one: boolean; readonly digits?: number }
  /** Asks us for this step again, because its answer is not there yet. */
  | { readonly kind: 'again'; readonly step: number; readonly locale: string };
/** What is done one after the other. Where it ends, the call ends. */
export type Script = readonly ScriptItem[];

/** What came of listening. `lost`: something may have been said, and it did not reach us. */
export type Caught =
  | { readonly kind: 'words'; readonly text: string; readonly certainty?: number }
  | { readonly kind: 'keys'; readonly keys: string }
  | { readonly kind: 'nothing' }
  | { readonly kind: 'lost' };

export interface Signed {
  readonly secret: string;
  readonly bytes: Uint8Array;
  /** The `Authorization` header as it came. */
  readonly authorization: string | undefined;
  readonly now: number;
}
export interface CallLine {
  /** Throws `unauthenticated` for anything the provider did not sign, over these very bytes and just now. */
  check(signed: Signed): void;
  /** A call that comes in: the provider's id of it, and the number that was called. The number of the caller is not taken. */
  readCall(bytes: Uint8Array): { readonly call: string; readonly to: string } | undefined;
  readStep(bytes: Uint8Array): { readonly call: string; readonly caught: Caught } | undefined;
  /** `over`: the call has ended. */
  readEvent(bytes: Uint8Array): { readonly call: string; readonly over: boolean } | undefined;
  /** The script in the provider's form. `cut` is said when we cannot be reached for what comes next. */
  write(script: Script, to: { readonly call: string; readonly stepUrl: (step: number) => string; readonly cut: (locale: string) => string }): JsonValue;
}
