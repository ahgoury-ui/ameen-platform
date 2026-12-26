/** @jsxRuntime automatic */
import { useId, type ReactNode } from 'react';
import type { Field } from '../definition.js';
import type { TextKey } from '../texts/en.js';
import { stateOf } from '../values.js';
import { useAround } from './context.js';

/** As much as the API takes. */
const MAX_FILE = 6 * 1024 * 1024;

const MAX_BYTES = 4 * 1024 * 1024;

function base64Of(bytes: Uint8Array): string {
  const parts: string[] = [];
  // So many at once as a call takes, and a number that leaves nothing over.
  for (let from = 0; from < bytes.length; from += 24_576) parts.push(btoa(String.fromCharCode(...bytes.subarray(from, from + 24_576))));
  return parts.join('');
}

/** A document with its name, as the form keeps it: the bytes of a PDF or an Office file, and of everything else the text. What is neither is none. */
export async function documentOf(file: Pick<File, 'name' | 'arrayBuffer'>): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.(?:pdf|docx|xlsx|pptx)$/i.test(file.name)) return bytes.length === 0 || bytes.length > MAX_BYTES ? '' : JSON.stringify({ name: file.name, data: base64Of(bytes) });
  const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return content.includes('\0') ? '' : JSON.stringify({ name: file.name, content });
}

export interface FieldInputProps {
  readonly field: Field;
  readonly typed: string;
  readonly mistake: TextKey | undefined;
  onType(value: string): void;
}

/** What every kind of input is told about itself. */
interface Common {
  readonly id: string;
  readonly name: string;
  readonly 'aria-describedby': string | undefined;
  readonly 'aria-invalid': boolean | undefined;
  readonly 'aria-required': boolean | undefined;
}

function Input({ field, typed, onType, common }: Omit<FieldInputProps, 'mistake'> & { readonly common: Common }): ReactNode {
  const { texts } = useAround();
  switch (field.kind) {
    case 'flag':
      return <input {...common} type="checkbox" checked={typed === 'true'} onChange={(event) => onType(String(event.target.checked))} />;
    case 'choice':
      return (
        <select {...common} value={typed} onChange={(event) => onType(event.target.value)}>
          <option value="">{field.optional ? texts['u.all'] : texts['u.choose']}</option>
          {(field.choices ?? []).map((choice) => <option key={choice} value={choice}>{stateOf(texts, choice)}</option>)}
        </select>
      );
    case 'json':
      return <textarea {...common} className="code" dir="ltr" rows={10} spellCheck={false} value={typed} onChange={(event) => onType(event.target.value)} />;
    case 'long':
    case 'lines':
      return <textarea {...common} dir="auto" rows={3} value={typed} onChange={(event) => onType(event.target.value)} />;
    case 'file':
    case 'document':
      return (
        <input
          {...common} type="file" accept={field.kind === 'file' ? 'application/json,.json' : '.pdf,.docx,.xlsx,.pptx,.txt,.md,.markdown,.html,.htm,.json,.csv'}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file || file.size > MAX_FILE) return onType('');
            void (field.kind === 'file' ? file.text() : documentOf(file)).then(onType, () => onType(''));
          }}
        />
      );
    default:
      return <input {...common} type="text" dir="auto" inputMode={field.kind === 'number' ? 'numeric' : 'text'} autoComplete="off" value={typed} onChange={(event) => onType(event.target.value)} />;
  }
}

/** A label, what one should know, the input, and what is wrong with it: tied together, so that a screen reader says all of it. */
export function FieldInput({ field, typed, mistake, onType }: FieldInputProps): ReactNode {
  const { texts } = useAround();
  const id = useId();
  const hint = field.hint === undefined ? (field.kind === 'lines' ? texts['u.oneLine'] : undefined) : texts[field.hint];
  const describedBy = [hint === undefined ? '' : `${id}-hint`, mistake === undefined ? '' : `${id}-mistake`].filter((part) => part !== '').join(' ');
  const common: Common = { id, name: field.name, 'aria-describedby': describedBy === '' ? undefined : describedBy, 'aria-invalid': mistake === undefined ? undefined : true, 'aria-required': field.optional || field.kind === 'flag' ? undefined : true };
  const wrong = mistake === undefined ? undefined : field.kind === 'file' ? texts['e.file'] : field.kind === 'document' ? texts['e.document'] : texts[mistake];
  return (
    <div className={`field field-${field.kind}`}>
      <label htmlFor={id}>{texts[field.label]}{field.optional && <span className="small"> ({texts['u.optional']})</span>}</label>
      {hint !== undefined && <p className="hint" id={`${id}-hint`}>{hint}</p>}
      <Input field={field} typed={typed} onType={onType} common={common} />
      {wrong !== undefined && <p className="mistake" id={`${id}-mistake`}>{wrong}</p>}
    </div>
  );
}
