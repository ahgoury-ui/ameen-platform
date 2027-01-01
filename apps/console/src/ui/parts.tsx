/** @jsxRuntime automatic */
import { useId, type ReactNode } from 'react';
import type { Column, Json, Row } from '../definition.js';
import { at } from '../definition.js';
import { isCode, shown } from '../values.js';
import { useAround, wordsOf } from './context.js';

const LONG = 90;
/** For what is written in English in a page of another language: it is read out and set as English. */
const ENGLISH = { lang: 'en', dir: 'ltr' } as const;
export const English = ({ children }: { readonly children: ReactNode }): ReactNode => <span {...ENGLISH}>{children}</span>;

/** JSON is written from left to right in every language. It can be reached with the keyboard, since it may scroll. */
export function Code({ value, label, english = false }: { readonly value: Json; readonly label: string; readonly english?: boolean }): ReactNode {
  return <pre {...(english ? ENGLISH : { dir: 'auto' })} tabIndex={0} role="region" aria-label={label}>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>;
}

export function Value({ row, column, whole = false }: { readonly row: Row; readonly column: Column; /** All of it at once, where something is decided on it. */ readonly whole?: boolean }): ReactNode {
  const { texts, locale } = useAround();
  const raw = at(row, column.path);
  const text = shown(raw, column.show ?? 'text', locale, texts);
  if (text === undefined) return <span className="none"><span aria-hidden="true">–</span><span className="unseen">{texts['u.none']}</span></span>;
  const english = column.show === 'english';
  // Words for a reader are no less words for being many.
  if (whole && column.show === 'title') return <bdi>{text}</bdi>;
  if (text.length > LONG && raw !== undefined) return <details open={whole}><summary {...(english ? ENGLISH : { dir: 'auto' })}>{isCode(raw, column.show ?? 'text') ? <code dir="ltr">{text.slice(0, LONG)}…</code> : `${text.slice(0, LONG)}…`}</summary><Code value={raw} label={texts[column.label]} english={english} /></details>;
  if (english) return <English>{text}</English>;
  if (column.show === 'code') return <code dir="ltr">{text}</code>;
  if (column.show === 'state' || column.show === 'stage') return <span className={`state state-${typeof raw === 'string' && /^[a-z_]+$/.test(raw) ? raw : 'other'}`}>{text}</span>;
  if (column.show === 'time' && typeof raw === 'string') return <time dateTime={raw}>{text}</time>;
  // The number says what the bar shows, so the bar is for the eye alone.
  if (column.show === 'share' && typeof raw === 'number') return <span className={raw > 1 ? 'share over' : 'share'}><meter aria-hidden="true" min={0} max={1} value={Math.min(1, Math.max(0, raw))} /><bdi>{text}</bdi></span>;
  return <bdi>{text}</bdi>;
}

export function Problem({ error }: { readonly error: unknown }): ReactNode {
  const { texts } = useAround();
  const { text, detail, requestId } = wordsOf(error, texts);
  return (
    <div className="problem" role="alert">
      <p>{text}</p>
      {detail !== undefined && <p dir="ltr" lang="en">{detail}</p>}
      {requestId !== undefined && <p className="small">{texts['e.number_of']}: <code dir="ltr">{requestId}</code></p>}
    </div>
  );
}

export function Panel({ title, hint, children, tools }: { readonly title: string; readonly hint?: string | undefined; readonly children: ReactNode; readonly tools?: ReactNode }): ReactNode {
  const id = useId();
  return (
    <section className="panel" aria-labelledby={id}>
      <div className="panel-head"><h2 id={id}>{title}</h2>{tools}</div>
      {hint !== undefined && <p className="hint">{hint}</p>}
      {children}
    </section>
  );
}
