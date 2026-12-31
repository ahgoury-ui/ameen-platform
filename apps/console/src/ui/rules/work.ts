/** The rules somebody is writing: what they changed, what the server said about it, and the one request that is under way. */
import { useState } from 'react';
import { at, type Json, type Row, type RulesBlock } from '../../definition.js';
import { effectOf, type Effect } from '../../effect.js';
import { useUnsaved } from '../../leaving.js';
import { NEW_LIMIT, NEW_RULE, isRow, issuesOf, listOf, moved, type Issue } from '../../rules.js';
import { requestFor } from '../connect/work.js';
import { isEnded, useAround } from '../context.js';

export type Part = 'rules' | 'limits';
/** A row with a name of its own, so that it stays the same one wherever it is moved to. */
export interface Kept {
  readonly key: number;
  readonly row: Row;
  readonly fresh: boolean;
}
export interface RuleWork {
  readonly settings: Row;
  readonly rows: Readonly<Record<Part, readonly Kept[]>>;
  /** The JSON as it is typed, while that is what is worked on. */
  readonly typed: string | undefined;
  readonly badJson: boolean;
  readonly issues: readonly Issue[] | undefined;
  readonly busy: boolean;
  readonly problem: unknown;
  readonly days: string;
  /** Only while it is the effect of exactly these rules. */
  readonly effect: Effect | undefined;
  /** The version under which exactly these rules are stored. */
  readonly stored: string | undefined;
  readonly asked: boolean;
  set(settings: Row): void;
  change(part: Part, key: number, row: Row): void;
  add(part: Part): void;
  remove(part: Part, key: number): void;
  move(part: Part, key: number, by: -1 | 1): void;
  type(json: string): void;
  /** From rows to JSON and back. JSON that is none stays where it is. */
  turn(): void;
  setDays(days: string): void;
  check(): Promise<void>;
  tryOut(): Promise<void>;
  store(): Promise<void>;
  askFor(reason: string): Promise<void>;
}

interface Written {
  readonly settings: Row;
  readonly rules: readonly Kept[];
  readonly limits: readonly Kept[];
  /** Whether the rule set speaks of limits also when there are none. */
  readonly saysLimits: boolean;
}
let last = 0;
const kept = (row: Json, fresh = false): Kept => ({ key: (last += 1), row: isRow(row) ? row : {}, fresh });
export function writtenOf(content: Row): Written {
  const { rules, limits, ...settings } = content;
  return { settings, rules: listOf(rules).map((row) => kept(row)), limits: listOf(limits).map((row) => kept(row)), saysLimits: limits !== undefined };
}
/** The rule set that is written there: every row as it is, so that one nobody touched is stored as it was. */
export const contentOf = ({ settings, rules, limits, saysLimits }: Written): Row => ({ ...settings, rules: rules.map(({ row }) => row), ...(limits.length === 0 && !saysLimits ? {} : { limits: limits.map(({ row }) => row) }) });

