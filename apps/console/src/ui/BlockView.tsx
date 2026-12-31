/** @jsxRuntime automatic */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { at, type Action, type Block, type FactsBlock, type Json, type ListBlock, type Row } from '../definition.js';
import type { Typed } from '../form.js';
import { isEnded, useAround } from './context.js';
import { WizardView } from './connect/WizardView.js';
import { RulesView } from './rules/RulesView.js';
import { shown } from '../values.js';
import type { Texts } from '../texts/en.js';
import { FieldInput } from './FieldInput.js';
import { Panel, Problem, Value } from './parts.js';

export type Loaded = { readonly at: 'loading' } | { readonly at: 'ready'; readonly answer: Json; /** What is shown is from before, and is being read again. */ readonly stale?: boolean } | { readonly at: 'failed'; readonly problem: unknown };
/** What was typed above the list, and which page of it is shown. */
export interface Asked {
  readonly typed: Typed;
  readonly from?: string | number;
}
export type Choose = (action: Action, row?: Row) => void;

/** How a row is called for whoever hears only the name of its button. */
function nameOf(row: Row, { columns: [first] }: ListBlock, locale: string, texts: Texts): string {
  const value = at(row, first?.path ?? '') ?? row['id'] ?? '';
  return first?.show === 'title' ? (shown(value, 'title', locale, texts) ?? '') : String(value);
}

/** More than these are behind one more press, so that a row stays a row. */
const AT_ONCE = 3;

function RowActions({ row, block, onChoose }: { readonly row: Row; readonly block: ListBlock; readonly onChoose: Choose | undefined }): ReactNode {
  const { texts, locale } = useAround();
  const name = nameOf(row, block, locale, texts);
  const buttons = (block.rowActions ?? []).filter(({ when, inside }) => inside !== true && (when === undefined || when(row))).map((action) => (
    <button key={action.id} type="button" className={action.grave ? 'grave' : undefined} aria-label={`${texts[action.title]}: ${name}`} aria-disabled={onChoose === undefined} onClick={() => onChoose?.(action, row)}>{texts[action.title]}</button>
  ));
  const all = <div className="row-actions">{buttons}</div>;
  return <td>{buttons.length > AT_ONCE ? <details><summary aria-label={`${texts['u.actionsFor']}: ${name}`}>{texts['u.actionsFor']}</summary>{all}</details> : all}</td>;
}

