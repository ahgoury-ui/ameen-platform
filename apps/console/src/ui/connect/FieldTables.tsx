/** @jsxRuntime automatic */
import type { ReactNode } from 'react';
import type { FoundField, InputChoice, ResultChoice } from '../../connect.js';
import { useAround } from '../context.js';
import { Check, InLanguages, Pick, TextBox } from './fields.js';
import type { OperationProps } from './Operations.js';

/** A name of the system stays as it is written in a line that runs from right to left. */
const asCode = (name: string): string => `\u2066${name}\u2069`;

function InputRow({ field, input, locales, onChange }: { readonly field: FoundField; readonly input: InputChoice; readonly locales: readonly string[]; onChange(next: InputChoice): void }): ReactNode {
  const { texts } = useAround();
  const uses = [['customer', texts['c.fromSignIn']], ['ask', texts['c.askCustomer']], ['fixed', texts['c.fixed']], ['leave_out', texts['c.leaveOut']]] as const;
  return (
    <li>
      <p><code dir="ltr">{field.pointer}</code> <span className="small">{field.type}{field.required && `${texts['u.comma']}${texts['c.required']}`}</span>{field.description !== '' && <span className="small"> – <bdi>{field.description}</bdi></span>}</p>
      <Pick label={`${texts['c.whereFrom']}: ${asCode(field.name)}`} value={input.use} options={uses} onPick={(use) => onChange({ ...input, use: use as InputChoice['use'] })} />
      {input.use === 'ask' && <InLanguages label={`${texts['c.question']}: ${asCode(field.name)}`} texts={input.prompts} locales={locales} onType={(prompts) => onChange({ ...input, prompts })} />}
      {input.use === 'fixed' && <TextBox label={`${texts['c.fixedValue']}: ${asCode(field.name)}`} plain value={String(input.value ?? '')} onType={(text) => onChange({ ...input, value: field.type === 'boolean' ? text === 'true' : ['integer', 'number'].includes(field.type) && text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : text })} />}
    </li>
  );
}

/** Where each value comes from that the system is sent. */
export function InputsTable({ work, operation, choice, onChange }: OperationProps): ReactNode {
  const { texts } = useAround();
  if (operation.inputs.length === 0) return null;
  return (
    <section aria-label={texts['c.inputs']}>
      <h4>{texts['c.inputs']}</h4>
      <p className="hint">{texts['c.inputsHint']}</p>
      <ul className="fields">
        {operation.inputs.map((field) => ((input) => (input ? <InputRow key={field.pointer} field={field} input={input} locales={work.pack?.locales ?? ['en']} onChange={(next) => onChange({ inputs: { ...choice.inputs, [field.pointer]: next } })} /> : null))(choice.inputs[field.pointer]))}
      </ul>
    </section>
  );
}

function ResultRow({ pointer, field, result, onChange }: { readonly pointer: string; /** What the document says of it, if it names it. */ readonly field: FoundField | undefined; readonly result: ResultChoice; onChange(next: ResultChoice): void }): ReactNode {
  const { texts } = useAround();
  return (
    <li>
      <p><code dir="ltr">{pointer}</code> {field ? <><span className="small">{field.type}</span>{field.description !== '' && <span className="small"> – <bdi>{field.description}</bdi></span>}</> : <span className="small">{texts['c.notDescribed']}</span>}</p>
      <Pick label={`${texts['c.showIt']}: ${asCode(pointer)}`} value={result.use} options={[['show', texts['c.show']], ['mask', texts['c.mask']], ['leave_out', texts['c.leaveOut']]]} onPick={(use) => onChange({ ...result, use: use as ResultChoice['use'] })} />
      {result.use !== 'leave_out' && <TextBox label={`${texts['c.as']}: ${asCode(pointer)}`} value={result.name} onType={(name) => onChange({ ...result, name })} />}
      {result.use !== 'leave_out' && <Check label={`${texts['c.personal']}: ${asCode(pointer)}`} value={result.personal} onSet={(personal) => onChange({ ...result, personal })} />}
    </li>
  );
}

/** What of the answer a customer sees, and under which name. Anything that is not listed here never comes through. */
export function ResultsTable({ operation, choice, onChange }: OperationProps): ReactNode {
  const { texts } = useAround();
  const results = Object.entries(choice.results);
  return (
    <section aria-label={texts['c.results']}>
      <h4>{texts['c.results']}</h4>
      <p className="hint">{texts[results.length === 0 ? 'c.noResults' : 'c.resultsHint']}</p>
      {results.length > 0 && <p className="note">{texts['c.namesOnly']}</p>}
      <ul className="fields">{results.map(([pointer, result]) => <ResultRow key={pointer} pointer={pointer} field={operation.outputs.find((one) => one.pointer === pointer)} result={result} onChange={(next) => onChange({ results: { ...choice.results, [pointer]: next } })} />)}</ul>
    </section>
  );
}
