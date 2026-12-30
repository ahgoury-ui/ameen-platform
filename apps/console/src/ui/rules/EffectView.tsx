/** @jsxRuntime automatic */
import { useState, type ReactNode } from 'react';
import type { Effect, Answered, EffectState } from '../../effect.js';
import { effectOf } from '../../effect.js';
import type { TextKey } from '../../texts/en.js';
import { stateOf, timeOf } from '../../values.js';
import { isEnded, useAround } from '../context.js';
import { Problem } from '../parts.js';

function AnswerCell({ answer }: { readonly answer: Answered }): ReactNode {
  const { texts } = useAround();
  return (
    <>
      <strong>{stateOf(texts, answer.effect)}</strong>
      {answer.secondPerson && <div>{texts['q.secondPerson']}</div>}
      {answer.level !== undefined && <div>{texts['q.level']}: {stateOf(texts, answer.level)}</div>}
      {answer.queue !== undefined && <div>{texts['q.queue']}: <code dir="ltr">{answer.queue}</code></div>}
      <div className="small">{answer.by.length === 0 ? texts['q.byNone'] : <>{texts['q.by']}: {answer.by.map((id, index) => <span key={id}>{index > 0 && texts['u.comma']}<code dir="ltr">{id}</code></span>)}</>}</div>
    </>
  );
}

function Groups({ effect, count }: { readonly effect: Effect; count(value: number): string }): ReactNode {
  const { texts } = useAround();
  const { groups, furtherGroups } = effect.different;
  if (groups.length === 0) return null;
  return (
    <>
      <div className="table" tabIndex={0} role="region" aria-label={texts['q.whatDiffers']}>
        <table>
          <caption>{texts['q.whatDiffers']}</caption>
          <thead><tr><th scope="col">{texts['q.requests']}</th><th scope="col">{texts['u.now']}</th><th scope="col">{texts['u.after']}</th></tr></thead>
          <tbody>{groups.map(({ before, after, count: many }, index) => <tr key={index}><th scope="row"><bdi>{count(many)}</bdi></th><td><AnswerCell answer={before} /></td><td><AnswerCell answer={after} /></td></tr>)}</tbody>
        </table>
      </div>
      {furtherGroups > 0 && <p>{texts['q.furtherGroups']}: <bdi>{count(furtherGroups)}</bdi></p>}
    </>
  );
}

function Samples({ effect }: { readonly effect: Effect }): ReactNode {
  const { texts, locale } = useAround();
  if (effect.samples.length === 0) return null;
  const word = (answer: Answered | undefined): string => (answer === undefined ? '' : stateOf(texts, answer.effect));
  return (
    <details>
      <summary>{texts['q.samples']}</summary>
      <div className="table" tabIndex={0} role="region" aria-label={texts['q.samples']}>
        <table>
          <caption className="unseen">{texts['q.samples']}</caption>
          <thead><tr><th scope="col">{texts['q.receipt']}</th><th scope="col">{texts['l.time']}</th><th scope="col">{texts['l.action']}</th><th scope="col">{texts['u.now']}</th><th scope="col">{texts['u.after']}</th></tr></thead>
          <tbody>
            {effect.samples.map(({ receipt, at, action, before, after, because }) => (
              <tr key={receipt}>
                <th scope="row"><code dir="ltr">{receipt}</code></th><td><time dateTime={at}>{timeOf(locale, at)}</time></td><td><code dir="ltr">{action}</code></td>
                {because === undefined ? <><td>{word(before)}</td><td>{word(after)}</td></> : <td colSpan={2}>{texts['q.unknown']}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

const REASONS = [['facts', 'q.becauseFacts'], ['argument', 'q.becauseArgument'], ['limit', 'q.becauseLimit']] as const;

/** What cannot be told stands first and by itself, so that nobody takes it for "the same". */
export function EffectView({ effect }: { readonly effect: Effect }): ReactNode {
  const { texts, locale } = useAround();
  const count = (value: number): string => new Intl.NumberFormat(locale).format(value);
  const { period, unknown } = effect;
  const cut = period.cut === undefined ? undefined : `q.cut.${period.cut}`;
  const figures: readonly (readonly [TextKey, number])[] = [['q.unknown', unknown.total], ['q.different', effect.different.total], ['q.same', effect.same], ...(effect.notLooked > 0 ? [['q.notLooked', effect.notLooked] as const] : []), ['q.requests', effect.requests]];
  return (
    <div className="effect">
      <p>{texts['q.period']}: <time dateTime={period.from}>{timeOf(locale, period.from)}</time> <span aria-hidden="true">–</span><span className="unseen">{texts['q.until']}</span> <time dateTime={period.to}>{timeOf(locale, period.to)}</time></p>
      {cut !== undefined && <p className="note">{texts[Object.hasOwn(texts, cut) ? (cut as TextKey) : 'q.cut.records']}</p>}
      {!effect.forApproval && <p className="note">{texts['q.onlyALook']}</p>}
      <dl className="facts">{figures.map(([label, value]) => <div key={label}><dt>{texts[label]}</dt><dd><strong><bdi>{count(value)}</bdi></strong></dd></div>)}</dl>
      {unknown.total > 0 && (
        <div className="note">
          <p>{texts['q.unknownNote']}</p>
          <ul>
            {REASONS.filter(([name]) => unknown[name] > 0).map(([name, text]) => <li key={name}>{texts[text]}: <bdi>{count(unknown[name])}</bdi></li>)}
            {unknown.fields.length > 0 && <li>{texts['q.notKept']}: {unknown.fields.map((field, index) => <span key={field}>{index > 0 && texts['u.comma']}<code dir="ltr">{field}</code></span>)}</li>}
          </ul>
        </div>
      )}
      <Groups effect={effect} count={count} />
      <Samples effect={effect} />
      <p className="hint">{texts['q.pastOnly']}</p>
    </div>
  );
}

const PATH = '/changes/:id/effect';

/** The effect of the rules in a change, for whoever decides on it. When nobody made it yet, it is made here. */
export function ChangeEffect({ id, state }: { readonly id: string; readonly state: EffectState }): ReactNode {
  const { api, access, ended, say, texts } = useAround();
  const [made, setMade] = useState<Effect | undefined>(state.state === 'made' ? state.effect : undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(undefined);
  const make = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    say(texts['q.making']);
    await api.call('POST', PATH.replace(':id', encodeURIComponent(id)), {}).then((answer) => {
      setMade(effectOf(answer));
      say(texts['q.made']);
    }, (error: unknown) => (say(''), isEnded(error) ? ended() : setProblem(error)));
    setBusy(false);
  };
  return (
    <>
      <h3>{texts['q.effect']}</h3>
      {made && <EffectView effect={made} />}
      {!made && state.state === 'no_history' && <p className="note">{texts['q.noHistory']}</p>}
      {!made && (state.state === 'missing' || state.state === 'not_known') && (
        <div className="note">
          <p>{texts[state.state === 'missing' ? 'q.missing' : 'q.notKnown']}</p>
          {access.may({ method: 'POST', path: PATH }) && <button type="button" aria-disabled={busy} onClick={() => void make()}>{texts['q.make']}</button>}
        </div>
      )}
      {problem !== undefined && <Problem error={problem} />}
    </>
  );
}
