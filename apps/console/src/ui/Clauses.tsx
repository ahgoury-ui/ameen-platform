/** @jsxRuntime automatic */
/** A law or standard clause by clause, beside what the platform does. Its gaps come first: whoever looks for them must not have to count rows. */
import type { ReactNode } from 'react';
import { at, type Json, type Row } from '../definition.js';
import { shown, stateOf } from '../values.js';
import { useAround } from './context.js';

const rowsAt = (answer: Json, path: string): readonly Row[] => ((value) => (Array.isArray(value) ? (value as readonly Row[]) : []))(at(answer, path));
const listAt = (row: Row, name: string): readonly string[] => (Array.isArray(row[name]) ? (row[name] as readonly Json[]).map(String) : []);
const textAt = (row: Json, path: string): string | undefined => ((value) => (typeof value === 'string' && value !== '' ? value : undefined))(at(row, path));

/** The table is written in English, whatever the language of the console. */
const English = ({ children }: { readonly children: ReactNode }): ReactNode => <span lang="en" dir="ltr">{children}</span>;

function Clause({ row, titles }: { readonly row: Row; readonly titles: ReadonlyMap<string, string> }): ReactNode {
  const { texts } = useAround();
  const [part, from, note, mark] = ['part', 'appliesFrom', 'note', 'mark'].map((name) => textAt(row, name));
  return (
    <tr>
      <th scope="row"><English>{part !== undefined && <>{part}: </>}{textAt(row, 'ref')}</English></th>
      <td><English>{textAt(row, 'subject')}</English>{from !== undefined && <p className="small">{texts['u.appliesFrom']}: <English>{from}</English></p>}{note !== undefined && <p className="small"><English>{note}</English></p>}</td>
      <td>{listAt(row, 'fit').map((fit) => <p key={fit}><span className={`state state-${fit === 'not_met' ? 'failed' : 'other'}`}>{stateOf(texts, `fit_${fit}`)}</span></p>)}</td>
      <td>{listAt(row, 'controls').map((id) => <p key={id} className="small"><English>{titles.get(id) ?? id}</English></p>)}</td>
      <td>{mark !== undefined && stateOf(texts, `mark_${mark}`)}</td>
    </tr>
  );
}

function Table({ title, rows, titles }: { readonly title: string; readonly rows: readonly Row[]; readonly titles: ReadonlyMap<string, string> }): ReactNode {
  const { texts } = useAround();
  return (
    <div className="table" tabIndex={0} role="region" aria-label={title}>
      <table>
        <thead><tr>{(['l.clause', 'l.about', 'l.whose', 'l.byWhat', 'l.confirmed'] as const).map((label) => <th key={label} scope="col">{texts[label]}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <Clause key={index} row={row} titles={titles} />)}</tbody>
      </table>
    </div>
  );
}

export function Clauses({ answer }: { readonly answer: Json }): ReactNode {
  const { texts, locale } = useAround();
  const rows = rowsAt(answer, 'framework.rows');
  const titles = new Map(rowsAt(answer, 'controls').map((control) => [String(control['id']), String(control['title'])]));
  const gaps = rows.filter((row) => listAt(row, 'fit').includes('not_met'));
  const sources = Object.values((at(answer, 'framework.sources') ?? {}) as Row) as readonly Row[];
  return (
    <div className="clauses">
      <p><strong><English>{textAt(answer, 'framework.name')}</English></strong></p>
      <p className="note"><English>{textAt(answer, 'framework.note')}</English></p>
      <h3>{texts['u.gapsFirst']} ({new Intl.NumberFormat(locale).format(gaps.length)})</h3>
      {gaps.length === 0 ? <p>{texts['u.noGaps']}</p> : <Table title={texts['u.gapsFirst']} rows={gaps} titles={titles} />}
      <h3>{texts['u.allClauses']} ({new Intl.NumberFormat(locale).format(rows.length)})</h3>
      <Table title={texts['u.allClauses']} rows={rows} titles={titles} />
      <h3>{texts['u.sources']}</h3>
      <ul>{sources.map((source, index) => <li key={index}><English>{textAt(source, 'title')}</English>{texts['u.comma']}{texts['u.opened']} {shown(source['opened'], 'day', locale, texts)}<br /><code dir="ltr">{textAt(source, 'url')}</code></li>)}</ul>
    </div>
  );
}
