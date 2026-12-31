/** @jsxRuntime automatic */
import { useEffect, useRef, type ReactNode } from 'react';
import { MASKED, isRow, rowsOf, textsOf } from '../../cases.js';
import { at, type Json, type Row } from '../../definition.js';
import type { TextKey } from '../../texts/en.js';
import { shown, stateOf, timeOf } from '../../values.js';
import { useAround } from '../context.js';

const OUTCOMES: Readonly<Record<string, TextKey>> = { done: 'y.done', refused: 'y.refused', failed: 'y.failed', unknown: 'y.unknown', passed_on: 'y.passedOn', asked: 'y.asked' };
const MARKS: Readonly<Record<string, TextKey>> = { press: 'y.markPress', card_number: 'y.markCard', secret: 'y.markSecret', prompt_injection: 'y.markOrder', not_in_person: 'y.markAgent' };
/** Why the channel of the customer did not take what was written to them. */
const NOT_SENT: Readonly<Record<string, TextKey>> = { window_closed: 'y.notSentWindow', not_known: 'y.notSentUnknown' };
const wordFor = (words: Readonly<Record<string, TextKey>>, name: string): TextKey | undefined => (Object.hasOwn(words, name) ? words[name] : undefined);

/** Text as text, in the direction of its own language. What is masked says so in words. */
export function Said({ text }: { readonly text: Json | undefined }): ReactNode {
  const { texts } = useAround();
  return text === MASKED ? <span className="none">{texts['y.masked']}</span> : <span dir="auto">{typeof text === 'string' ? text : ''}</span>;
}

/** What was done about something, in one line: which action, how it ended, why, and the receipt that proves it. */
export function DeedLine({ deed }: { readonly deed: Row }): ReactNode {
  const { texts } = useAround();
  const outcome = String(deed['outcome']);
  const receipts = textsOf(deed['receipts']);
  const word = wordFor(OUTCOMES, outcome);
  return (
    <>
      {word === undefined ? outcome : texts[word]}: <code dir="ltr">{String(deed['action'])}</code>
      {typeof deed['reason'] === 'string' && <> ({texts['l.why']}: <code dir="ltr">{deed['reason']}</code>)</>}
      {receipts.length > 0 && <span className="small"> {texts['y.receipt']}: <code dir="ltr">{receipts.join(' ')}</code></span>}
    </>
  );
}

function LineView({ line, one }: { readonly line: Row; readonly one: Row }): ReactNode {
  const { texts, locale } = useAround();
  const from = String(line['from']);
  const who = from === 'customer' ? texts['l.customer'] : from === 'staff' ? (line['by'] === at(one, 'holder.id') && one['yours'] === true ? texts['y.you'] : `${texts['y.colleague']} ${String(line['by'])}`) : texts['y.assistant'];
  const marks = textsOf(line['marks']).flatMap((mark) => wordFor(MARKS, mark) ?? []);
  return (
    <li className={from === 'customer' ? 'theirs' : from === 'staff' ? 'mine' : 'machine'}>
      <h4>{who} <time className="small" dateTime={String(line['at'])}>{timeOf(locale, String(line['at']))}</time></h4>
      <p><Said text={line['text']} /></p>
      {rowsOf(line['deeds']).map((deed, index) => <p key={index} className="aside"><DeedLine deed={deed} /></p>)}
      {marks.length > 0 && <p className="aside">{marks.map((mark) => texts[mark]).join(texts['u.comma'])}</p>}
      {from === 'customer' && line['level'] !== one['level'] && <p className="aside">{texts['y.atLevel']}: {stateOf(texts, String(line['level']))}</p>}
      {from === 'staff' && <p className="aside">{texts[line['fetched'] === true ? 'y.fetched' : typeof line['notSent'] === 'string' ? wordFor(NOT_SENT, line['notSent']) ?? 'y.notTaken' : 'y.notFetched']}</p>}
    </li>
  );
}

/** What was said, the oldest first. Whoever has the case hears of a new line from the page itself. */
export function Talk({ one }: { readonly one: Row }): ReactNode {
  const { texts } = useAround();
  const lines = rowsOf(one['lines']);
  const end = useRef<HTMLOListElement>(null);
  // What was said last is what whoever answers has to see.
  useEffect(() => void end.current?.scrollTo(0, end.current.scrollHeight), [lines.length]);
  return (
    <>
      <h3>{texts['y.talk']}</h3>
      {one['missing'] === true && <p className="note">{texts['y.missing']}</p>}
      {one['textRemoved'] === true ? <p className="note">{texts['y.textRemoved']}</p> : lines.length === 0 ? <p>{texts['y.noLines']}</p> : (
        <ol ref={end} className="case-talk" tabIndex={0} aria-label={texts['y.talk']}>{lines.map((line, index) => <LineView key={index} line={line} one={one} />)}</ol>
      )}
    </>
  );
}

const GROUPS = [['y.done', 'done'], ['y.unknown', 'unknown'], ['y.failed', 'failed'], ['y.refused', 'refused'], ['y.passedOn', 'passedOn'], ['y.stands', 'open']] as const;

/** What the platform has on record, and nothing that anybody concluded from it. A model's words stand below, marked as that. */
export function SummaryOf({ one }: { readonly one: Row }): ReactNode {
  const { texts, locale } = useAround();
  const { summary, worded } = one;
  const groups = isRow(summary) ? GROUPS.map(([title, name]) => [title, rowsOf(summary[name])] as const).filter(([, deeds]) => deeds.length > 0) : [];
  const runs = rowsOf(one['runs']);
  return (
    <section className="about">
      <h3>{texts['y.summary']}</h3>
      {summary === MASKED && <p><Said text={summary} /></p>}
      {isRow(summary) && (
        <>
          <h4>{texts['y.wants']}</h4>
          {textsOf(summary['asked']).length === 0 ? <p>{texts['y.noWords']}</p> : <ul>{textsOf(summary['asked']).map((text, index) => <li key={index}><Said text={text} /></li>)}</ul>}
          {groups.length === 0 && <p>{texts['y.nothingDone']}</p>}
        </>
      )}
      {groups.map(([title, deeds]) => <div key={title}><h4>{texts[title]}</h4><ul>{deeds.map((deed, index) => <li key={index}><DeedLine deed={deed} /></li>)}</ul></div>)}
      {runs.length > 0 && <div><h4>{texts['y.runs']}</h4><ul>{runs.map((run) => <li key={String(run['id'])}><bdi>{shown(run['title'], 'title', locale, texts)}</bdi>: {texts['l.waitsFor']} {shown(run['waitsFor'], 'waits', locale, texts)}</li>)}</ul></div>}
      {isRow(worded) && (
        <div className="machine-words">
          <h4>{texts['y.worded']}</h4>
          <p className="hint">{texts['y.wordedHint']}{worded['whole'] === true ? '' : ` ${texts['y.wordedPart']}`}</p>
          <p><Said text={worded['text']} /></p>
        </div>
      )}
    </section>
  );
}
