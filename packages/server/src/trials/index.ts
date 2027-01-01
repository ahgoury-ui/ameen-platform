/** Trials as this deployment has them: where the pages are, and by which way letters go out. */
import type { Outbound } from '@ameen/action-gateway';
import type { SignUp } from '@ameen/control-plane';
import { ErrorCodes, PlatformError, cryptoRegistry, type PlatformConfig, type SecretsPort } from '@ameen/kernel';
import type { LoadedPack } from '@ameen/packs';
import { isSecureHost } from '../http/sign-in.js';
import type { OperatorSettings } from '../settings.js';
import { createMailDirectory, createMailPost } from './mail.js';
import type { TrialsSetting } from './settings.js';

export const SIGN_UP = '/sign-up';
export const SIGN_UP_OPEN = '/sign-up/open';

/** Where a browser finds a host of this deployment. A port is only named on one's own computer. */
export const placeOf = (host: string, { port, listening }: Pick<TrialsSetting, 'port' | 'listening'>, production: boolean): string => {
  const own = port === 'own' ? listening.port : port;
  return `${isSecureHost(host, production) ? 'https' : 'http'}://${host}${own === undefined ? '' : `:${own}`}`;
};
export const hostOfTrial = ({ trials }: Pick<TrialsSetting, 'trials'>, id: string): string => `${id}.${trials}`;
/** Names nobody else may have: the page, and the whole domain of the trials. */
export const hostsOfTrials = (signUp: TrialsSetting | undefined): readonly string[] => (signUp ? [signUp.host, signUp.trials, `.${signUp.trials}`] : []);

export interface SignUpDeps {
  readonly config: PlatformConfig;
  readonly outbound: Outbound;
  readonly secrets: Pick<SecretsPort, 'resolve'>;
  readonly packs: readonly LoadedPack[];
}

export function signUpOf({ signUp }: OperatorSettings, { config, outbound, secrets, packs }: SignUpDeps): SignUp | undefined {
  if (!signUp) return undefined;
  const production = config.environment === 'production';
  const { mail, packs: offered, models, port: _port, listening: _listening, ...rest } = signUp;
  const wrong = (detail: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `operator settings: ${detail}`);
  if (production && 'directory' in mail) throw wrong('signUp.mail needs an address that sends letters: a directory sends nothing');
  if (production && signUp.port !== undefined) throw wrong('signUp.port is for one\'s own computer');
  const missing = offered.find((id) => !packs.some((pack) => pack.id === id && pack.content.manifest.firstQuestions !== undefined));
  if (missing !== undefined) throw wrong(`signUp.packs names ${missing}, which is not loaded or names no first question`);
  return {
    settings: { ...rest, packs: offered, ...(config.model.provider === 'mock' ? { models: 'offline' as const } : models ? { models } : {}) },
    mail: 'directory' in mail ? createMailDirectory(mail.directory, cryptoRegistry) : createMailPost(mail, { outbound, secrets }),
    url: (code) => `${placeOf(signUp.host, signUp, production)}${code === undefined ? SIGN_UP : `${SIGN_UP_OPEN}?code=${code}`}`,
  };
}
