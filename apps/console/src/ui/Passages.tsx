/** @jsxRuntime automatic */
/** Text of a tenant's documents, as answers quote it. It is shown as text and nothing in it is a link, each passage in the direction of its own language. */
import type { ReactNode } from 'react';
import { at, type Json, type Row } from '../definition.js';
import { timeOf } from '../values.js';
import { useAround } from './context.js';

const textAt = (row: Json, path: string): string | undefined => ((value) => (typeof value === 'string' && value !== '' ? value : undefined))(at(row, path));

export const isPassages = (answer: Json): boolean => {
  const items = at(answer, 'items');
  return Array.isArray(items) && items.length > 0 && items.every((item) => typeof at(item as Json, 'text') === 'string' && typeof at(item as Json, 'number') === 'number');
};

/** Where a passage is from and how well it fits. */
function Origin({ item }: { readonly item: Row }): ReactNode {
  const { texts, locale } = useAround();
  const [source, address, checked, score] = [textAt(item, 'source'), textAt(item, 'address'), textAt(item, 'checkedAt'), item['score']];
  if (source === undefined) return null;
  return (
    <p className="small">
      <bdi>{textAt(item, 'title') ?? source}</bdi> (<code dir="ltr">{source}</code>){address !== undefined && <> · <code dir="ltr">{address}</code></>}
      {checked !== undefined && <> · {texts['l.checkedAt']}: <time dateTime={checked}>{timeOf(locale, checked)}</time></>}
      {typeof score === 'number' && <> · {texts['l.fit']}: {new Intl.NumberFormat(locale, { style: 'percent' }).format(score)}, {texts[item['enough'] === true ? 'v.fits_enough' : 'v.fits_not']}</>}
    </p>
  );
}

const PLACES = new Map([['page', 'l.page'], ['sheet', 'l.sheet'], ['slide', 'l.slide']] as const);

/** Where in its file it stands: whoever approves it finds it there, and a customer is told the same. */
function Place({ item }: { readonly item: Row }): ReactNode {
  const { texts, locale } = useAround();
  const [label, number, to, name] = [PLACES.get(textAt(item, 'place.kind') as 'page'), at(item, 'place.number'), at(item, 'place.to'), textAt(item, 'place.name')];
  if (typeof number !== 'number' || label === undefined) return null;
  const shown = (one: number): string => new Intl.NumberFormat(locale).format(one);
  return <p className="small">{texts[label]} {shown(number)}{typeof to === 'number' && <>–{shown(to)}</>}{name !== undefined && <>: <bdi>{name}</bdi></>}</p>;
}

/** What of the document was left out or is in doubt, and how often. */
function Note({ said, times }: { readonly said: string; readonly times: Json | undefined }): ReactNode {
  const { texts, locale } = useAround();
  if (typeof times !== 'number' || times <= 0) return null;
  return <p className="note">{said} {texts['l.howOften']}: {new Intl.NumberFormat(locale).format(times)}</p>;
}

export function Passages({ answer }: { readonly answer: Json }): ReactNode {
  const { texts } = useAround();
  const items = (at(answer, 'items') ?? []) as readonly Row[];
  const [instead, action] = [textAt(answer, 'instead'), textAt(answer, 'action')];
  const [approved, hidden, unread, pictures, inUse] = [textAt(answer, 'approved.text'), at(answer, 'hiddenParts'), at(answer, 'unreadStyles'), at(answer, 'pictures'), at(answer, 'inUse')];
  return (
    <div>
      {typeof inUse === 'boolean' && items.length > 0 && <p><strong>{texts[inUse ? 'u.textInUse' : 'u.textWaits']}</strong></p>}
      <Note said={texts['u.hiddenLeftOut']} times={hidden} />
      <Note said={texts['u.inDoubt']} times={unread} />
      <Note said={texts['u.pictures']} times={pictures} />
      {approved !== undefined && <><p><strong>{texts['u.approvedGiven']}</strong> (<code dir="ltr">{textAt(answer, 'approved.answer')}</code>)</p><p dir="auto">{approved}</p></>}
      {instead === 'action' && <p className="note">{texts['u.insteadAction']} <code dir="ltr">{action}</code></p>}
      {instead === 'no_question' && <p className="note">{texts['u.insteadNoQuestion']}</p>}
      {items.length === 0 ? <p>{texts['u.noPassages']}</p> : (
        <ol className="passages">
          {items.map((item) => (
            <li key={String(item['number'])}>
              {textAt(item, 'heading') !== undefined && <p dir="auto"><strong>{textAt(item, 'heading')}</strong></p>}
              <p dir="auto">{String(item['text'])}</p>
              <Place item={item} />
              <Origin item={item} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
