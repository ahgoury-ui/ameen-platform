/** @jsxRuntime automatic */
import type { ReactNode } from 'react';
import { at, col, type Json, type Row } from '../definition.js';
import { differencesOf } from '../values.js';
import { useAround } from './context.js';
import { Code, Value } from './parts.js';

const MOST = 300;
const FACTS = [col('l.kind', 'kind', 'code'), col('l.subject', 'subject', 'code'), col('l.askedBy', 'maker.id'), col('l.askedAt', 'createdAt', 'time'), col('l.reason', 'reason'), col('l.status', 'status', 'state'), col('l.decidedBy', 'decision.by.id'), col('l.note', 'decision.note'), col('l.failure', 'failure', 'code')];

export function Differences({ now, after, caption }: { readonly now: Json | undefined; readonly after: Json | undefined; readonly caption: string }): ReactNode {
  const { texts } = useAround();
  const found = differencesOf(now, after);
  if (found.length === 0) return <p>{texts['u.sameContent']}</p>;
  return (
    <>
      {found.length > MOST && <p className="problem">{texts['u.tooMany']}</p>}
      <div className="table" tabIndex={0} role="region" aria-label={caption}>
        <table>
          <caption>{caption}</caption>
          <thead><tr><th scope="col">{texts['u.member']}</th><th scope="col">{texts['u.now']}</th><th scope="col">{texts['u.after']}</th></tr></thead>
          <tbody>
            {found.slice(0, MOST).map(({ path, now: before, after: next }) => (
              <tr key={path}>
                <th scope="row"><code dir="ltr">{path === '' ? '·' : path}</code></th>
                <td>{before === undefined ? texts['u.none'] : <code dir="ltr">{before}</code>}</td>
                <td>{next === undefined ? texts['u.none'] : <code dir="ltr">{next}</code>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details><summary>{texts['u.showAll']}</summary><Code value={after ?? null} label={texts['u.after']} /></details>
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
  return (
    <div className="change">
      <dl className="facts">{FACTS.filter(({ path }) => at(change, path) !== undefined).map((fact) => <div key={fact.path}><dt>{texts[fact.label]}</dt><dd><Value row={change} column={fact} /></dd></div>)}</dl>
      <h3>{texts[answer['content'] === undefined ? 'u.payload' : 'u.contentShown']}</h3>
      {answer['content'] === undefined
        ? <Code value={change['payload'] ?? null} label={texts['u.payload']} />
        : Array.isArray(parts) ? <PartsView parts={parts} /> : <Differences now={at(answer, 'content.current')} after={at(answer, 'content.wanted')} caption={texts['u.contentShown']} />}
    </div>
  );
}
