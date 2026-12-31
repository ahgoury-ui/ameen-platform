/** @jsxRuntime automatic */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Action, Column, Json, Row } from '../definition.js';
import { aboutOf, checkPath, contextOf, mayClose, pathFor, requestOf, startsOf, stepOf, withChoices, type Checked, type Context, type Mistakes, type Step, type Typed } from '../form.js';
import { Answer, isWaiting, save, saveFile, saveOriginal } from './Answer.js';
import { ChangeView } from './ChangeView.js';
import { Around, isEnded, useAround } from './context.js';
import { FieldInput } from './FieldInput.js';
import { Passages, isPassages } from './Passages.js';
import { Figures } from './Pictures.js';
import { Code, Problem, Value } from './parts.js';

type Ready = Exclude<Step, { readonly at: 'fix' }>;

export interface FormProps {
  readonly action: Action;
  readonly context: Context;
  /** What is seen of the row it is about. */
  readonly columns: readonly Column[];
  readonly busy: boolean;
  readonly problem: unknown;
  readonly checked: Checked | undefined;
  onStep(step: Ready): void;
  onCancel(): void;
}

/** What the question is about, before it is asked: the row, and what was read for it. */
function AboutView({ action, context, columns, checked }: Pick<FormProps, 'action' | 'context' | 'columns'> & { readonly checked: Json | undefined }): ReactNode {
  const { texts } = useAround();
  const { changes, facts, rest } = aboutOf(action, context, columns, checked);
  if (changes.length === 0 && facts.length === 0 && rest === undefined) return null;
  return (
    <div className="about">
      <h3>{texts['u.about']}</h3>
      {facts.length > 0 && <dl className="facts">{facts.map((fact) => <div key={fact.path}><dt>{texts[fact.label]}</dt><dd><Value row={context} column={fact} whole /></dd></div>)}</dl>}
      {changes.map((change, index) => <ChangeView key={index} answer={change} />)}
      {rest !== undefined && (isPassages(rest) ? <Passages answer={rest} /> : <Code value={rest} label={texts['u.about']} />)}
    </div>
  );
}

/** The question itself. Everything it needs is given, so that it can be shown without a server. */
export function ActionForm({ action, context, columns, busy, problem, checked, onStep, onCancel }: FormProps): ReactNode {
  const { texts, locale } = useAround();
  const form = useRef<HTMLFormElement>(null);
  const [typed, setTyped] = useState<Typed>(() => startsOf(action.fields ?? [], context));
  const [mistakes, setMistakes] = useState<Mistakes>({});
  const wrong = Object.keys(mistakes).length > 0;
  const seen = checked !== undefined && checked.path === checkPath(action, typed) ? checked.answer : undefined;
  const send = (event: FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    const step = stepOf(action, typed, context, checked);
    if (step.at !== 'fix') {
      setMistakes({});
      return onStep(step);
    }
    setMistakes(step.mistakes);
    const [name = ''] = Object.keys(step.mistakes);
    form.current?.querySelector<HTMLElement>(`[name="${name}"]`)?.focus();
  };
  const label = action.check !== undefined && seen === undefined ? 'u.lookFirst' : action.fields === undefined || action.fields.length === 0 ? action.title : 'u.send';
  return (
    <form ref={form} onSubmit={send} noValidate>
      {action.hint !== undefined && <p className="hint">{texts[action.hint]}</p>}
      <AboutView action={action} context={context} columns={columns} checked={seen} />
      {wrong && <p className="problem" role="alert">{texts['e.fix']}</p>}
      {(action.fields ?? []).map((field) => {
        const common = { typed: typed[field.name] ?? '', mistake: mistakes[field.name], onType: (value: string): void => setTyped((now) => ({ ...now, [field.name]: value })) };
        return field.kind === 'figures' ? <Figures key={field.name} name={field.name} first={context['first']} {...common} /> : <FieldInput key={field.name} field={withChoices(field, context, locale, texts)} {...common} />;
      })}
      {problem !== undefined && <Problem error={problem} />}
      <div className="buttons">
        <button type="submit" className={action.grave ? 'grave' : 'main'} aria-disabled={busy}>{texts[label]}</button>
        <button type="button" aria-disabled={busy} onClick={() => (busy ? undefined : onCancel())}>{texts['u.cancel']}</button>
      </div>
    </form>
  );
}

export interface DialogProps {
  readonly action: Action;
  readonly row: Row | undefined;
  readonly columns: readonly Column[];
  readonly last: Json | undefined;
  /** Closed; with the answer when there was one. `sent`: the request was made, whatever came of it. */
  onClose(answer: Json | undefined, sent: boolean): void;
}

type Asking = { readonly at: 'asking'; readonly context: Context; readonly busy: boolean; readonly problem: unknown; readonly sent?: true; readonly checked?: Checked };
type Stage = { readonly at: 'preparing' } | Asking | { readonly at: 'answered'; readonly answer: Json } | { readonly at: 'stuck'; readonly problem: unknown };

