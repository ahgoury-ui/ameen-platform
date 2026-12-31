/** @jsxRuntime automatic */
import type { ReactNode } from 'react';
import type { Action, Json, Row } from '../definition.js';
import { ChangeView, PartsView } from './ChangeView.js';
import { Clauses } from './Clauses.js';
import { useAround } from './context.js';
import { Passages } from './Passages.js';
import { Code } from './parts.js';

const isRow = (value: Json | undefined): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Shown once and kept nowhere: it goes when the dialog is closed. */
function Secret({ secret }: { readonly secret: string }): ReactNode {
  const { texts, say } = useAround();
  return (
    <div className="secret">
      <h3>{texts['u.secretTitle']}</h3>
      <p>{texts['u.secretNote']}</p>
      <Code value={secret} label={texts['u.secretTitle']} />
      <button type="button" onClick={() => void navigator.clipboard.writeText(secret).then(() => say(texts['u.copied']), () => undefined)}>{texts['u.copy']}</button>
    </div>
  );
}

/** Whether a change was only asked for and waits for a second person. */
export const isWaiting = (answer: Json): boolean => isRow(answer) && isRow(answer['change']) && answer['change']['status'] === 'pending';

/** What came of an action. */
export function Answer({ action, answer }: { readonly action: Action; readonly answer: Json }): ReactNode {
  const { texts } = useAround();
  if (action.answer === 'secret' && isRow(answer)) return <Secret secret={String(answer['secret'])} />;
  if (action.answer === 'clauses') return <Clauses answer={answer} />;
  if (action.answer === 'file' || action.answer === 'original' || action.answer === 'download') return <p>{texts['u.fileSaved']}</p>;
  if (action.answer === 'passages') return <Passages answer={answer} />;
  if (action.answer === 'show' && isRow(answer)) {
    if (isRow(answer['change'])) return <ChangeView answer={answer} />;
    if (Array.isArray(answer['items']) && action.path.endsWith('/compare')) return <PartsView parts={answer['items']} />;
    return <Code value={answer} label={texts['u.answer']} />;
  }
  return <p>{texts[isWaiting(answer) ? 'u.waits' : 'u.done']}{isRow(answer) && answer['noteKept'] === false && ` ${texts['y.noteNotKept']}`}</p>;
}

export function save(content: Blob, name: string): void {
  const address = URL.createObjectURL(content);
  const link = document.createElement('a');
  link.href = address;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(address), 10_000);
}

/** Hands a bundle to the browser as a file. */
export function saveFile(answer: Json): void {
  const bundle = isRow(answer) ? (answer['bundle'] as Row) : {};
  const { tenantId, exportedAt } = (bundle['manifest'] ?? {}) as Row;
  save(new Blob([JSON.stringify(bundle)], { type: 'application/json' }), `${String(tenantId)}-${String(exportedAt).replace(/[^0-9T]/g, '')}.json`);
}

/** A file somebody gave, as it was given. It is saved and never opened here: nobody has looked into it. */
export function saveOriginal(answer: Json): void {
  if (!isRow(answer)) return;
  save(new Blob([Uint8Array.from(atob(String(answer['data'])), (sign) => sign.charCodeAt(0))], { type: 'application/octet-stream' }), String(answer['name']));
}
