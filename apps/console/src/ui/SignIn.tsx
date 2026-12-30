/** @jsxRuntime automatic */
import type { ReactNode } from 'react';
import type { Session } from '../api.js';
import type { Texts } from '../texts/en.js';

/** The way to the sign-in of the organisation. No password is ever typed here. */
export function SignIn({ texts, session, reason, language }: { readonly texts: Texts; readonly session: Session; readonly reason: 'failed' | 'stale' | 'ended' | undefined; readonly language: ReactNode }): ReactNode {
  const place = session.level === 'platform' ? texts['u.ofPlatform'] : (session.displayName ?? session.tenantId);
  return (
    <main className="sign-in">
      <h1><bdi>{place}</bdi> <span>{texts['u.console']}</span></h1>
      {reason !== undefined && <p className="problem" role="alert">{texts[reason === 'failed' ? 'u.signInFailed' : reason === 'stale' ? 'u.signInStale' : 'u.ended']}</p>}
      {session.signIn.length === 0 ? <p>{texts['u.noSignIn']}</p> : <p>{texts['u.signInIntro']}</p>}
      {session.signIn.map((issuer) => (
        <a key={issuer} className="button main" href={`/admin/session/start?issuer=${encodeURIComponent(issuer)}`}>{session.signIn.length === 1 ? texts['u.signIn'] : <>{texts['u.signInWith']} <bdi>{new URL(issuer).host}</bdi></>}</a>
      ))}
      {language}
    </main>
  );
}