/** Reads what must be seen first, asks, sends, and shows what came of it. */
function useStages({ action, row, last }: DialogProps, say: (text: string) => void): readonly [Stage, (step: Ready) => void] {
  const { api, texts, ended } = useAround();
  const direct = action.first === undefined && (action.method === 'GET' || (action.answer === 'show' && action.fields === undefined));
  const [stage, setStage] = useState<Stage>(() => (action.first !== undefined || direct ? { at: 'preparing' } : { at: 'asking', context: contextOf(row, undefined, last), busy: false, problem: undefined }));
  const failed = (problem: unknown, then: (problem: unknown) => Stage): void => (isEnded(problem) ? ended() : setStage(then(problem)));
  const take = (step: Ready): void => {
    if (stage.at !== 'asking' || stage.busy) return;
    const asking: Asking = { ...stage, busy: true, problem: undefined };
    setStage(asking);
    say(texts['u.sending']);
    const refused = (problem: unknown): void => {
      say('');
      failed(problem, (why) => ({ ...asking, busy: false, problem: why, ...(step.at === 'send' ? { sent: true } : {}) }));
    };
    if (step.at === 'check') {
      api.call('GET', step.path).then((answer) => {
        say(texts['u.lookNow']);
        setStage({ ...asking, busy: false, checked: { path: step.path, answer } });
      }, refused);
      return;
    }
    const asked = action.answer !== 'download' ? api.call(action.method, step.path, step.input) : api.file(action.method, step.path, step.input).then(({ name, content }) => {
      save(content, name);
      return { name };
    });
    asked.then((answer) => {
      if (action.answer === 'file') saveFile(answer);
      say(texts[isWaiting(answer) ? 'u.waits' : 'u.done']);
      setStage({ at: 'answered', answer });
    }, refused);
  };
  useEffect(() => {
    if (stage.at !== 'preparing') return;
    const context = contextOf(row, undefined, last);
    const request = action.first === undefined ? requestOf(action, {}, context) : { path: pathFor(action.first.path, context), input: {} };
    if (!('path' in request)) return;
    say(texts['u.loading']);
    api.call(action.first?.method ?? action.method, request.path, request.input).then((answer) => {
      say('');
      if (action.answer === 'original') saveOriginal(answer);
      setStage(action.first === undefined ? { at: 'answered', answer } : { at: 'asking', context: contextOf(row, answer, last), busy: false, problem: undefined });
    }, (problem: unknown) => failed(problem, (why) => ({ at: 'stuck', problem: why })));
    // Once, when the dialog opens.
  }, []);
  return [stage, take];
}

export function ActionDialog(props: DialogProps): ReactNode {
  const { action, row, columns, onClose } = props;
  const around = useAround();
  const { texts } = around;
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  // While a dialog is open, the page behind it says nothing to anybody: what there is to say is said in here.
  const [said, setSaid] = useState('');
  const meant = useRef(false);
  const [stage, take] = useStages(props, setSaid);
  // The browser's own dialog keeps the focus inside, closes with Escape and gives the focus back.
  useEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal();
  }, []);
  const free = (): boolean => mayClose(stage.at === 'asking' && stage.busy ? 'busy' : stage.at, action, meant.current);
  const close = (): void => {
    meant.current = true;
    if (free()) dialog.current?.close();
  };
  const closed = (): void => {
    // A browser may close it whatever is said to Escape. What is under way, or shown only once, is not lost by that.
    if (!free()) return dialog.current?.showModal();
    if (stage.at === 'answered' && action.method !== 'GET') around.say(texts[isWaiting(stage.answer) ? 'u.waits' : 'u.done']);
    onClose(stage.at === 'answered' ? stage.answer : undefined, stage.at === 'answered' || (stage.at === 'asking' && stage.sent === true));
  };
  return (
    <dialog ref={dialog} aria-labelledby={id} onCancel={(event) => (free() ? undefined : event.preventDefault())} onClose={closed}>
      <Around value={{ ...around, say: setSaid }}>
        <h2 id={id}>{texts[action.title]}{typeof row?.['id'] === 'string' && <> <code dir="ltr">{row['id']}</code></>}</h2>
        <p role="status" className="said">{said}</p>
        {stage.at === 'asking' && <ActionForm action={action} context={stage.context} columns={columns} busy={stage.busy} problem={stage.problem} checked={stage.checked} onStep={take} onCancel={close} />}
        {stage.at === 'answered' && <Answer action={action} answer={stage.answer} />}
        {stage.at === 'stuck' && <Problem error={stage.problem} />}
        {(stage.at === 'answered' || stage.at === 'stuck') && <div className="buttons"><button type="button" autoFocus onClick={close}>{texts['u.close']}</button></div>}
      </Around>
    </dialog>
  );
}
