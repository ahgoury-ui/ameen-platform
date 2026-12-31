/** One request in somebody's hands: what the server last said of it, what is being written, and the one act that is under way. */
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api.js';
import { EMPTY, againIn, answered, isNewer, offered, rowsOf, sending, suggested, typed, wrote, type Draft } from '../../cases.js';
import type { Action, Json, Row } from '../../definition.js';
import { useUnsaved } from '../../leaving.js';
import { requestFor } from '../connect/work.js';
import { isEnded, useAround } from '../context.js';

export interface CaseWork {
  readonly one: Row | undefined;
  /** It is not there any more. */
  readonly gone: boolean;
  /** Why it could not be read again. What is shown is from before. */
  readonly unread: unknown;
  readonly problem: unknown;
  readonly busy: boolean;
  readonly draft: Draft;
  /** Not there until somebody asked for some. */
  readonly offers: readonly Row[] | undefined;
  read(): Promise<void>;
  act(id: string): Promise<void>;
  type(text: string): void;
  suggest(): Promise<void>;
  use(offer: Row): void;
  send(belongs: boolean): Promise<void>;
}

interface Reading {
  readonly one: Row | undefined;
  readonly gone: boolean;
  readonly unread: unknown;
}

/** Reads it, and again by itself while whoever looks has it. Anybody else asks for it again: each look of theirs is on record. */
function useReading(acts: readonly Action[], id: string): Reading & { read(): Promise<void> } {
  const { api, ended, say, texts } = useAround();
  const [reading, setReading] = useState<Reading>({ one: undefined, gone: false, unread: undefined });
  const now = useRef<Row>(undefined);
  const failures = useRef(0);
  const read = async (seen?: number): Promise<void> => {
    try {
      const { action, path } = requestFor({ actions: acts }, 'open', { id }, {});
      const next = (await api.call(action.method, path, seen === undefined ? {} : { seen })) as Row;
      failures.current = 0;
      if (!isNewer(now.current, next)) return setReading((before) => (before.unread === undefined ? before : { ...before, unread: undefined }));
      if (now.current !== undefined && wrote(next) > wrote(now.current)) say(texts['y.wroteAgain']);
      now.current = next;
      setReading({ one: next, gone: false, unread: undefined });
    } catch (problem) {
      if (isEnded(problem)) return ended();
      failures.current += 1;
      const gone = problem instanceof ApiError && problem.status === 404;
      setReading((before) => ({ one: gone ? undefined : before.one, gone, unread: problem }));
    }
  };
  useEffect(() => void read(), [id]);
  const yours = reading.one?.['yours'] === true;
  useEffect(() => {
    if (!yours) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = (): void => void (timer = setTimeout(() => void read(Number(now.current?.['sequence'])).then(() => (timer === undefined ? undefined : wait())), againIn(document.hidden, failures.current)));
    wait();
    return () => {
      clearTimeout(timer);
      timer = undefined;
    };
  }, [id, yours]);
  return { ...reading, read: () => read() };
}

export function useCase(acts: readonly Action[], id: string): CaseWork {
  const { api, ended, say, texts } = useAround();
  const reading = useReading(acts, id);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [offers, setOffers] = useState<readonly Row[] | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(undefined);
  useUnsaved(draft.text.trim() !== '');
  const call = (act: string, values: Row): Promise<Json> => {
    const { action, path, input } = requestFor({ actions: acts }, act, { id }, values);
    return api.call(action.method, path, input);
  };
  /** One at a time. Whether it worked or not, what is there now is read again: somebody else may have been quicker. */
  const during = async (work: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    await work().catch((error: unknown) => (isEnded(error) ? ended() : setProblem(error)));
    await reading.read();
    setBusy(false);
  };
  return {
    ...reading, problem, busy, draft, offers,
    type: (text) => setDraft((now) => typed(now, text)),
    use: (offer) => setDraft((now) => suggested(now, { id: String(offer['id']), text: String(offer['text']) })),
    act: (act) => during(async () => {
      await call(act, {});
      say(texts['u.done']);
    }),
    suggest: () => during(async () => {
      const items = rowsOf(((await call('suggestions', {})) as Row)['items']);
      setOffers(items);
      if (items.length > 0) setDraft((now) => offered(now, items.map((item) => String(item['id']))));
      say(items.length === 0 ? texts['y.noSuggestion'] : texts['y.found']);
    }),
    send: (belongs) => during(async () => {
      const { draft: marked, input } = sending(draft, () => `c-${window.crypto.randomUUID()}`, belongs);
      setDraft(marked);
      const answer = await call('message', input);
      setDraft((now) => answered(now, answer));
      const went = (answer as Row)['sent'] === true;
      if (went) setOffers(undefined);
      say(texts[went ? 'y.sent' : 'y.notSent']);
    }),
  };
}
