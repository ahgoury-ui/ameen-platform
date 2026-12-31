/** @jsxRuntime automatic */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { MOST_CHARS, isRow, rowsOf, type Held } from '../../cases.js';
import { at, col, type Action, type Column, type Row } from '../../definition.js';
import { mayLeave } from '../../leaving.js';
import type { TextKey } from '../../texts/en.js';
import { shown, timeOf } from '../../values.js';
import { ActionDialog } from '../ActionDialog.js';
import { TextBox } from '../connect/fields.js';
import { useAround } from '../context.js';
import { Code, Problem, Value } from '../parts.js';
import { Said, SummaryOf, Talk } from './Talk.js';
import { useCase, type CaseWork } from './work.js';

const FACTS: readonly Column[] = [
  col('l.state', 'state', 'state'), col('l.outcome', 'end', 'state'), col('l.queue', 'title', 'title'), col('l.why', 'reasons.0.why', 'state'), col('l.customer', 'customerId'), col('y.level', 'level', 'state'), col('l.language', 'locale', 'state'), col('l.channel', 'channel', 'state'),
  col('y.since', 'since', 'time'), col('y.holder', 'holder.id'), col('y.owed', 'owedSince', 'time'), col('l.endedAt', 'endedAt', 'time'),
];
const DUE: Readonly<Record<string, TextKey>> = { not_in_time: 'y.dueBack', nobody: 'y.dueNobody', silent: 'y.dueSilent', too_long: 'y.dueLong' };
const KINDS: Readonly<Record<string, TextKey>> = { email: 'y.kindEmail', phone: 'y.kindPhone', card: 'y.kindCard', account: 'y.kindAccount', number: 'y.kindNumber', id: 'y.kindId', date: 'y.kindDate', person: 'y.kindPerson', address: 'y.kindAddress' };
const HELD: Readonly<Record<string, TextKey>> = { card_number: 'y.heldCard', secret: 'y.heldSecret', belongs_here: 'y.heldBelongs' };

function Due({ one }: { readonly one: Row }): ReactNode {
  const { texts, locale } = useAround();
  const [when, what] = [at(one, 'due.at'), DUE[String(at(one, 'due.what'))]];
  return what === undefined || typeof when !== 'string' ? null : <p className="hint">{texts[what]} <time dateTime={when}>{timeOf(locale, when)}</time></p>;
}

/** Why a message did not go, and what to do about it. For personal data there is one question. */
function HeldView({ held, busy, onBelongs }: { readonly held: Held; readonly busy: boolean; onBelongs(): void }): ReactNode {
  const { texts } = useAround();
  const kinds = held.kinds.map((kind) => (KINDS[kind] === undefined ? kind : texts[KINDS[kind]])).join(texts['u.comma']);
  return (
    <div className="problem" role="alert">
      <p>{texts[HELD[held.why] ?? 'y.notSent']}{kinds !== '' && ` ${kinds}.`}</p>
      {held.why === 'belongs_here' && <div className="buttons"><button type="button" aria-disabled={busy} onClick={onBelongs}>{texts['y.belongsSend']}</button></div>}
    </div>
  );
}

