/** @jsxRuntime automatic */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isReadOnly, type Me } from '../allowed.js';
import type { Session } from '../api.js';
import type { Group, Screen } from '../definition.js';
import { mayLeave } from '../leaving.js';
import type { Texts } from '../texts/en.js';
import { ScreenView } from './ScreenView.js';

const GROUPS: readonly Group[] = ['watch', 'serve', 'content', 'rules', 'people', 'access', 'platform'];

export interface ShellProps {
  readonly texts: Texts;
  readonly session: Session;
  readonly me: Me;
  readonly screens: readonly Screen[];
  /** What was said last, for whoever cannot see it. */
  readonly said: string;
  readonly language: ReactNode;
  /** The section the address names. */
  readonly initial: string;
  /** Another section was opened. */
  onMove(): void;
  onSignOut(): void;
}

const idOf = (hash: string): string => hash.replace(/^#\/?/, '');

function Menu({ texts, screens, current }: { readonly texts: Texts; readonly screens: readonly Screen[]; readonly current: Screen | undefined }): ReactNode {
  return (
    <nav aria-label={texts['u.menu']}>
      {GROUPS.map((group) => ({ group, own: screens.filter((screen) => screen.group === group) })).filter(({ own }) => own.length > 0).map(({ group, own }) => (
        <div key={group}>
          <h2 id={`group-${group}`}>{texts[`g.${group}`]}</h2>
          <ul aria-labelledby={`group-${group}`}>{own.map(({ id, title }) => <li key={id}><a href={`#/${id}`} aria-current={id === current?.id ? 'page' : undefined}>{texts[title]}</a></li>)}</ul>
        </div>
      ))}
    </nav>
  );
}

export function Shell({ texts, session, me, screens, said, language, initial, onMove, onSignOut }: ShellProps): ReactNode {
  const [hash, setHash] = useState(initial);
  const [moved, setMoved] = useState(false);
  const here = useRef(initial);
  useEffect(() => {
    const follow = (): void => {
      if (window.location.hash === here.current) return;
      // Whoever says no is where they were, with everything they typed.
      if (!mayLeave(texts['u.leaveSure'])) {
        window.history.replaceState(null, '', here.current === '' ? window.location.pathname : here.current);
        return;
      }
      here.current = window.location.hash;
      setHash(window.location.hash);
      setMoved(true);
      onMove();
    };
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [texts]);
  const current = screens.find(({ id }) => id === idOf(hash)) ?? screens[0];
  const place = session.level === 'platform' ? texts['u.ofPlatform'] : (session.displayName ?? me.tenantId);
  const title = current === undefined ? texts['u.console'] : texts[current.title];
  useEffect(() => {
    document.title = `${title} – ${place}`;
  }, [title, place]);
  return (
    <div className="shell">
      <a className="skip" href="#main" onClick={(event) => { event.preventDefault(); document.getElementById('main')?.focus(); }}>{texts['u.skip']}</a>
      <header>
        <p className="place"><strong><bdi>{place}</bdi></strong> <span>{texts['u.console']}</span></p>
        {isReadOnly(screens) && screens.length > 0 && <p className="read-only">{texts['u.readOnly']}</p>}
        <p className="who">{texts['u.signedInAs']} <bdi>{me.id}</bdi> <span className="small" dir="ltr">({me.roles.join(', ')})</span></p>
        {language}
        <button type="button" onClick={() => (mayLeave(texts['u.leaveSure']) ? onSignOut() : undefined)}>{texts['u.signOut']}</button>
      </header>
      <Menu texts={texts} screens={screens} current={current} />
      <main id="main" tabIndex={-1}>
        <p role="status" className="said">{said}</p>
        {isReadOnly(screens) && screens.length > 0 && <p className="note">{texts['u.readOnlyNote']}</p>}
        {current === undefined ? <p>{texts['u.nothingForYou']}</p> : <ScreenView key={current.id} screen={current} focus={moved} />}
      </main>
    </div>
  );
}
