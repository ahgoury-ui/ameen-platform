/** @jsxRuntime automatic */
import { useEffect, useState, type ReactNode } from 'react';
import { at, col, type Json, type Row } from '../definition.js';
import { summaryOf, type Move, type Summary } from '../summary.js';
import { differencesOf, shown, type Difference } from '../values.js';
import { MovesView, SummaryView } from './connect/SummaryView.js';
import { effectState } from '../effect.js';
import { ChangeEffect } from './rules/EffectView.js';
import { useAround } from './context.js';
import { Passages } from './Passages.js';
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
                <td>{before === undefined ? texts['u.none'] : <code dir="auto">{before}</code>}</td>
                <td>{next === undefined ? texts['u.none'] : <code dir="auto">{next}</code>}</td>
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

/** A connected system in words, and below it the same as what it changes in each part of the configuration. */
function InWords({ parts, summary }: { readonly parts: readonly Json[]; readonly summary: Summary }): ReactNode {
  const { texts } = useAround();
  return (
    <>
      <SummaryView summary={summary} />
      <details><summary>{texts['u.rawParts']}</summary><PartsView parts={parts.filter((part) => (part as Row)['part'] !== 'summary')} /></details>
    </>
  );
}

/** A text that was read from pictures, with the pictures, for whoever decides on it. */
function FromPictures({ source, version }: { readonly source: string; readonly version: string }): ReactNode {
  const { api, texts } = useAround();
  const [answer, setAnswer] = useState<Json | undefined>();
  useEffect(() => {
    api.call('GET', `/knowledge/sources/${encodeURIComponent(source)}/text`).then(setAnswer, () => setAnswer(null));
  }, [source, version]);
  if (answer === undefined) return <p>{texts['u.loading']}</p>;
  // What is there now is not what this change is about.
  return at(answer, 'version') === version ? <Passages answer={answer} /> : <p className="note">{texts['u.pictureGone']}</p>;
}

/** What a change brings with it that no setting shows, in the words that whoever decides agrees to. */
function Keeps({ change }: { readonly change: Row }): ReactNode {
  const { texts, locale } = useAround();
  const keeps = at(change, 'payload.keeps');
  return typeof keeps === 'object' && keeps !== null ? <p className="note"><strong>{texts['y.keeps']}:</strong> {shown(keeps, 'title', locale, texts)}</p> : null;
}

function Content({ answer, change }: { readonly answer: Row; readonly change: Row }): ReactNode {
  const { texts } = useAround();
  const parts = at(answer, 'content.parts');
  if (change['concealed'] === true) return <p>{texts['u.concealed']}</p>;
  if (answer['content'] === undefined) return <>{change['kind'] === 'connect.publish' && !['pending', 'approved', 'applying'].includes(String(change['status'])) && <p>{texts['u.contentGone']}</p>}<MovesView moves={(answer['moves'] ?? []) as unknown as readonly Move[]} /><Code value={change['payload'] ?? null} label={texts['u.payload']} /></>;
  if (Array.isArray(parts)) {
    const summary = summaryOf((parts as readonly Json[]).map((part) => part as Row).find(({ part }) => part === 'summary')?.['wanted']);
    return summary ? <InWords parts={parts} summary={summary} /> : <PartsView parts={parts} />;
  }
  const pictures = at(answer, 'content.wanted.readFromPictures');
  return (
    <>
      {pictures !== undefined && <FromPictures source={String(at(pictures, 'source'))} version={String(at(pictures, 'version'))} />}
      <MovesView moves={(at(answer, 'content.moves') ?? []) as unknown as readonly Move[]} />
      <Differences now={at(answer, 'content.current')} after={at(answer, 'content.wanted')} caption={texts['u.contentShown']} />
    </>
  );
}

/** Everything somebody needs who decides on a change: who asks, why, and what would be different. */
export function ChangeView({ answer }: { readonly answer: Row }): ReactNode {
  const { texts } = useAround();
  const change = answer['change'] as Row;
  const effect = effectState(answer);
  const caption = texts[answer['content'] === undefined ? 'u.payload' : 'u.contentShown'];
  // Once it was carried out, what is there is of course not what it was asked over.
  const late = at(answer, 'content.outdated') === true && (change['status'] === 'pending' || change['status'] === 'approved');
  return (
    <div className="change">
      <dl className="facts">{FACTS.filter(({ path }) => at(change, path) !== undefined).map((fact) => <div key={fact.path}><dt>{texts[fact.label]}</dt><dd><Value row={change} column={fact} /></dd></div>)}</dl>
      {late && <p className="problem" role="alert">{texts['u.outdated']}</p>}
      {effect && <ChangeEffect id={String(change['id'])} state={effect} />}
      <Keeps change={change} />
      <h3>{caption}</h3>
      <Content answer={answer} change={change} />
    </div>
  );
}
