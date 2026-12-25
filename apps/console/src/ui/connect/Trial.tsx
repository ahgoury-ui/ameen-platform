/** @jsxRuntime automatic */
import { useState, type FormEvent, type ReactNode } from 'react';
import { asJson, nameIn, waitsForYes, type Reply, type Turn } from '../../connect.js';
import type { Row } from '../../definition.js';
import { useAround } from '../context.js';
import { Code } from '../parts.js';
import { Check, Pick, TextBox } from './fields.js';
import type { Work } from './work.js';

/** As many as the API takes in one conversation. */
const MOST = 20;

function Talk({ turns, replies }: { readonly turns: readonly Turn[]; readonly replies: readonly Reply[] }): ReactNode {
  const { texts } = useAround();
  return (
    <ol className="talk" aria-live="polite" aria-label={texts['c.talk']}>
      {turns.map((turn, index) => ((reply) => (
        <li key={index}>
          <p className="mine"><span className="unseen">{texts['c.you']}: </span><bdi>{'text' in turn ? turn.text : texts[turn.confirm ? 'c.yes' : 'c.no']}</bdi></p>
          {reply && <p className="theirs" dir="auto"><span className="unseen">{texts['c.assistantSays']}: </span>{reply.text}</p>}
          {reply?.ran.map(({ system, sent }, place) => <details key={place}><summary>{texts['c.wouldSend']}: <code dir="ltr">{system}</code></summary><Code value={sent} label={system} /></details>)}
        </li>
      ))(replies[index]))}
    </ol>
  );
}

/** The assistant as the draft would make it, against made-up systems. Each time the whole conversation is played again, and none of it is kept. */
export function Trial({ work }: { readonly work: Work }): ReactNode {
  const { texts, locale: own } = useAround();
  const { pack, content } = work;
  const locales = pack?.locales ?? ['en'];
  const [talk, setTalk] = useState<{ readonly turns: readonly Turn[]; readonly replies: readonly Reply[] }>({ turns: [], replies: [] });
  const [locale, setLocale] = useState(locales.includes(own) ? own : (pack?.defaultLocale ?? 'en'));
  const [anonymous, setAnonymous] = useState(false);
  const [text, setText] = useState('');
  if (!work.can('sandbox')) return <p>{texts['e.forbidden']}</p>;
  const say = async (turn: Turn): Promise<void> => {
    const turns = [...talk.turns, turn];
    const answer = await work.ask('sandbox', { talk: asJson({ turns }), locale, anonymous });
    if (answer === undefined) return;
    setTalk({ turns, replies: (answer as Row)['replies'] as unknown as readonly Reply[] });
    setText('');
  };
  const send = (event: FormEvent): void => {
    event.preventDefault();
    if (text.trim() !== '' && !work.busy) void say({ text: text.trim() });
  };
  const fresh = (): void => setTalk({ turns: [], replies: [] });
  const phrases = Object.values(content.choices).filter(({ use }) => use).flatMap((choice) => choice.phrases.slice(0, 1)).filter((phrase) => phrase.trim() !== '').slice(0, 6);
  return (
    <>
      <p className="note"><strong>{texts['c.sandbox']}</strong> {texts['c.sandboxHint']}</p>
      <Pick label={texts['u.language']} value={locale} options={locales.map((one) => [one, nameIn({ en: one }, 'en')])} onPick={(next) => { setLocale(next); fresh(); }} />
      <Check label={texts['c.anonymous']} hint={texts['c.anonymousHint']} value={anonymous} onSet={(next) => { setAnonymous(next); fresh(); }} />
      <Talk {...talk} />
      {waitsForYes(talk.replies) && <div className="buttons"><button type="button" className="main" aria-disabled={work.busy} onClick={() => void say({ confirm: true })}>{texts['c.yes']}</button><button type="button" aria-disabled={work.busy} onClick={() => void say({ confirm: false })}>{texts['c.no']}</button></div>}
      {talk.turns.length === 0 && phrases.length > 0 && <div className="buttons" role="group" aria-label={texts['c.tryPhrase']}>{phrases.map((phrase) => <button key={phrase} type="button" onClick={() => void say({ text: phrase })}><bdi>{phrase}</bdi></button>)}</div>}
      {talk.turns.length < MOST ? (
        <form onSubmit={send}>
          <TextBox label={texts['c.write']} value={text} onType={setText} />
          <button type="submit" className="main" aria-disabled={work.busy || text.trim() === ''}>{texts['u.send']}</button>
        </form>
      ) : <p>{texts['c.talkLong']}</p>}
      {talk.turns.length > 0 && <div className="buttons"><button type="button" onClick={fresh}>{texts['c.fromStart']}</button></div>}
    </>
  );
}
