/** What an import finds: operations of a system, each with what it takes and gives, and a first guess at what it does. */
import { isForbiddenKey } from '../pointer.js';
import type { ImportedField, LeftOut } from './fields.js';

/** `unclear`: a person has to say. Nothing is a read because its own author says so, or because of its method alone. */
export type ProposedAccess = 'read' | 'write' | 'unclear';

export interface ImportedOperation {
  /** Unique in the import, of letters, digits, `.`, `_` and `-`. */
  readonly name: string;
  readonly access: ProposedAccess;
  /** Why the guess is what it is, and what else to know: codes, worded by whoever shows them. */
  readonly notes: readonly string[];
  /** What the document calls it and says about it. Data for a person; it reaches no model. */
  readonly title: string;
  readonly description: string;
  readonly inputs: readonly ImportedField[];
  readonly outputs: readonly ImportedField[];
  readonly leftOut: readonly LeftOut[];
  /** The header or the argument that looks like it takes an idempotency key. */
  readonly idempotency?: string;
  readonly rest?: { readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; readonly path: string; readonly headers: readonly string[] };
  readonly tool?: { readonly digest: string };
}

export interface SkippedOperation {
  readonly name: string;
  readonly reason: string;
}

const CHANGES: ReadonlySet<string> = new Set(('add cancel create delete remove update set reset pay send transfer submit approve reject refund charge reserve buy purchase activate deactivate enable disable close open block unblock '
  + 'register unregister subscribe unsubscribe confirm revoke assign start stop run execute trigger apply edit change modify insert replace upload import sync mark archive restore publish withdraw redeem renew void').split(' '));
const LOOKS: ReadonlySet<string> = new Set('get list search find query lookup look read fetch show view describe check count status track browse filter retrieve preview estimate quote'.split(' '));

/** The words of a name such as `cancelOrder` or `orders/cancel`. */
export const wordsIn = (name: string): readonly string[] => name.slice(0, 400).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== '');

/** Whether the names given to an operation say that it changes something, or that it only looks. The first word of a name is its verb; a sentence is about its first word. */
export function verbOf(...names: readonly string[]): 'changes' | 'looks' | undefined {
  const verbs = names.flatMap((name) => wordsIn(name).slice(0, 1));
  const last = names.flatMap((name) => (name.includes('/') ? wordsIn(name).slice(-1) : []));
  if ([...verbs, ...last].some((word) => CHANGES.has(word) || (word.endsWith('s') && CHANGES.has(word.slice(0, -1)) && verbs.includes(word)))) return 'changes';
  return verbs.some((word) => LOOKS.has(word)) ? 'looks' : undefined;
}

const KEY_NAME = /^(?:x-?)?(?:idempotency|idempotent)[-_]?(?:key|token|id)?$/i;
export const takesKey = (name: string): boolean => KEY_NAME.test(name);

/** Gives every operation a name of its own. Two that differ only in case would be taken for one another. */
export class Names {
  readonly #taken = new Set<string>();
  unique(wanted: string, instead: string): string {
    const clean = (text: string): string => text.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
    // A name with letters of another script is not made to look like one without them.
    const base = (/^[A-Za-z][A-Za-z0-9 ._/-]*$/.test(wanted) && !isForbiddenKey(clean(wanted)) ? clean(wanted) : '') || clean(instead) || 'operation';
    let name = /^[A-Za-z]/.test(base) ? base : `op_${base}`;
    for (let next = 2; this.#taken.has(name.toLowerCase()); next += 1) name = `${base}_${next}`;
    this.#taken.add(name.toLowerCase());
    return name;
  }
}
