/** @jsxRuntime automatic */
import { useState, type ReactNode } from 'react';
import { connectionWith, lookedOf, nameIn, wordFor, type Connection } from '../../connect.js';
import type { Row } from '../../definition.js';
import { useAround } from '../context.js';
import { InLanguages, Pick, TextBox } from './fields.js';
import type { Work } from './work.js';

/** As much as the API takes of one document. */
const MAX_DOCUMENT = 2_000_000;
const COLOR = /^#[0-9a-f]{6}$/i;

/** How the assistant presents itself: a name, a color, and what the business adds to the notice of its pack. */
export function AssistantStep({ work }: { readonly work: Work }): ReactNode {
  const { texts, locale } = useAround();
  const { content, pack, edit } = work;
  const { brand, notices } = content;
  const color = brand?.color ?? '';
  const setBrand = (name: string, next: string): void => edit({ ...content, brand: name === '' && next === '' ? null : { name, ...(next === '' ? {} : { color: next }) } });
  return (
    <fieldset disabled={!work.can('save')}>
      <legend className="unseen">{texts['c.assistant']}</legend>
      <p className="hint">{texts['c.assistantHint']}</p>
      <p>{texts['c.pack']}: <strong><bdi>{pack ? nameIn(pack.name, locale) : content.pack}</bdi></strong></p>
      <TextBox label={texts['c.brandName']} hint={texts['c.brandHint']} value={brand?.name ?? ''} mistake={brand !== null && brand.name.trim() === '' ? texts['e.required'] : undefined} onType={(name) => setBrand(name, color)} />
      <TextBox label={texts['c.brandColor']} hint={texts['c.brandColorHint']} plain value={color} mistake={color !== '' && !COLOR.test(color) ? texts['c.colorWrong'] : undefined} onType={(next) => setBrand(brand?.name ?? '', next)} />
      {pack && <div className="about"><h4>{texts['c.packNotice']}</h4>{pack.notices.map(({ locale: one, text }) => <p key={one} lang={one} dir="auto">{text}</p>)}<p className="note">{texts['c.neverHuman']}</p></div>}
      <InLanguages label={texts['c.notice']} hint={texts['c.noticeHint']} long texts={notices} locales={pack?.locales ?? ['en']} onType={(next) => edit({ ...content, notices: next })} />
    </fieldset>
  );
}

const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

function Credential({ connection, onChange }: { readonly connection: Connection; onChange(change: Parameters<typeof connectionWith>[1]): void }): ReactNode {
  const { texts } = useAround();
  const { credentialRef = '', auth } = connection;
  return (
    <>
      <TextBox label={texts['c.credential']} hint={texts['c.credentialHint']} plain value={credentialRef} onType={(next) => onChange({ credentialRef: next })} />
      {credentialRef !== '' && <Pick label={texts['c.scheme']} value={auth?.scheme ?? 'bearer'} options={[['bearer', texts['c.bearer']], ['header', texts['c.header']]]} onPick={(scheme) => onChange({ auth: scheme === 'header' ? { scheme, header: 'x-api-key' } : { scheme: 'bearer' } })} />}
      {credentialRef !== '' && auth?.scheme === 'header' && <TextBox label={texts['c.headerName']} plain value={auth.header ?? ''} onType={(header) => onChange({ auth: { scheme: 'header', header } })} />}
    </>
  );
}

/** What describes the system. What it says is read as data, and it is shown to people only. */
function Description({ work }: { readonly work: Work }): ReactNode {
  const { texts, say } = useAround();
  const [url, setUrl] = useState('');
  const [document, setDocument] = useState('');
  const { connection } = work.content;
  if (!connection || !work.can('source')) return null;
  const read = async (from: Row): Promise<void> => {
    const answer = await work.ask('source', from);
    if (answer === undefined) return;
    work.take(lookedOf(answer));
    say(texts['c.readDone']);
  };
  if (connection.kind === 'mcp') return <div className="about"><h4>{texts['c.describe']}</h4><p className="hint">{texts['c.toolsHint']}</p><button type="button" className="main" aria-disabled={work.busy} onClick={() => void read({ tools: true })}>{texts['c.readTools']}</button></div>;
  return (
    <div className="about">
      <h4>{texts['c.describe']}</h4>
      <TextBox label={texts['c.url']} hint={texts['c.urlHint']} plain value={url} onType={setUrl} />
      <button type="button" className="main" aria-disabled={work.busy || url.trim() === ''} onClick={() => (url.trim() === '' ? undefined : void read({ url: url.trim() }))}>{texts['c.read']}</button>
      <details>
        <summary>{texts['c.orPaste']}</summary>
        <TextBox label={texts['c.document']} hint={texts['c.documentHint']} long plain value={document} mistake={document.length > MAX_DOCUMENT ? texts['c.documentLong'] : undefined} onType={setDocument} />
        <button type="button" aria-disabled={work.busy || document.trim() === ''} onClick={() => (document.trim() === '' || document.length > MAX_DOCUMENT ? undefined : void read({ document }))}>{texts['c.readDocument']}</button>
      </details>
    </div>
  );
}

