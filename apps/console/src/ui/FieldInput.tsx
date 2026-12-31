/** @jsxRuntime automatic */
import { useId, useState, type ReactNode } from 'react';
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
  if (/\.(?:pdf|docx|xlsx|pptx|png|jpe?g)$/i.test(file.name)) return bytes.length === 0 || bytes.length > MAX_BYTES ? '' : JSON.stringify({ name: file.name, data: base64Of(bytes) });
  const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return content.includes('\0') ? '' : JSON.stringify({ name: file.name, content });
}

/** What is wrong with a file that is not taken, and what to do about it. `undefined`: nothing that its name or size say. */
export function troubleWith({ name, size }: Pick<File, 'name' | 'size'>, pictures = false): TextKey | undefined {
  if (pictures && /\.(?:gif|tiff?|bmp|webp|heic|svg)$/i.test(name)) return 'e.filePictureOther';
  if (pictures && /\.(?:png|jpe?g)$/i.test(name)) return size === 0 ? 'e.fileEmpty' : size > MAX_BYTES ? 'e.fileLarge' : undefined;
  if (/\.(?:docm|dotm|xlsm|xltm|xlsb|pptm|potm|ppsm)$/i.test(name)) return 'e.fileMacros';
  if (/\.(?:doc|dot|dotx|odt|rtf|pages|wpd|xls|xlt|xltx|ods|numbers|ppt|pps|ppsx|pot|potx|odp|key)$/i.test(name)) return 'e.fileOther';
  if (/\.(?:png|jpe?g|gif|tiff?|bmp|webp|heic|svg)$/i.test(name)) return 'e.filePicture';
  if (size === 0) return 'e.fileEmpty';
  return size > (/\.(?:pdf|docx|xlsx|pptx)$/i.test(name) ? MAX_BYTES : MAX_FILE) ? 'e.fileLarge' : undefined;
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

function Input({ field, typed, onType, onTrouble, common }: Omit<FieldInputProps, 'mistake'> & { readonly common: Common; onTrouble(trouble: TextKey | undefined): void }): ReactNode {
  const { texts } = useAround();
  switch (field.kind) {
    case 'flag':
      return <input {...common} type="checkbox" checked={typed === 'true'} onChange={(event) => onType(String(event.target.checked))} />;
    case 'choice':
      return (
        <select {...common} value={typed} onChange={(event) => onType(event.target.value)}>
          <option value="">{texts[field.none ?? (field.optional ? 'u.all' : 'u.choose')]}</option>
          {(field.choices ?? []).map((choice) => <option key={choice} value={choice}>{field.words?.[choice] ?? stateOf(texts, choice)}</option>)}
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
          {...common} type="file" accept={field.kind === 'file' ? 'application/json,.json' : `.pdf,.docx,.xlsx,.pptx,.txt,.md,.markdown,.html,.htm,.json,.csv${field.pictures ? ',.png,.jpg,.jpeg' : ''}`}
          onChange={(event) => {
            const file = event.target.files?.[0];
            const trouble = file && field.kind === 'document' ? troubleWith(file, field.pictures) : undefined;
            onTrouble(trouble);
            if (!file || trouble !== undefined || file.size > MAX_FILE) return onType('');
            void (field.kind === 'file' ? file.text() : documentOf(file)).then(onType, () => (onType(''), field.kind === 'document' && onTrouble('e.document')));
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
  const [trouble, setTrouble] = useState<TextKey>();
  const hint = field.hint === undefined ? (field.kind === 'lines' ? texts['u.oneLine'] : undefined) : texts[field.hint];
  const describedBy = [hint === undefined ? '' : `${id}-hint`, mistake === undefined && trouble === undefined ? '' : `${id}-mistake`].filter((part) => part !== '').join(' ');
  const common: Common = { id, name: field.name, 'aria-describedby': describedBy === '' ? undefined : describedBy, 'aria-invalid': mistake === undefined && trouble === undefined ? undefined : true, 'aria-required': field.optional || field.kind === 'flag' ? undefined : true };
  const wrong = trouble !== undefined ? texts[trouble] : mistake === undefined ? undefined : field.kind === 'file' ? texts['e.file'] : field.kind === 'document' ? texts['e.document'] : texts[mistake];
  return (
    <div className={`field field-${field.kind}`}>
      <label htmlFor={id}>{texts[field.label]}{field.optional && <span className="small"> ({texts['u.optional']})</span>}</label>
      {hint !== undefined && <p className="hint" id={`${id}-hint`}>{hint}</p>}
      <Input field={field} typed={typed} onType={onType} onTrouble={setTrouble} common={common} />
      {wrong !== undefined && <p className="mistake" id={`${id}-mistake`}>{wrong}</p>}
    </div>
  );
}
