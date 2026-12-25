/** @jsxRuntime automatic */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Action, Json, Row } from '../definition.js';
import { contextOf, pathFor, requestOf, startsOf, type Context, type Mistakes, type Typed } from '../form.js';
import { Answer, isWaiting, saveFile } from './Answer.js';
import { ChangeView } from './ChangeView.js';
import { isEnded, useAround } from './context.js';
import { FieldInput } from './FieldInput.js';
import { Problem } from './parts.js';

export interface FormProps {
  readonly action: Action;
  readonly context: Context;
  readonly busy: boolean;
  readonly problem: unknown;
  onSend(path: string, input: Row): void;
  onCancel(): void;
}

/** The question itself. Everything it needs is given, so that it can be shown without a server. */
export function ActionForm({ action, context, busy, problem, onSend, onCancel }: FormProps): ReactNode {
  const { texts } = useAround();
  const form = useRef<HTMLFormElement>(null);
  const [typed, setTyped] = useState<Typed>(() => startsOf(action.fields ?? [], context));
  const [mistakes, setMistakes] = useState<Mistakes>({});
  const wrong = Object.keys(mistakes).length > 0;
  const { first } = context;
  const send = (event: FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    const request = requestOf(action, typed, context);
    if ('path' in request) {
      setMistakes({});
      return onSend(request.path, request.input);
    }
    setMistakes(request.mistakes);
    const [name = ''] = Object.keys(request.mistakes);
    form.current?.querySelector<HTMLElement>(`[name="${name}"]`)?.focus();
  };
  return (
    <form ref={form} onSubmit={send} noValidate>
      {action.hint !== undefined && <p className="hint">{texts[action.hint]}</p>}
      {first !== undefined && first !== null && 'change' in (first as Row) && <ChangeView answer={first as Row} />}
      {wrong && <p className="problem" role="alert">{texts['e.fix']}</p>}
      {(action.fields ?? []).map((field) => <FieldInput key={field.name} field={field} typed={typed[field.name] ?? ''} mistake={mistakes[field.name]} onType={(value) => setTyped((now) => ({ ...now, [field.name]: value }))} />)}
      {problem !== undefined && <Problem error={problem} />}
      <div className="buttons">
        <button type="submit" className={action.grave ? 'grave' : 'main'} aria-disabled={busy}>{texts[action.fields === undefined || action.fields.length === 0 ? action.title : 'u.send']}</button>
        <button type="button" onClick={onCancel}>{texts['u.cancel']}</button>
      </div>
    </form>
  );
}

export interface DialogProps {
  readonly action: Action;
  readonly row: Row | undefined;
  readonly last: Json | undefined;
  /** Closed; with the answer when there was one. */
  onClose(answer: Json | undefined): void;
}

type Stage = { readonly at: 'preparing' } | { readonly at: 'asking'; readonly context: Context; readonly busy: boolean; readonly problem: unknown } | { readonly at: 'answered'; readonly answer: Json } | { readonly at: 'stuck'; readonly problem: unknown };

/** Reads what must be seen first, asks, sends, and shows what came of it. */
function useStages({ action, row, last }: DialogProps): readonly [Stage, (path: string, input: Row) => void] {
  const { api, texts, say, ended } = useAround();
  const direct = action.first === undefined && (action.method === 'GET' || (action.answer === 'show' && action.fields === undefined));
  const [stage, setStage] = useState<Stage>(() => (action.first !== undefined || direct ? { at: 'preparing' } : { at: 'asking', context: contextOf(row, undefined, last), busy: false, problem: undefined }));
  const failed = (problem: unknown, then: (problem: unknown) => Stage): void => (isEnded(problem) ? ended() : setStage(then(problem)));
  const send = (path: string, input: Row, context: Context): void => {
    setStage({ at: 'asking', context, busy: true, problem: undefined });
    api.call(action.method, path, input).then((answer) => {
      if (action.answer === 'file') saveFile(answer);
      say(texts[isWaiting(answer) ? 'u.waits' : 'u.done']);
      setStage({ at: 'answered', answer });
    }, (problem: unknown) => failed(problem, (why) => ({ at: 'asking', context, busy: false, problem: why })));
  };
  useEffect(() => {
    if (stage.at !== 'preparing') return;
    const context = contextOf(row, undefined, last);
    const request = action.first === undefined ? requestOf(action, {}, context) : { path: pathFor(action.first.path, context), input: {} };
    if (!('path' in request)) return;
    api.call(action.first?.method ?? action.method, request.path, request.input).then((answer) => setStage(action.first === undefined ? { at: 'answered', answer } : { at: 'asking', context: contextOf(row, answer, last), busy: false, problem: undefined }), (problem: unknown) => failed(problem, (why) => ({ at: 'stuck', problem: why })));
    // Once, when the dialog opens.
  }, []);
  return [stage, (path, input) => (stage.at === 'asking' ? send(path, input, stage.context) : undefined)];
}

export function ActionDialog(props: DialogProps): ReactNode {
  const { action, row, onClose } = props;
  const { texts } = useAround();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [stage, send] = useStages(props);
  // The browser's own dialog keeps the focus inside, closes with Escape and gives the focus back.
  useEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal();
  }, []);
  const close = (): void => dialog.current?.close();
  return (
    <dialog ref={dialog} aria-labelledby={id} onClose={() => onClose(stage.at === 'answered' ? stage.answer : undefined)}>
      <h2 id={id}>{texts[action.title]}{typeof row?.['id'] === 'string' && <> <code dir="ltr">{row['id']}</code></>}</h2>
      {stage.at === 'preparing' && <p role="status">{texts['u.loading']}</p>}
      {stage.at === 'asking' && <ActionForm action={action} context={stage.context} busy={stage.busy} problem={stage.problem} onSend={send} onCancel={close} />}
      {stage.at === 'answered' && <Answer action={action} answer={stage.answer} />}
      {stage.at === 'stuck' && <Problem error={stage.problem} />}
      {(stage.at === 'answered' || stage.at === 'stuck') && <div className="buttons"><button type="button" autoFocus onClick={close}>{texts['u.close']}</button></div>}
    </dialog>
  );
}