function Found({ work }: { readonly work: Work }): ReactNode {
  const { texts, locale } = useAround();
  const { source } = work.looked.draft;
  if (!source) return null;
  return (
    <div className="about">
      <p>{texts['c.found']}: <strong>{new Intl.NumberFormat(locale).format(source.operations.length)}</strong> <span className="small">(<bdi>{source.title}</bdi>)</span></p>
      {source.servers.length > 0 && <p className="small">{texts['c.servers']}: {source.servers.map((server) => <code key={server} dir="ltr">{server} </code>)}</p>}
      {source.skipped.length > 0 && <details><summary>{texts['c.skipped']}: {source.skipped.length}</summary><ul>{source.skipped.map(({ name, reason }, index) => <li key={index}><bdi>{name}</bdi>: {wordFor(texts, 'k', reason)}</li>)}</ul></details>}
    </div>
  );
}

/** Asks a second person for the connection alone, for whoever wants to try the reads on the real system or whose system wants a credential before it says anything. */
function AskConnection({ work }: { readonly work: Work }): ReactNode {
  const { texts, say } = useAround();
  const [reason, setReason] = useState('');
  if (work.looked.connectionApproved) return <p className="state state-approved">{texts['c.connectionApproved']}</p>;
  if (!work.can('connection') || !work.content.connection) return null;
  const send = async (): Promise<void> => {
    if (reason.trim().length < 3) return;
    if ((await work.ask('connection', { reason: reason.trim() })) !== undefined) say(texts['u.waits']);
  };
  return (
    <details>
      <summary>{texts['c.askConnection']}</summary>
      <p className="hint">{texts['c.askConnectionHint']}</p>
      <TextBox label={texts['l.reason']} hint={texts['h.reason']} long value={reason} onType={setReason} />
      <button type="button" aria-disabled={work.busy || reason.trim().length < 3} onClick={() => void send()}>{texts['c.askConnection']}</button>
    </details>
  );
}

export function ConnectionStep({ work }: { readonly work: Work }): ReactNode {
  const { texts } = useAround();
  const { content, edit } = work;
  const { connection } = content;
  const change = (next: Parameters<typeof connectionWith>[1]): void => edit({ ...content, connection: connectionWith(connection, next) });
  return (
    <>
      <fieldset disabled={!work.can('save')}>
        <legend className="unseen">{texts['c.connection']}</legend>
        <p className="hint">{texts['c.connectionHint']}</p>
        <Pick label={texts['c.kind']} value={connection?.kind ?? ''} options={[...(connection ? [] : [['', texts['u.choose']] as const]), ['rest', texts['c.rest']], ['mcp', texts['c.mcp']]]} onPick={(kind) => (kind === '' ? undefined : change({ kind: kind as Connection['kind'] }))} />
        {connection && (
          <>
            <TextBox label={texts['c.systemName']} value={connection.displayName} onType={(displayName) => change({ displayName, ...(connection.id === slug(connection.displayName) ? { id: slug(displayName) } : {}) })} />
            <TextBox label={texts['c.systemId']} hint={texts['c.systemIdHint']} plain value={connection.id} onType={(id) => change({ id })} />
            <TextBox label={texts['c.location']} hint={texts['c.locationHint']} plain value={connection.location} onType={(location) => change({ location })} />
            <TextBox label={texts['c.region']} hint={texts['c.regionHint']} plain value={connection.region} onType={(region) => change({ region })} />
            <Credential connection={connection} onChange={change} />
          </>
        )}
      </fieldset>
      <Description work={work} />
      <Found work={work} />
      <AskConnection work={work} />
    </>
  );
}
