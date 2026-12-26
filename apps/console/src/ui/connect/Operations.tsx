/** @jsxRuntime automatic */
import { useState, type ReactNode } from 'react';
import { changed, inOrder, under, wordFor, type Choice, type Operation } from '../../connect.js';
import { useAround } from '../context.js';
import { Check, InLanguages, Pick, TextBox } from './fields.js';
import { InputsTable, ResultsTable } from './FieldTables.js';
import { Preview } from './Preview.js';
import type { Work } from './work.js';

export interface OperationProps {
  readonly work: Work;
  readonly operation: Operation;
  readonly choice: Choice;
  onChange(change: Partial<Choice>): void;
}

const RISKS = ['low', 'medium', 'high', 'critical'] as const;

/** What the document says about itself: words of somebody else, for a person to read, and marked as that. */
function Said({ operation }: { readonly operation: Operation }): ReactNode {
  const { texts } = useAround();
  const { title, description, notes, leftOut } = operation;
  return (
    <div className="about">
      <p className="small">{texts['c.documentSays']}</p>
      <p dir="auto"><bdi>{title || operation.name}</bdi>{description !== '' && <>: <bdi>{description}</bdi></>}</p>
      {notes.length > 0 && <ul>{notes.map((note) => <li key={note}>{wordFor(texts, 'n', note)}</li>)}</ul>}
      {leftOut.length > 0 && <details><summary>{texts['c.leftOut']}: {leftOut.length}</summary><ul>{leftOut.map(({ pointer, reason }) => <li key={pointer}><code dir="ltr">{pointer}</code>: {wordFor(texts, 'k', reason)}</li>)}</ul></details>}
    </div>
  );
}

/** What it does, how dangerous that is, and who among the agents does it. */
function Nature({ work, operation, choice, onChange }: OperationProps): ReactNode {
  const { texts } = useAround();
  const agents = work.pack?.agents ?? [];
  const places = agents.filter(({ changes }) => changes || choice.access === 'read').flatMap(({ id, subAgents }) => subAgents.map((sub) => [`${id}/${sub.id}`, `${id} / ${sub.id}`] as const));
  const place = `${choice.agent}/${choice.subAgent}`;
  return (
    <>
      <Pick label={texts['c.does']} hint={texts['c.doesHint']} value={choice.access} options={[['read', texts['c.onlyReads']], ['write', texts['c.changesSomething']]]} onPick={(access) => onChange({ access: access as Choice['access'], ...(access === 'write' && choice.risk === 'low' ? { risk: 'medium', open: false } : {}) })} />
      <Pick label={texts['c.risk']} value={choice.risk} options={RISKS.filter((risk) => choice.access === 'read' || risk !== 'low').map((risk) => [risk, texts[`v.${risk}`]])} onPick={(risk) => onChange({ risk })} />
      {choice.access === 'write' && <p className="note">{texts['c.alwaysConfirmed']}</p>}
      {choice.access === 'read' && <Check label={texts['c.forAnybody']} hint={texts['c.forAnybodyHint']} value={choice.open} onSet={(open) => onChange({ open })} />}
      <Pick label={texts['c.agent']} value={place} options={[...(places.some(([one]) => one === place) ? [] : [[place, texts['u.choose']] as const]), ...places]} onPick={(next) => ((parts) => onChange({ agent: parts[0] ?? '', subAgent: parts[1] ?? '' }))(next.split('/'))} />
      {operation.access !== 'read' && choice.access === 'read' && <p className="note" role="status">{texts['c.youSayItReads']}</p>}
    </>
  );
}

function OperationForm(props: OperationProps): ReactNode {
  const { texts } = useAround();
  const { work, operation, choice, onChange } = props;
  const locales = work.pack?.locales ?? ['en'];
  const open = work.dirty ? [] : work.looked.problems.filter((problem) => problem.operation === operation.name);
  return (
    <>
      {open.length > 0 && <div className="note"><p>{texts['c.stillOpen']}</p><ul>{open.map(({ code, field }, index) => <li key={index}>{wordFor(texts, 'p', code)}{field !== undefined && <> <code dir="ltr">{field}</code></>}</li>)}</ul></div>}
      <InLanguages label={texts['c.actionTitle']} hint={texts['c.actionTitleHint']} texts={choice.titles} locales={locales} onType={(titles) => onChange({ titles })} />
      <TextBox label={texts['c.actionName']} hint={texts['c.actionNameHint']} plain value={choice.action} onType={(action) => onChange({ action })} />
      <TextBox label={texts['c.phrases']} hint={texts['c.phrasesHint']} long value={choice.phrases.join('\n')} onType={(text) => onChange({ phrases: text === '' ? [] : text.split('\n') })} />
      <Nature {...props} />
      <InputsTable {...props} />
      <ResultsTable {...props} />
      <Preview {...props} />
      <Check label={texts['c.reviewed']} hint={texts['c.reviewedHint']} value={choice.reviewed} onSet={(reviewed) => onChange({ reviewed })} />
    </>
  );
}

function OperationCard({ work, operation, choice }: Omit<OperationProps, 'onChange'>): ReactNode {
  const { texts } = useAround();
  const [opened, setOpened] = useState(choice.use);
  const onChange = (change: Partial<Choice>): void => work.edit(changed(work.content, operation.name, change));
  return (
    <details className="operation" open={opened} onToggle={(event) => setOpened(event.currentTarget.open)}>
      <summary>
        <strong><bdi>{operation.name}</bdi></strong> {operation.rest && <code dir="ltr">{operation.rest.method} {operation.rest.path}</code>}{' '}
        <span className={`state state-${choice.use ? (choice.reviewed ? 'active' : 'pending') : 'other'}`}>{texts[choice.use ? (choice.reviewed ? 'c.used' : 'c.toReview') : 'c.notUsed']}</span>
      </summary>
      {opened && (
        <fieldset disabled={!work.can('save')}>
          <legend className="unseen">{operation.name}</legend>
          <Said operation={operation} />
          <Check label={`${texts['c.use']}: ${operation.name}`} value={choice.use} onSet={(use) => onChange({ use })} />
          {choice.use && <OperationForm work={work} operation={operation} choice={choice} onChange={onChange} />}
        </fieldset>
      )}
    </details>
  );
}

/** Everything the system can do, none of it used until somebody says so and has looked at every field. */
export function Operations({ work }: { readonly work: Work }): ReactNode {
  const { texts } = useAround();
  const [wanted, setWanted] = useState('');
  const { source } = work.looked.draft;
  if (!source) return <p>{texts['c.nothingRead']}</p>;
  const words = wanted.trim().toLowerCase();
  // In the order of the draft as it was opened or kept: a card does not move away under whoever works on it.
  const shown = inOrder(source.operations, work.looked.draft.choices).filter(({ name, title }) => words === '' || `${name} ${title}`.toLowerCase().includes(words));
  return (
    <>
      <p className="hint">{texts['c.operationsHint']}</p>
      {source.operations.length > 8 && <TextBox label={texts['u.search']} value={wanted} onType={setWanted} />}
      {shown.map((operation) => ((choice) => (choice ? <OperationCard key={operation.name} work={work} operation={operation} choice={choice} /> : null))(under(work.content.choices, operation.name)))}
      {shown.length === 0 && <p>{texts['u.empty']}</p>}
    </>
  );
}
