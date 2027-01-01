/**
 * What a screen of the console is made of. A screen is data: which endpoints of the admin API it
 * reads, what it shows of the answer, and what can be asked for. Which of it a person sees follows
 * from the permissions the API itself names for each endpoint, so that the two cannot disagree; what
 * is allowed is decided by the API for each request, whatever is shown here.
 */
import type { TextKey } from './texts/en.js';

export type Json = null | boolean | number | string | readonly Json[] | { readonly [name: string]: Json };
export type Row = { readonly [name: string]: Json };
export type Method = 'GET' | 'POST' | 'PUT';

export interface Read {
  readonly method: Method;
  /** Below the API's prefix. `:name` stands for a value of the row. */
  readonly path: string;
}

export type FieldKind = 'text' | 'long' | 'number' | 'flag' | 'choice' | 'lines' | 'json' | 'file' | 'document' | 'figures';
export interface Field {
  /** The member of the request's body, or of its query. */
  readonly name: string;
  readonly label: TextKey;
  readonly kind: FieldKind;
  readonly hint?: TextKey;
  readonly choices?: readonly string[];
  /** For a document: pictures are read here as well. */
  readonly pictures?: true;
  readonly optional?: true;
  /** What the field starts with: a text, or a path into the row the action is about. */
  readonly start?: string;
  readonly from?: string;
  /** For a flag that starts from a state: the state in which it is set. */
  readonly is?: string;
  /** For a choice among things that were read first, by the path to the list of them: each has a `name`, and a `title` in words. */
  readonly among?: string;
  /** The words of the choices, for whatever has some of its own. */
  readonly words?: Readonly<Record<string, string>>;
  /** What it means to choose nothing. */
  readonly none?: TextKey;
}

/** How a value is shown. */
export type Show = 'text' /** Written in English, whatever the language of the console. */ | 'english' | 'time' | 'code' | 'list' | 'state' /** How far a model has come: what has a word of its own there is said with that. */ | 'stage' /** What a workflow waits for. */ | 'waits' | 'flag' | 'title' | 'count' | 'day' /** A part of a whole, from 0 to 1, as a number with a bar. */ | 'share';
export interface Column {
  readonly label: TextKey;
  /** Members on the way to the value, with a dot between them. */
  readonly path: string;
  readonly show?: Show;
}

export interface Action extends Read {
  readonly id: string;
  readonly title: TextKey;
  readonly hint?: TextKey;
  readonly fields?: readonly Field[];
  /** Members of the body that are not asked for. A text that begins with `$` names a value of the row, of what was read `first`, or of the `last` answer. */
  readonly fixed?: Readonly<Record<string, Json>>;
  /** Where the path's names come from, when not from the row's member of the same name. */
  readonly names?: Readonly<Record<string, string>>;
  /** Puts the fields together to what the endpoint takes, when that is not the fields themselves. */
  readonly body?: (values: Row, row: Row | undefined) => Row;
  /** Read and shown before the question is answered: nobody decides on what they have not seen. */
  readonly first?: Read;
  /** What of it to show, by paths that begin with `first`. A change is shown as one; anything else without this, as it is. */
  readonly shows?: readonly Column[];
  /** Read and shown once the form is filled in and before it is sent, for what is named only there. `:id` is what was typed into the field `typed`. */
  readonly check?: Read & { readonly typed: string };
  /** For which rows it can be asked for at all. For an action of a whole block: for which answer of what the block reads. */
  readonly when?: (row: Row) => boolean;
  /** Asked for before the block was read as well: until then nobody knows better. */
  readonly early?: true;
  /** Asked for only inside the view of one row, which opens in place of the lists. */
  readonly inside?: true;
  /** Takes something away or cannot be taken back. */
  readonly grave?: true;
  /** What becomes of the answer. By default only that it was done. */
  readonly answer?: 'show' | 'secret' | 'file' | 'passages' | 'original' | 'clauses' /** The row opens in a view of its own, in place of the lists. */ | 'case' /** A file that is made while it is sent. */ | 'download';
}

interface Base {
  readonly id: string;
  readonly title: TextKey;
  readonly hint?: TextKey;
  readonly actions?: readonly Action[];
}
export interface ListBlock extends Base {
  readonly kind: 'list';
  readonly read: Read;
  readonly fixed?: Row;
  readonly filters?: readonly Field[];
  /** The member that holds the list. Default `items`. */
  readonly items?: string;
  readonly columns: readonly Column[];
  readonly rowActions?: readonly Action[];
  /** Looked at again by itself, so that whoever waits here sees that something came. */
  readonly news?: true;
  /** The member of the answer that is given back to see further. */
  readonly next?: { readonly from: string; readonly as: string };
}
export interface FactsBlock extends Base {
  readonly kind: 'facts';
  readonly read: Read;
  readonly facts: readonly Column[];
}
/** Only things that can be asked for. */
export interface AskBlock extends Base {
  readonly kind: 'ask';
  readonly actions: readonly Action[];
}
/** Several steps over one thing that is worked on for a while, with a view of its own. Its actions are what that view may ask for. */
export interface WizardBlock extends Base {
  readonly kind: 'wizard';
  readonly read: Read;
  readonly actions: readonly Action[];
}
/** The rules of a tenant, one below the other. Its actions are what the editor may ask for: without them there is nothing to edit. */
export interface RulesBlock extends Base {
  readonly kind: 'rules';
  readonly read: Read;
  readonly actions: readonly Action[];
}
export type Block = ListBlock | FactsBlock | AskBlock | WizardBlock | RulesBlock;

export type Group = 'watch' | 'serve' | 'content' | 'rules' | 'people' | 'access' | 'platform';
export interface Screen {
  readonly id: string;
  readonly level: 'tenant' | 'platform';
  readonly group: Group;
  readonly title: TextKey;
  readonly intro: TextKey;
  readonly blocks: readonly Block[];
}

export const get = (path: string): Read => ({ method: 'GET', path });
export const col = (label: TextKey, path: string, show: Show = 'text'): Column => ({ label, path, show });
export const REASON: Field = { name: 'reason', label: 'l.reason', kind: 'long', hint: 'h.reason' };
export const BY_CURSOR = { from: 'cursor', as: 'cursor' } as const;
export const BY_BEFORE = { from: 'before', as: 'before' } as const;

/** The value at the end of a path, or undefined. */
export function at(value: Json | undefined, path: string): Json | undefined {
  let found: Json | undefined = value;
  for (const name of path.split('.').filter((part) => part !== '')) {
    if (typeof found !== 'object' || found === null || !Object.hasOwn(found, name)) return undefined;
    found = (found as Row)[name];
  }
  return found;
}
