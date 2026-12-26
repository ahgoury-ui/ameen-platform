/** @jsxRuntime automatic */
import { useState, type ReactNode } from 'react';
import { argumentsOf, linesOf, questionsOf, type ResultChoice, type Texted } from '../../connect.js';
import type { Json, Row } from '../../definition.js';
import { useAround } from '../context.js';
import { Code } from '../parts.js';
import { TextBox } from './fields.js';
import type { OperationProps } from './Operations.js';

/** What a customer would be asked and shown, from what is chosen above and at every press. */
function Sketch({ operation, choice }: Pick<OperationProps, 'operation' | 'choice'>): ReactNode {
  const { texts, locale } = useAround();
  const [questions, lines] = [questionsOf(operation, choice, locale), linesOf(choice)];
  return (
    <div className="sketch">
      <h5>{texts['c.customerAsked']}</h5>
      {questions.length === 0 ? <p>{texts['c.nothingAsked']}</p> : <ol>{questions.map(({ name, prompt }) => <li key={name}><bdi>{prompt || `(${name})`}</bdi></li>)}</ol>}
      {choice.access === 'write' && <p>{texts['c.thenYes']}</p>}
      <h5>{texts['c.customerSees']}</h5>
      {lines.length === 0 ? <p>{texts['c.onlyDone']}</p> : <ul>{lines.map(({ name, from, masked, list }) => <li key={from}><bdi>{name}</bdi>: {texts[masked ? 'c.maskedValue' : 'c.value']}{list && ` (${texts['c.each']})`}</li>)}</ul>}
    </div>
  );
}

/** One read as a customer would get it: with made-up values, or, once the connection is approved, from the system itself. */
export function Preview({ work, operation, choice, onChange }: OperationProps): ReactNode {
  const { texts } = useAround();
  const [typed, setTyped] = useState<Texted>({});
  const [customer, setCustomer] = useState('');
  const [seen, setSeen] = useState<{ readonly from: string; readonly result: Json; readonly found: Readonly<Record<string, ResultChoice>> } | undefined>(undefined);
  const look = async (real: boolean): Promise<void> => {
    const input: Row = { operation: operation.name, arguments: argumentsOf(operation, choice, typed), real, ...(real && customer.trim() !== '' ? { subjectId: customer.trim() } : {}) };
    setSeen(undefined);
    const answer = await work.ask('preview', input);
    if (answer !== undefined) setSeen(answer as unknown as NonNullable<typeof seen>);
  };
  const asked = operation.inputs.flatMap(({ pointer }) => ((input) => (input?.use === 'ask' ? [input.name] : []))(choice.inputs[pointer]));
  const more = Object.keys(seen?.found ?? {}).length;
  return (
    <section aria-label={texts['c.preview']} className="preview">
      <h4>{texts['c.preview']}</h4>
      <Sketch operation={operation} choice={choice} />
      {choice.access === 'read' && work.can('preview') && (
        <>
          {asked.map((name) => <TextBox key={name} label={`${texts['c.tryWith']}: ${name}`} value={typed[name] ?? ''} onType={(text) => setTyped((now) => ({ ...now, [name]: text }))} />)}
          <button type="button" aria-disabled={work.busy} onClick={() => void look(false)}>{texts['c.lookSample']}</button>
          {work.looked.connectionApproved ? (
            <div className="about">
              <p className="hint recorded">{texts['c.realHint']}</p>
              {!choice.open && <TextBox label={texts['c.subject']} hint={texts['c.subjectHint']} plain value={customer} onType={setCustomer} />}
              <button type="button" aria-disabled={work.busy} onClick={() => void look(true)}>{texts['c.lookReal']}</button>
            </div>
          ) : <p className="hint">{texts['c.realNeeds']}</p>}
        </>
      )}
      <div role="status">
        {seen && <><p><strong>{texts[seen.from === 'system' ? 'c.fromSystem' : 'c.fromSample']}</strong></p><Code value={seen.result} label={texts['c.preview']} /></>}
        {seen && more > 0 && <p>{texts['c.moreFields']}: {more} <button type="button" onClick={() => { onChange({ results: { ...choice.results, ...seen.found } }); setSeen({ ...seen, found: {} }); }}>{texts['c.addFields']}</button></p>}
      </div>
    </section>
  );
}
