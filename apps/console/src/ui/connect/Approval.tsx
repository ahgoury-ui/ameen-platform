/** @jsxRuntime automatic */
import { useState, type ReactNode } from 'react';
import { wordFor } from '../../connect.js';
import { useAround } from '../context.js';
import { TextBox } from './fields.js';
import { SummaryView } from './SummaryView.js';
import type { Work } from './work.js';

/** The end of the wizard for the first person: what is still open, or the request for a second one. */
export function Approval({ work }: { readonly work: Work }): ReactNode {
  const { texts, say } = useAround();
  const [reason, setReason] = useState('');
  const [sent, setSent] = useState(false);
  const { problems, summary } = work.looked;
  const send = async (): Promise<void> => {
    if (reason.trim().length < 3 || (await work.ask('submit', { reason: reason.trim() })) === undefined) return;
    setSent(true);
    say(texts['u.waits']);
  };
  if (sent) return <div className="about" role="status"><p>{texts['c.sent']}</p><p><a href="#/approvals">{texts['s.approvals']}</a></p></div>;
  return (
    <>
      <p className="hint">{texts['c.approvalHint']}</p>
      {problems.length > 0 && <div className="note"><p>{texts['c.stillOpen']}</p><ul>{problems.map(({ code, operation, field }, index) => <li key={index}>{operation !== undefined && <><bdi>{operation}</bdi>: </>}{wordFor(texts, 'p', code)}{field !== undefined && <> <code dir="ltr">{field}</code></>}</li>)}</ul></div>}
      {summary && <SummaryView summary={summary} />}
      {problems.length === 0 && work.can('submit') && (
        <>
          <TextBox label={texts['l.reason']} hint={texts['h.reason']} long value={reason} onType={setReason} />
          <button type="button" className="main" aria-disabled={work.busy || reason.trim().length < 3} onClick={() => void send()}>{texts['c.submit']}</button>
        </>
      )}
    </>
  );
}
