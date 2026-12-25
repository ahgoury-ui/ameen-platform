/** @jsxRuntime automatic */
import { useState, type ReactNode } from 'react';
import { at, col, type Json, type Row } from '../definition.js';
import { differencesOf, type Difference } from '../values.js';
import { useAround } from './context.js';
import { Code, Value } from './parts.js';

/** On one page. All of them can be reached. */
const MOST = 200;
const FACTS = [col('l.kind', 'kind', 'code'), col('l.subject', 'subject', 'code'), col('l.askedBy', 'maker.id'), col('l.askedAt', 'createdAt', 'time'), col('l.reason', 'reason'), col('l.status', 'status', 'state'), col('l.decidedBy', 'decision.by.id'), col('l.note', 'decision.note'), col('l.failure', 'failure', 'code')];

/** How much is different, and above all how much goes: said before the first line, whatever page is shown. */
function Counts({ found, from, onMove }: { readonly found: readonly Difference[]; readonly from: number; onMove(from: number): void }): ReactNode {
  const { texts, locale } = useAround();
  const count = (value: number): string => new Intl.NumberFormat(locale).format(value);
  const [gone, added] = [found.filter(({ after }) => after === undefined).length, found.filter(({ now }) => now === undefined).length];
  return (
    <>
      <p className="counts">{texts['u.differs']}: {count(found.length)}. {texts['u.gone']}: {count(gone)}. {texts['u.added']}: {count(added)}.</p>
      {found.length > MOST && (
        <div className="buttons">
          <span role="status">{texts['u.shown']}: <bdi>{count(from + 1)}–{count(Math.min(from + MOST, found.length))}</bdi></span>
          <button type="button" aria-disabled={from === 0} onClick={() => onMove(Math.max(0, from - MOST))}>{texts['u.earlier']}</button>
          <button type="button" aria-disabled={from + MOST >= found.length} onClick={() => (from + MOST < found.length ? onMove(from + MOST) : undefined)}>{texts['u.later']}</button>
        </div>
      )}
    </>
  );
}

export function Differences({ now, after, caption }: { readonly now: Json | undefined; readonly after: Json | undefined; readonly caption: string }): ReactNode {
  const { texts } = useAround();
  const [from, setFrom] = useState(0);
  const found = differencesOf(now, after);
  if (found.length === 0) return <p>{texts['u.sameContent']}</p>;
  return (
    <>
      <Counts found={found} from={from} onMove={setFrom} />
      <div className="table" tabIndex={0} role="region" aria-label={caption}>
        <table>
          <caption>{caption}</caption>
          <thead><tr><th scope="col">{texts['u.member']}</th><th scope="col">{texts['u.now']}</th><th scope="col">{texts['u.after']}</th></tr></thead>
          <tbody>
            {found.slice(from, from + MOST).map(({ path, now: before, after: next }) => (
              <tr key={path}>
                <th scope="row"><code dir="ltr">{path === '' ? '·' : path}</code></th>
                <td>{before === undefined ? texts['u.none'] : <code dir="ltr">{before}</code>}</td>
                <td>{next === undefined ? texts['u.none'] : <code dir="ltr">{next}</code>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details><summary>{texts['u.allNow']}</summary><Code value={now ?? null} label={texts['u.now']} /></details>
      <details><summary>{texts['u.allAfter']}</summary><Code value={after ?? null} label={texts['u.after']} /></details>
    </>
  );
}

/** Parts of a configuration that differ. */
export function PartsView({ parts }: { readonly parts: readonly Json[] }): ReactNode {
  const { texts } = useAround();
  if (parts.length === 0) return <p>{texts['u.sameContent']}</p>;
  return parts.map((part) => {
    const { part: name, current, wanted } = part as Row;
    const caption = String(name);
    return (
      <div key={caption}>
        <h3><code dir="ltr">{caption}</code></h3>
        {current === undefined && wanted === undefined ? <p>{texts['u.hiddenPart']}</p> : <Differences now={current} after={wanted} caption={caption} />}
      </div>
    );
  });
}

/** Everything somebody needs who decides on a change: who asks, why, and what would be different. */
export function ChangeView({ answer }: { readonly answer: Row }): ReactNode {
  const { texts } = useAround();
  const change = answer['change'] as Row;
  const parts = at(answer, 'content.parts');
  const caption = texts[answer['content'] === undefined ? 'u.payload' : 'u.contentShown'];
  // Once it was carried out, what is there is of course not what it was asked over.
  const late = at(answer, 'content.outdated') === true && (change['status'] === 'pending' || change['status'] === 'approved');
  return (
    <div className="change">
      <dl className="facts">{FACTS.filter(({ path }) => at(change, path) !== undefined).map((fact) => <div key={fact.path}><dt>{texts[fact.label]}</dt><dd><Value row={change} column={fact} /></dd></div>)}</dl>
      {late && <p className="problem" role="alert">{texts['u.outdated']}</p>}
      <h3>{caption}</h3>
      {change['concealed'] === true ? <p>{texts['u.concealed']}</p> : answer['content'] === undefined
        ? <Code value={change['payload'] ?? null} label={texts['u.payload']} />
        : Array.isArray(parts) ? <PartsView parts={parts} /> : <Differences now={at(answer, 'content.current')} after={at(answer, 'content.wanted')} caption={texts['u.contentShown']} />}
    </div>
  );
}
