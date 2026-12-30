/** @jsxRuntime automatic */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { accessOf, endpointsOf, screensFor, type Endpoint, type Me } from './allowed.js';
import type { Api, Session } from './api.js';
import { SCREENS } from './screens/index.js';
import { ar } from './texts/ar.js';
import { en, type Texts } from './texts/en.js';
import { Around, isEnded, wordsOf, type Surroundings } from './ui/context.js';
import { Shell } from './ui/Shell.js';
import { SignIn } from './ui/SignIn.js';

export type Language = 'en' | 'ar';
export const LANGUAGES: Readonly<Record<Language, { readonly name: string; readonly dir: 'ltr' | 'rtl'; readonly texts: Texts }>> = { en: { name: 'English', dir: 'ltr', texts: en }, ar: { name: 'العربية', dir: 'rtl', texts: ar } };

type Stage =
  | { readonly at: 'starting' }
  | { readonly at: 'broken'; readonly problem: unknown }
  | { readonly at: 'signed-out'; readonly session: Session; readonly reason: 'failed' | 'stale' | 'ended' | undefined }
  | { readonly at: 'signed-in'; readonly session: Session; readonly me: Me; readonly endpoints: ReadonlyMap<string, Endpoint> };

/** Who is here, asked of the server: nothing about a sign-in is kept in the page. */
async function begin(api: Api, failed: 'failed' | 'stale' | undefined): Promise<Stage> {
  const session = await api.session();
  try {
    const me = (await api.call('GET', session.level === 'platform' ? '/platform/me' : '/me')) as unknown as Me;
    return { at: 'signed-in', session, me, endpoints: endpointsOf(await api.description()) };
  } catch (error) {
    if (isEnded(error)) return { at: 'signed-out', session, reason: failed };
    throw error;
  }
}

export interface AppProps {
  readonly api: Api;
  readonly initialLanguage: Language;
  readonly hash: string;
  /** Whether a sign-in has just come back without one. */
  /** The sign-in that led here did not come to its end; `stale`: it was the answer to one this browser no longer had open. */
  readonly failed: 'failed' | 'stale' | undefined;
  onLanguage(language: Language): void;
}

function LanguageChoice({ language, onChoose }: { readonly language: Language; onChoose(language: Language): void }): ReactNode {
  const { texts } = LANGUAGES[language];
  return (
    <label className="language"><span>{texts['u.language']}</span>
      <select value={language} onChange={(event) => onChoose(event.target.value as Language)}>{Object.entries(LANGUAGES).map(([id, { name }]) => <option key={id} value={id} lang={id}>{name}</option>)}</select>
    </label>
  );
}

function SignedIn({ api, stage, texts, language, choice, hash, onEnded }: { readonly api: Api; readonly stage: Extract<Stage, { at: 'signed-in' }>; readonly texts: Texts; readonly language: Language; readonly choice: ReactNode; readonly hash: string; onEnded(): void }): ReactNode {
  const [said, setSaid] = useState('');
  const { session, me, endpoints } = stage;
  const access = useMemo(() => accessOf(endpoints, me), [endpoints, me]);
  const screens = useMemo(() => screensFor(SCREENS, session.level, access), [session.level, access]);
  const around = useMemo<Surroundings>(() => ({ api, access, texts, locale: language, say: setSaid, ended: onEnded }), [api, access, texts, language]);
  const signOut = (): void => void api.signOut().then(() => window.location.assign('/admin'), (problem: unknown) => (isEnded(problem) ? window.location.assign('/admin') : setSaid(wordsOf(problem, texts).text)));
  return <Around value={around}><Shell texts={texts} session={session} me={me} screens={screens} said={said} language={choice} initial={hash} onMove={() => setSaid('')} onSignOut={signOut} /></Around>;
}

export function App({ api, initialLanguage, hash, failed, onLanguage }: AppProps): ReactNode {
  const [language, setLanguage] = useState(initialLanguage);
  const [stage, setStage] = useState<Stage>({ at: 'starting' });
  const { texts } = LANGUAGES[language];
  useEffect(() => void begin(api, failed).then(setStage, (problem: unknown) => setStage({ at: 'broken', problem })), []);
  useEffect(() => onLanguage(language), [language]);
  const choice = <LanguageChoice language={language} onChoose={setLanguage} />;
  switch (stage.at) {
    case 'starting':
      return <main className="sign-in"><p role="status">{texts['u.loading']}</p></main>;
    case 'broken':
      return <main className="sign-in"><h1>{texts['u.console']}</h1><p className="problem" role="alert">{wordsOf(stage.problem, texts).text}</p></main>;
    case 'signed-out':
      return <SignIn texts={texts} session={stage.session} reason={stage.reason} language={choice} />;
    default:
      return <SignedIn api={api} stage={stage} texts={texts} language={language} choice={choice} hash={hash} onEnded={() => setStage({ at: 'signed-out', session: stage.session, reason: 'ended' })} />;
  }
}