function Table({ block, rows, onChoose }: { readonly block: ListBlock; readonly rows: readonly Json[]; readonly onChoose: Choose | undefined }): ReactNode {
  const { texts } = useAround();
  const acts = (block.rowActions ?? []).some(({ inside }) => inside !== true);
  return (
    <div className="table" tabIndex={0} role="region" aria-label={texts[block.title]}>
      <table>
        <caption className="unseen">{texts[block.title]}</caption>
        <thead><tr>{block.columns.map(({ label, path }) => <th key={path} scope="col">{texts[label]}</th>)}{acts && <th scope="col">{texts['u.actionsFor']}</th>}</tr></thead>
        <tbody>
          {rows.map((item, index) => {
            // A list of names has rows of one value each.
            const row: Row = typeof item === 'object' && item !== null && !Array.isArray(item) ? (item as Row) : { value: item };
            return (
              <tr key={String(row['id'] ?? row['turnId'] ?? row['sequence'] ?? index)}>
                {block.columns.map((column, place) => (place === 0 ? <th key={column.path} scope="row"><Value row={row} column={column} /></th> : <td key={column.path}><Value row={row} column={column} /></td>))}
                {acts && <RowActions row={row} block={block} onChoose={onChoose} />}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ListView({ block, answer, asked, onAsk, onChoose }: { readonly block: ListBlock; readonly answer: Json; readonly asked: Asked; onAsk(asked: Asked): void; /** Not given while what is shown is from before. */ readonly onChoose: Choose | undefined }): ReactNode {
  const { texts } = useAround();
  const rows = (at(answer, block.items ?? 'items') ?? []) as readonly Json[];
  const next = block.next === undefined ? undefined : at(answer, block.next.from);
  const further = typeof next === 'string' || typeof next === 'number';
  return (
    <>
      {rows.length === 0 ? <p>{texts[further ? 'u.emptyPage' : 'u.empty']}</p> : <Table block={block} rows={rows} onChoose={onChoose} />}
      <div className="buttons">
        {asked.from !== undefined && <button type="button" onClick={() => onAsk({ typed: asked.typed })}>{texts['u.firstPage']}</button>}
        {further && <button type="button" onClick={() => onAsk({ typed: asked.typed, from: next })}>{texts['u.nextPage']}</button>}
      </div>
    </>
  );
}

export function FactsView({ block, answer }: { readonly block: FactsBlock; readonly answer: Json }): ReactNode {
  const { texts } = useAround();
  return <dl className="facts">{block.facts.map((fact) => <div key={fact.path}><dt>{texts[fact.label]}</dt><dd><Value row={answer as Row} column={fact} /></dd></div>)}</dl>;
}

function Filters({ block, asked, onAsk }: { readonly block: ListBlock; readonly asked: Asked; onAsk(asked: Asked): void }): ReactNode {
  const { texts } = useAround();
  const [typed, setTyped] = useState<Typed>(asked.typed);
  if ((block.filters ?? []).length === 0) return null;
  return (
    <form className="filters" onSubmit={(event) => { event.preventDefault(); onAsk({ typed }); }}>
      {(block.filters ?? []).map((field) => <FieldInput key={field.name} field={field} typed={typed[field.name] ?? field.start ?? ''} mistake={undefined} onType={(value) => setTyped((now) => ({ ...now, [field.name]: value }))} />)}
      <button type="submit">{texts['u.search']}</button>
    </form>
  );
}

/** What a block asks the API for. */
export function inputOf(block: Block, { typed, from }: Asked): Row {
  if (block.kind !== 'list') return {};
  const given = Object.entries(typed).map(([name, value]) => [name, value.trim()] as const).filter(([, value]) => value !== '');
  return { ...block.fixed, ...Object.fromEntries(given), ...(from === undefined || block.next === undefined ? {} : { [block.next.as]: from }) };
}

function useBlock(block: Block, asked: Asked, round: number): Loaded {
  const { api, ended } = useAround();
  // With what it is the answer to: as soon as something else is asked, it is from before.
  const [{ loaded, to }, setLoaded] = useState<{ readonly loaded: Loaded; readonly to?: readonly unknown[] }>({ loaded: { at: 'loading' } });
  // An answer to an earlier question that comes late is not shown.
  const latest = useRef(0);
  useEffect(() => {
    if (block.kind === 'ask') return;
    const own = (latest.current += 1);
    const answered = (next: Loaded): void => (own === latest.current ? setLoaded({ loaded: next, to: [block, asked, round] }) : undefined);
    api.call(block.read.method, block.read.path, inputOf(block, asked)).then((answer) => answered({ at: 'ready', answer }), (problem: unknown) => (isEnded(problem) ? ended() : answered({ at: 'failed', problem })));
    return () => void (latest.current += 1);
  }, [block, asked, round]);
  const current = to !== undefined && [block, asked, round].every((one, index) => one === to[index]);
  return current || loaded.at === 'loading' ? loaded : loaded.at === 'ready' ? { ...loaded, stale: true } : { at: 'loading' };
}

/** One block without anything that loads: what is seen follows from what is given. */
export function BlockBody({ block, loaded, asked, onAsk, onChoose }: { readonly block: Block; readonly loaded: Loaded; readonly asked: Asked; onAsk(asked: Asked): void; readonly onChoose: Choose }): ReactNode {
  const { texts, access } = useAround();
  const answer = loaded.at === 'ready' ? loaded.answer : undefined;
  const own = typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? (answer as Row) : undefined;
  const stale = loaded.at === 'ready' && loaded.stale === true;
  // What can be done with facts begins with them: before they are there, or when they could not be read, a form would be empty and what it sends too.
  const usable = block.kind !== 'facts' || (own !== undefined && !stale);
  const actions = (block.actions ?? []).filter(({ when, early }) => when === undefined || (own === undefined ? early === true : when(own)));
  const tools = block.kind === 'wizard' || block.kind === 'rules' || actions.length === 0 || (block.kind === 'facts' && own === undefined) ? undefined : (
    <div className="tools">{actions.map((action) => <button key={action.id} type="button" className={action.grave ? 'grave' : undefined} aria-disabled={!usable} onClick={() => (usable ? onChoose(action, block.kind === 'facts' ? own : undefined) : undefined)}>{texts[action.title]}</button>)}</div>
  );
  return (
    <Panel title={texts[block.title]} hint={block.hint === undefined ? undefined : texts[block.hint]} tools={tools}>
      {block.kind !== 'ask' && access.isRecorded(block.read) && <p className="hint recorded">{texts['u.recorded']}</p>}
      {block.kind === 'list' && <Filters block={block} asked={asked} onAsk={onAsk} />}
      {block.kind !== 'ask' && (loaded.at === 'loading' || (stale && block.kind !== 'wizard' && block.kind !== 'rules')) && <p>{texts['u.loading']}</p>}
      {loaded.at === 'failed' && <Problem error={loaded.problem} />}
      {answer !== undefined && block.kind === 'list' && <ListView block={block} answer={answer} asked={asked} onAsk={onAsk} onChoose={stale ? undefined : onChoose} />}
      {answer !== undefined && block.kind === 'facts' && <FactsView block={block} answer={answer} />}
      {answer !== undefined && block.kind === 'rules' && <RulesView block={block} answer={answer} />}
      {answer !== undefined && block.kind === 'wizard' && <WizardView block={block} answer={answer} onAgain={() => onAsk({ typed: {} })} />}
    </Panel>
  );
}

const FRESH: Asked = { typed: {} };

export function BlockView({ block, round, onChoose }: { readonly block: Block; readonly round: number; readonly onChoose: Choose }): ReactNode {
  const [asked, setAsked] = useState<Asked>(FRESH);
  const loaded = useBlock(block, asked, round);
  return <BlockBody block={block} loaded={loaded} asked={asked} onAsk={useCallback((next: Asked) => setAsked(next), [])} onChoose={onChoose} />;
}