function Offers({ offers, onUse }: { readonly offers: readonly Row[]; onUse(offer: Row): void }): ReactNode {
  const { texts } = useAround();
  if (offers.length === 0) return <p>{texts['y.noSuggestion']}</p>;
  return (
    <section>
      <h4>{texts['y.suggestions']}</h4>
      <p className="hint">{texts['y.suggestionsHint']}</p>
      <ul className="offers">
        {offers.map((offer) => {
          const source = String(at(offer, 'source.title') ?? at(offer, 'source.sourceId'));
          return (
            <li key={String(offer['id'])}>
              <p className="small">{texts[offer['kind'] === 'approved' ? 'y.approved' : 'y.passage']}: <bdi>{source}</bdi>{typeof offer['heading'] === 'string' && offer['heading'] !== '' && <> · <bdi>{offer['heading']}</bdi></>}</p>
              <p><Said text={offer['text']} /></p>
              {offer['more'] === true && <p className="small">{texts['y.more']}</p>}
              <button type="button" aria-label={`${texts['y.use']}: ${source}`} onClick={() => onUse(offer)}>{texts['y.use']}</button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The field for whoever has it. What is in it is only text: nothing written here asks for an action. */
export function Writing({ work, acts }: { readonly work: CaseWork; readonly acts: readonly Action[] }): ReactNode {
  const { texts } = useAround();
  const field = useRef<HTMLFormElement>(null);
  const { draft, offers, busy } = work;
  const long = draft.text.trim().length > MOST_CHARS;
  const send = (event: FormEvent): void => {
    event.preventDefault();
    if (!long && draft.text.trim() !== '') void work.send(false);
  };
  const use = (offer: Row): void => {
    work.use(offer);
    field.current?.querySelector('textarea')?.focus();
  };
  return (
    <form ref={field} onSubmit={send} noValidate>
      <TextBox label={texts['y.yourAnswer']} hint={texts['y.yourAnswerHint']} long value={draft.text} mistake={long ? texts['y.tooLong'] : undefined} onType={work.type} />
      {draft.held && <HeldView held={draft.held} busy={busy} onBelongs={() => void work.send(true)} />}
      <div className="buttons">
        <button type="submit" className="main" aria-disabled={busy}>{texts['y.send']}</button>
        {acts.some(({ id }) => id === 'suggestions') && <button type="button" aria-disabled={busy} onClick={() => void work.suggest()}>{texts['y.suggest']}</button>}
      </div>
      {offers && <Offers offers={offers} onUse={use} />}
    </form>
  );
}

function Notes({ one }: { readonly one: Row }): ReactNode {
  const { texts, locale } = useAround();
  const notes = Array.isArray(one['notes']) ? one['notes'] : [];
  if (notes.length === 0) return null;
  return (
    <>
      <h3>{texts['y.notes']}</h3>
      <ul>{notes.map((note, index) => <li key={index}>{isRow(note) ? <><Said text={note['text']} /> <span className="small">(<bdi>{String(note['by'])}</bdi>{texts['u.comma']}{timeOf(locale, String(note['at']))})</span></> : <Said text={note} />}</li>)}</ul>
    </>
  );
}

const DIRECT: readonly string[] = ['take', 'still'];
const ASKED: readonly string[] = ['note', 'put-back', 'end'];

/** One request as it is shown: what is on record first, then what was said, and last what whoever has it can do. */
export function CaseBody({ one, work, acts, onChoose }: { readonly one: Row; readonly work: CaseWork; /** What this person may ask for at all. */ readonly acts: readonly Action[]; onChoose(action: Action): void }): ReactNode {
  const { texts, locale } = useAround();
  const open = acts.filter(({ when }) => when === undefined || when(one));
  const buttons = open.filter(({ id }) => DIRECT.includes(id) || ASKED.includes(id));
  const yours = one['yours'] === true;
  const reasons = rowsOf(one['reasons']);
  return (
    <>
      <dl className="facts">{FACTS.filter(({ path }) => at(one, path) !== undefined).map((fact) => <div key={fact.path}><dt>{texts[fact.label]}</dt><dd><Value row={one} column={fact} /></dd></div>)}</dl>
      <Due one={one} />
      {reasons.length > 1 && <p className="hint">{texts['y.askedAgain']}: {reasons.slice(1).map(({ why, at: when }) => `${shown(why, 'state', locale, texts)} (${timeOf(locale, String(when))})`).join(texts['u.comma'])}</p>}
      {!yours && <p className="note">{texts['y.notYours']}</p>}
      <SummaryOf one={one} />
      <Talk one={one} />
      {one['behindSignIn'] === true && <p className="note">{texts['y.behindSignIn']}</p>}
      {yours && open.some(({ id }) => id === 'message') && <Writing work={work} acts={open} />}
      <Notes one={one} />
      {buttons.length > 0 && <div className="buttons case-acts">{buttons.map((action) => <button key={action.id} type="button" className={action.grave ? 'grave' : action.id === 'take' ? 'main' : undefined} aria-disabled={work.busy} onClick={() => (work.busy ? undefined : DIRECT.includes(action.id) ? void work.act(action.id) : onChoose(action))}>{texts[action.title]}</button>)}</div>}
    </>
  );
}

/** What was being written when somebody no longer had the request: it did not go, and is not lost without a word. */
export function Left({ text }: { readonly text: string }): ReactNode {
  const { texts } = useAround();
  return <div className="note"><p>{texts['y.leftOver']}</p><Code value={text} label={texts['y.yourAnswer']} /></div>;
}

/** One request, in place of the lists it was chosen from. */
export function CaseView({ acts, id, onBack }: { readonly acts: readonly Action[]; readonly id: string; onBack(): void }): ReactNode {
  const { texts } = useAround();
  const work = useCase(acts, id);
  const { one, gone, unread, problem, draft } = work;
  const heading = useRef<HTMLHeadingElement>(null);
  const [chosen, setChosen] = useState<Action | undefined>(undefined);
  const [state, yours] = [String(one?.['state'] ?? ''), one?.['yours'] === true];
  // The buttons are others then, and what was pressed may be gone: whoever pressed it begins at the top again.
  useEffect(() => heading.current?.focus(), [state, yours]);
  return (
    <section className="panel case" aria-labelledby="case-title">
      <div className="panel-head">
        <h2 id="case-title" ref={heading} tabIndex={-1}>{texts['y.one']} <code dir="ltr">{id}</code></h2>
        <div className="tools">
          {!yours && !gone && <button type="button" onClick={() => void work.read()}>{texts['y.again']}</button>}
          <button type="button" onClick={() => (mayLeave(texts['u.leaveSure']) ? onBack() : undefined)}>{texts['y.back']}</button>
        </div>
      </div>
      {!yours && <p className="hint recorded">{texts['u.recorded']}</p>}
      {gone ? <p className="problem" role="alert">{texts['y.gone']}</p> : unread !== undefined && <Problem error={unread} />}
      {problem !== undefined && !gone && <Problem error={problem} />}
      {one === undefined && !gone && unread === undefined && <p>{texts['u.loading']}</p>}
      {draft.text.trim() !== '' && !yours && <Left text={draft.text} />}
      {one !== undefined && <CaseBody one={one} work={work} acts={acts} onChoose={setChosen} />}
      {chosen !== undefined && one !== undefined && (
        <ActionDialog action={chosen} row={{ id }} columns={[]} last={undefined} onClose={() => {
          setChosen(undefined);
          void work.read();
        }} />
      )}
    </section>
  );
}