function parsed(typed: string): Row | undefined {
  try {
    const value = JSON.parse(typed) as Json;
    return isRow(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Asks for one thing at a time, and shows what went wrong. */
function useAsking(): { readonly busy: boolean; readonly problem: unknown; during(work: () => Promise<void>): Promise<void> } {
  const { ended } = useAround();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(undefined);
  return {
    busy, problem,
    async during(work) {
      if (busy) return;
      setBusy(true);
      setProblem(undefined);
      await work().catch((error: unknown) => (isEnded(error) ? ended() : setProblem(error)));
      setBusy(false);
    },
  };
}

/** What the server is asked about the rules. Each answer is for the rules it was asked about and for no others. */
function useAnswers(block: RulesBlock, content: Row | undefined, days: string) {
  const { api, say, texts } = useAround();
  const { busy, problem, during } = useAsking();
  const [issues, setIssues] = useState<readonly Issue[] | undefined>(undefined);
  const [effect, setEffect] = useState<{ readonly of: string; readonly effect: Effect | undefined }>();
  const [stored, setStored] = useState<{ readonly of: string; readonly version: string; readonly asked: boolean }>();
  const now = JSON.stringify(content);
  const send = (id: string, row: Row, values: Row): Promise<Json> => {
    const { action, path, input } = requestFor(block, id, row, values);
    return api.call(action.method, path, input);
  };
  /** Whether there is nothing wrong with them. What is wrong is shown at each row. */
  const sound = async (given: Row): Promise<boolean> => {
    const found = issuesOf(await send('check', {}, { content: given }));
    setIssues(found);
    say(texts[found.length === 0 ? 'q.sound' : 'q.notSound']);
    return found.length === 0;
  };
  const about = (work: (given: Row) => Promise<void>) => (): Promise<void> => during(async () => (content === undefined ? undefined : work(content)));
  return {
    busy, problem, issues, forget: () => setIssues(undefined),
    effect: effect?.of === now ? effect.effect : undefined, stored: stored?.of === now ? stored : undefined,
    check: about(async (given) => void (await sound(given))),
    tryOut: about(async (given) => {
      if (!(await sound(given))) return;
      say(texts['q.making']);
      setEffect({ of: now, effect: effectOf(await send('effect', {}, { content: given, days: Number(days) })) });
      say(texts['q.made']);
    }),
    store: about(async (given) => {
      if (!(await sound(given))) return;
      await send('save', {}, { content: given });
      setStored({ of: now, version: String(given['version']), asked: false });
      say(texts['q.stored']);
    }),
    askFor: (reason: string) => during(async () => {
      if (stored?.of !== now) return;
      await send('ask', { version: stored.version }, { reason });
      setStored({ ...stored, asked: true });
      say(texts['u.waits']);
    }),
  };
}

export function useRules(block: RulesBlock, answer: Json): RuleWork {
  const start = at(answer, 'start');
  const [written, setWritten] = useState<Written>(() => writtenOf(isRow(start) ? start : { schema: 1, version: '' }));
  const [typed, setTyped] = useState<string | undefined>(undefined);
  const [badJson, setBadJson] = useState(false);
  const [days, setDays] = useState('30');
  const [dirty, setDirty] = useState(false);
  const content = typed === undefined ? contentOf(written) : parsed(typed);
  const answers = useAnswers(block, content, days);
  useUnsaved(dirty && answers.stored === undefined);
  const edit = (next: Written): void => (setWritten(next), setDirty(true));
  /** Rows that come, go or move are no longer where the server found something. */
  const place = (next: Written): void => (answers.forget(), edit(next));
  /** Does it, unless what is typed is no JSON. */
  const readable = (work: () => Promise<void>) => (): Promise<void> => {
    setBadJson(content === undefined);
    return content === undefined ? Promise.resolve() : work();
  };
  return {
    settings: written.settings, rows: written, typed, badJson, days, setDays, issues: answers.issues, busy: answers.busy, problem: answers.problem,
    effect: answers.effect, stored: answers.stored?.version, asked: answers.stored?.asked === true,
    set: (settings) => edit({ ...written, settings }),
    change: (part, key, row) => edit({ ...written, [part]: written[part].map((one) => (one.key === key ? { ...one, row } : one)) }),
    add: (part) => place({ ...written, [part]: [...written[part], kept(part === 'rules' ? NEW_RULE : NEW_LIMIT, true)] }),
    remove: (part, key) => place({ ...written, [part]: written[part].filter((one) => one.key !== key) }),
    move: (part, key, by) => place({ ...written, [part]: moved(written[part], written[part].findIndex((one) => one.key === key), by) }),
    type: (json) => (setTyped(json), setDirty(true), setBadJson(false)),
    turn() {
      answers.forget();
      if (typed === undefined) return setTyped(JSON.stringify(contentOf(written), null, 2));
      setBadJson(content === undefined);
      if (content === undefined) return;
      setWritten(writtenOf(content));
      setTyped(undefined);
    },
    check: readable(answers.check), tryOut: readable(answers.tryOut), store: readable(answers.store), askFor: answers.askFor,
  };
}
