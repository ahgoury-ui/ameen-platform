/** A draft in somebody's hands: what they changed, what is kept, and the one request that is under way. */
import { useState } from 'react';
import { contentOf, asJson, lookedOf, type Content, type Looked, type PackView } from '../../connect.js';
import type { Action, Json, Row, WizardBlock } from '../../definition.js';
import { contextOf, requestOf, type Typed } from '../../form.js';
import { useUnsaved } from '../../leaving.js';
import { isEnded, useAround } from '../context.js';

export interface Work {
  readonly block: WizardBlock;
  readonly looked: Looked;
  readonly content: Content;
  readonly pack: PackView | undefined;
  /** Something was changed and not kept yet. */
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly problem: unknown;
  /** Whether this person may ask for it at all. */
  can(action: string): boolean;
  edit(content: Content): void;
  /** Keeps what was changed. Resolves to the draft as it is then, or to nothing when that did not work. */
  save(): Promise<Looked | undefined>;
  /** Keeps what was changed, then asks for one thing about it. */
  ask(action: string, values: Row): Promise<Json | undefined>;
  /** An answer that is the draft itself. */
  take(looked: Looked): void;
  /** The draft as it is on the server, without what was changed here. */
  again(): Promise<void>;
}

/** One request of the wizard, put together like every other of the console. */
export function requestFor(block: Pick<WizardBlock, 'actions'>, id: string, row: Row, values: Row): { readonly action: Action; readonly path: string; readonly input: Row } {
  const action = block.actions.find((one) => one.id === id) as Action;
  // The wizard gives values and not typed texts: the fields are only what may be sent.
  const request = requestOf({ ...action, fields: [] }, {} as Typed, contextOf(row));
  if (!('path' in request)) throw new Error('a request of the wizard has nothing to mistake');
  return { action, path: request.path, input: { ...request.input, ...values } };
}

export function useWork(block: WizardBlock, start: Looked, packs: readonly PackView[]): Work {
  const { api, ended, texts, say } = useAround();
  const [looked, setLooked] = useState(start);
  const [content, setContent] = useState<Content>(() => contentOf(start.draft));
  const [dirty, setDirty] = useState(false);
  useUnsaved(dirty);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(undefined);
  const take = (next: Looked): void => {
    setLooked(next);
    setContent(contentOf(next.draft));
    setDirty(false);
  };
  const send = (id: string, version: number, values: Row): Promise<Json> => {
    const { action, path, input } = requestFor(block, id, { id: looked.draft.id, version }, values);
    return api.call(action.method, path, input);
  };
  /** One at a time. What goes wrong is shown, and nothing that was typed is lost. */
  const during = async <T>(work: () => Promise<T>): Promise<T | undefined> => {
    if (busy) return undefined;
    setBusy(true);
    setProblem(undefined);
    try {
      return await work();
    } catch (error) {
      if (isEnded(error)) ended();
      else setProblem(error);
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  const keep = async (): Promise<Looked> => {
    if (!dirty) return looked;
    const next = lookedOf(await send('save', looked.version, { content: asJson(content) }));
    take(next);
    return next;
  };
  return {
    block, looked, content, dirty, busy, problem, take, pack: packs.find(({ id }) => id === content.pack),
    can: (id) => block.actions.some((action) => action.id === id),
    edit: (next) => {
      setContent(next);
      setDirty(true);
    },
    save: () => during(async () => {
      const kept = await keep();
      say(texts['c.saved']);
      return kept;
    }),
    ask: (id, values) => during(async () => send(id, (await keep()).version, values)),
    again: async () => void (await during(async () => take(lookedOf(await send('open', looked.version, {}))))),
  };
}
