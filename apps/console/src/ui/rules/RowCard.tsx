/** @jsxRuntime automatic */
import { useEffect, useState, type ReactNode } from 'react';
import type { Issue } from '../../rules.js';
import { English } from '../parts.js';
import { useAround } from '../context.js';

/** What the server found wrong, in its own English words, with the place it is about. */
export function Issues({ issues }: { readonly issues: readonly Issue[] }): ReactNode {
  const { texts } = useAround();
  if (issues.length === 0) return null;
  return (
    <div className="problem">
      <p>{texts['r.wrong']}</p>
      <ul>{issues.map(({ path, message }, index) => <li key={index}>{path !== '' && <code dir="ltr">{path}</code>} <English>{message}</English></li>)}</ul>
    </div>
  );
}

export interface CardProps {
  readonly number: number;
  readonly of: number;
  /** How it is called where only a name is heard. */
  readonly name: string;
  readonly line: string;
  readonly outcome: string;
  readonly issues: readonly Issue[];
  readonly fresh: boolean;
  onMove(by: -1 | 1): void;
  onRemove(): void;
  readonly children: ReactNode;
}

/** One rule or limit: a line that says what it does, and behind it everything that can be changed. */
export function RowCard({ number, of, name, line, outcome, issues, fresh, onMove, onRemove, children }: CardProps): ReactNode {
  const { texts } = useAround();
  const [opened, setOpened] = useState(fresh);
  const wrong = issues.length > 0;
  // What is wrong is not hidden behind a press.
  useEffect(() => (wrong ? setOpened(true) : undefined), [wrong]);
  const move = (by: -1 | 1, able: boolean): void => (able ? onMove(by) : undefined);
  return (
    <details className="operation rule" open={opened} onToggle={(event) => setOpened(event.currentTarget.open)}>
      <summary>
        <bdi>{number}.</bdi> <strong><code dir="ltr">{name === '' ? '…' : name}</code></strong> <span className="state">{outcome}</span>{wrong && <> <span className="state state-failed">{texts['r.wrongHere']}: <bdi>{issues.length}</bdi></span></>} <code dir="ltr" className="line">{line}</code>
      </summary>
      {opened && (
        <>
          <Issues issues={issues} />
          <div className="row-actions">
            <button type="button" aria-label={`${texts['r.earlier']}: ${name || number}`} aria-disabled={number === 1} onClick={() => move(-1, number > 1)}>{texts['r.earlier']}</button>
            <button type="button" aria-label={`${texts['r.later']}: ${name || number}`} aria-disabled={number === of} onClick={() => move(1, number < of)}>{texts['r.later']}</button>
            <button type="button" className="grave" aria-label={`${texts['r.remove']}: ${name || number}`} onClick={onRemove}>{texts['r.remove']}</button>
          </div>
          {children}
        </>
      )}
    </details>
  );
}
