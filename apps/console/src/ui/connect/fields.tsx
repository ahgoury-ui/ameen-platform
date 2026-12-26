/** @jsxRuntime automatic */
import { useId, type ReactNode } from 'react';
import { useAround } from '../context.js';
import type { Texted } from '../../connect.js';
import { withText } from '../../connect.js';

interface Common {
  readonly label: string;
  readonly hint?: string;
  /** What is wrong with it. */
  readonly mistake?: string | undefined;
}

/** A label with its input, what one should know and what is wrong tied to it, as in every form of the console. */
function Labelled({ label, hint, mistake, kind, children }: Common & { readonly kind: string; children(common: { readonly id: string; readonly 'aria-describedby': string | undefined; readonly 'aria-invalid': boolean | undefined }): ReactNode }): ReactNode {
  const id = useId();
  const describedBy = [hint === undefined ? '' : `${id}-hint`, mistake === undefined ? '' : `${id}-mistake`].filter((part) => part !== '').join(' ');
  return (
    <div className={`field field-${kind}`}>
      <label htmlFor={id}>{label}</label>
      {hint !== undefined && <p className="hint" id={`${id}-hint`}>{hint}</p>}
      {children({ id, 'aria-describedby': describedBy === '' ? undefined : describedBy, 'aria-invalid': mistake === undefined ? undefined : true })}
      {mistake !== undefined && <p className="mistake" id={`${id}-mistake`}>{mistake}</p>}
    </div>
  );
}

export function TextBox({ value, onType, long = false, plain = false, ...about }: Common & { readonly value: string; /** More than one line. */ readonly long?: boolean; /** An address or a name of a system: from left to right in every language. */ readonly plain?: boolean; onType(value: string): void }): ReactNode {
  const dir = plain ? 'ltr' : 'auto';
  return <Labelled {...about} kind={long ? 'long' : 'text'}>{(common) => (long ? <textarea {...common} dir={dir} rows={3} value={value} onChange={(event) => onType(event.target.value)} /> : <input {...common} type="text" dir={dir} autoComplete="off" spellCheck={!plain} value={value} onChange={(event) => onType(event.target.value)} />)}</Labelled>;
}

export function Pick({ value, options, onPick, ...about }: Common & { readonly value: string; readonly options: readonly (readonly [value: string, word: string])[]; onPick(value: string): void }): ReactNode {
  return <Labelled {...about} kind="choice">{(common) => <select {...common} value={value} onChange={(event) => onPick(event.target.value)}>{options.map(([one, word]) => <option key={one} value={one}>{word}</option>)}</select>}</Labelled>;
}

export function Check({ value, onSet, ...about }: Common & { readonly value: boolean; onSet(value: boolean): void }): ReactNode {
  return <Labelled {...about} kind="flag">{(common) => <input {...common} type="checkbox" checked={value} onChange={(event) => onSet(event.target.checked)} />}</Labelled>;
}

/** The same text in each language of the pack. */
export function InLanguages({ label, texts, locales, long, hint, mistake, onType }: Common & { readonly texts: Texted; readonly locales: readonly string[]; readonly long?: boolean; onType(texts: Texted): void }): ReactNode {
  const { locale: own } = useAround();
  const names = new Intl.DisplayNames([own], { type: 'language', fallback: 'code' });
  return locales.map((locale, index) => <TextBox key={locale} label={`${label} (${names.of(locale) ?? locale})`} long={long ?? false} value={texts[locale] ?? ''} {...(hint === undefined || index > 0 ? {} : { hint })} mistake={index === 0 ? mistake : undefined} onType={(text) => onType(withText(texts, locale, text))} />);
}
