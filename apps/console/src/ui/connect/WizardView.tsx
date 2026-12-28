/** @jsxRuntime automatic */
import { useState, type FormEvent, type ReactNode } from 'react';
import { lookedOf, nameIn, packsOf, type Looked, type PackView } from '../../connect.js';
import { at, type Json, type Row, type WizardBlock } from '../../definition.js';
import { isEnded, useAround } from '../context.js';
import { Problem } from '../parts.js';
import { DraftView } from './DraftView.js';
import { Pick, TextBox } from './fields.js';
import { requestFor } from './work.js';

interface DraftRow {
  readonly id: string;
  readonly title: string;
  readonly pack: string;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

/** The first step: a name for the work, and the pack the assistant is made of. */
function Begin({ packs, busy, onBegin }: { readonly packs: readonly PackView[]; readonly busy: boolean; onBegin(title: string, pack: string): void }): ReactNode {
  const { texts, locale } = useAround();
  const [title, setTitle] = useState('');
  const [pack, setPack] = useState(packs[0]?.id ?? '');
  const [tried, setTried] = useState(false);
  if (packs.length === 0) return <p>{texts['c.noPack']}</p>;
  const send = (event: FormEvent): void => {
    event.preventDefault();
    setTried(true);
    if (!busy && title.trim() !== '') onBegin(title.trim(), pack);
  };
  return (
    <form onSubmit={send} noValidate>
      <h3>{texts['c.beginTitle']}</h3>
      <TextBox label={texts['c.draftTitle']} hint={texts['c.draftTitleHint']} value={title} mistake={tried && title.trim() === '' ? texts['e.required'] : undefined} onType={setTitle} />
      <Pick label={texts['c.pack']} hint={texts['c.packHint']} value={pack} options={packs.map(({ id, name }) => [id, nameIn(name, locale) || id])} onPick={setPack} />
      <button type="submit" className="main" aria-disabled={busy}>{texts['c.begin']}</button>
    </form>
  );
}

function Drafts({ drafts, onOpen, onRemove }: { readonly drafts: readonly DraftRow[]; onOpen(row: DraftRow): void; readonly onRemove: ((row: DraftRow) => void) | undefined }): ReactNode {
  const { texts, locale } = useAround();
  if (drafts.length === 0) return <p>{texts['c.noDrafts']}</p>;
  const time = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <div className="table" tabIndex={0} role="region" aria-label={texts['s.drafts']}>
      <table>
        <caption className="unseen">{texts['s.drafts']}</caption>
        <thead><tr><th scope="col">{texts['c.draftTitle']}</th><th scope="col">{texts['c.pack']}</th><th scope="col">{texts['c.changedBy']}</th><th scope="col">{texts['u.actionsFor']}</th></tr></thead>
        <tbody>
          {drafts.map((row) => (
            <tr key={row.id}>
              <th scope="row"><bdi>{row.title}</bdi></th><td><bdi>{row.pack}</bdi></td>
              <td><bdi>{row.updatedBy}</bdi>{texts['u.comma']}<time dateTime={row.updatedAt}>{Number.isNaN(Date.parse(row.updatedAt)) ? row.updatedAt : time.format(new Date(row.updatedAt))}</time></td>
              <td><div className="row-actions"><button type="button" aria-label={`${texts['c.open']}: ${row.title}`} onClick={() => onOpen(row)}>{texts['c.open']}</button>{onRemove && <button type="button" className="grave" aria-label={`${texts['c.remove']}: ${row.title}`} onClick={() => onRemove(row)}>{texts['c.remove']}</button>}</div></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface WizardProps {
  readonly block: WizardBlock;
  readonly answer: Json;
  /** Reads the list again. */
  onAgain(): void;
}

/** The drafts of the tenant, and one of them while it is worked on. Everything is kept on the server, so that another person, or the same one tomorrow, goes on from there. */
export function WizardView({ block, answer, onAgain }: WizardProps): ReactNode {
  const { api, ended, texts, say } = useAround();
  const [opened, setOpened] = useState<Looked | undefined>(undefined);
  const [removing, setRemoving] = useState<DraftRow | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(undefined);
  const packs = packsOf(answer);
  const drafts = (at(answer, 'items') ?? []) as unknown as readonly DraftRow[];
  const can = (id: string): boolean => block.actions.some((action) => action.id === id);
  const ask = async (id: string, row: Row, values: Row, then: (answer: Json) => void): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    const { action, path, input } = requestFor(block, id, row, values);
    await api.call(action.method, path, input).then(then, (error: unknown) => (isEnded(error) ? ended() : setProblem(error)));
    setBusy(false);
  };
  if (opened) return <DraftView key={opened.draft.id} block={block} start={opened} packs={packs} onClose={() => { setOpened(undefined); onAgain(); }} />;
  return (
    <>
      {problem !== undefined && <Problem error={problem} />}
      <Drafts drafts={drafts} onOpen={(row) => void ask('open', { id: row.id }, {}, (found) => setOpened(lookedOf(found)))} onRemove={can('remove') ? setRemoving : undefined} />
      {removing && (
        <div className="about" role="alertdialog" aria-label={texts['c.remove']}>
          <p>{texts['c.removeSure']} <bdi>{removing.title}</bdi></p>
          <div className="buttons">
            <button type="button" className="grave" aria-disabled={busy} onClick={() => void ask('remove', removing as unknown as Row, {}, () => { setRemoving(undefined); say(texts['u.done']); onAgain(); })}>{texts['c.remove']}</button>
            <button type="button" onClick={() => setRemoving(undefined)}>{texts['u.cancel']}</button>
          </div>
        </div>
      )}
      {can('begin') && <Begin packs={packs} busy={busy} onBegin={(title, pack) => void ask('begin', {}, { title, pack }, (made) => setOpened(lookedOf(made)))} />}
    </>
  );
}
