/** What the way in and the console need of trials: which one a host is, and the sign-in in the cookie. */
import { ErrorCodes, PlatformError, SecretValue, isTrialId, tenantScope, type Clock, type Tenant, type TenantId } from '@ameen/kernel';
import type { StaffArrival } from '../http/enter.js';
import { HttpError } from '../http/reply.js';
import { cookiesOf, isSecureHost, type SignIn } from '../http/sign-in.js';
import type { IncomingMessage } from 'node:http';
import { CONSOLE_MS, type TrialSignIn } from './sign-in.js';

/** The id in a host below the domain of the trials. It is worked out and looked up nowhere. */
export function trialAt(host: string, domain: string | undefined): TenantId | undefined {
  const name = host.toLowerCase().replace(/:\d{1,5}$/, '');
  if (domain === undefined || !name.endsWith(`.${domain}`)) return undefined;
  const id = name.slice(0, -domain.length - 1);
  return isTrialId(id) ? tenantScope(id).tenantId : undefined;
}

/** Only a trial is at a host of a trial, only there, and only until it ends. */
export const isServedAt = (tenant: Tenant, trial: TenantId | undefined, clock: Clock): boolean => (tenant.trial === undefined ? trial === undefined && !isTrialId(tenant.id) : trial === tenant.id && Date.parse(tenant.trial.endsAt) > clock.now());

const nameOf = (host: string, production: boolean): string => `${isSecureHost(host, production) ? '__Host-' : ''}ameen_trial`;
export const trialCookie = (host: string, production: boolean, word: string, seconds = CONSOLE_MS / 1000): string => `${nameOf(host, production)}=${word}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${isSecureHost(host, production) ? '; Secure' : ''}`;
export const trialWordOf = (request: IncomingMessage, host: string, production: boolean): string => cookiesOf(request).get(nameOf(host, production)) ?? '';

/** The console's sign-in, which for a trial is the one of its cookie: nobody else's opens one, and a trial offers no other. */
export function withTrials(signIn: SignIn, trials: TrialSignIn, production: boolean): SignIn {
  const isTrial = ({ tenant }: StaffArrival): boolean => tenant?.trial !== undefined;
  const none = (): HttpError => new HttpError(ErrorCodes.NOT_FOUND, 404, 'no_sign_in');
  const forget = (arrival: StaffArrival): readonly string[] => (isTrial(arrival) ? [trialCookie(arrival.host, production, '', 0)] : signIn.forget(arrival));
  const credentialOf = (arrival: StaffArrival, request: IncomingMessage) => {
    const word = trialWordOf(request, arrival.host, production);
    if (word === '' || request.headers.authorization !== undefined) throw new PlatformError(ErrorCodes.UNAUTHENTICATED, 'server: nobody is signed in to this trial');
    return { credential: { kind: 'bearer', token: new SecretValue(word) }, ambient: true } as const;
  };
  return Object.freeze({
    offered: async (arrival) => (isTrial(arrival) ? [] : signIn.offered(arrival)),
    begin: async (arrival, issuer) => (isTrial(arrival) ? Promise.reject(none()) : signIn.begin(arrival, issuer)),
    finish: async (arrival, ...rest) => (isTrial(arrival) ? Promise.reject(none()) : signIn.finish(arrival, ...rest)),
    credentialOf: async (arrival, request) => (isTrial(arrival) ? credentialOf(arrival, request) : signIn.credentialOf(arrival, request)),
    async end(arrival, request, check) {
      if (!isTrial(arrival)) return signIn.end(arrival, request, check);
      const word = trialWordOf(request, arrival.host, production);
      // For the record of who signed out. One that signs nobody in needs no ending.
      await check({ kind: 'bearer', token: new SecretValue(word === '' ? 'none' : word) }).catch((error: unknown) => {
        if (!(error instanceof PlatformError) || error.code !== ErrorCodes.UNAUTHENTICATED) throw error;
      });
      await trials.end(arrival.scope, word);
      return forget(arrival);
    },
    forget,
  } satisfies SignIn);
}
