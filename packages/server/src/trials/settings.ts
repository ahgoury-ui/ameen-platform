/** What the operator writes about trials that nobody of theirs makes. Without it there is no page to sign up on. See docs/guides/trials.md. */
import { isSecretRef, type PlatformError, type SecretRef } from '@ameen/kernel';
import type { SignUpSettings } from '@ameen/control-plane';

/** Where letters go: into a directory, which sends nothing, or to an address that sends them. */
export type MailSetting = { readonly directory: string } | { readonly url: string; readonly credentialRef: SecretRef; readonly from: string };

export interface TrialsSetting extends Omit<SignUpSettings, 'models'> {
  /** The host of the page to sign up on. */
  readonly host: string;
  /** The domain below which every trial has its host. */
  readonly trials: string;
  /** On one's own computer: the port the browser uses. `own` is the one this server was given when it began to listen. */
  readonly port?: number | 'own';
  /** Filled in when the server listens. */
  readonly listening: { port?: number };
  readonly mail: MailSetting;
  readonly models?: { readonly routes: readonly string[]; readonly dailyTokens: number };
}

interface Tools {
  readonly only: (value: unknown, at: string, keys: readonly string[]) => Record<string, unknown>;
  readonly invalid: (at: string, expected: string) => PlatformError;
  readonly schemes: readonly string[];
  readonly consoleHost: string | undefined;
}

const HOST = /^(?=.{1,200}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const FROM = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9.-]{1,190}$/;
/** What holds where nothing is said, the least and the most. */
const NUMBERS = { days: [14, 1, 90], warnDays: [2, 0, 30], atOnce: [50, 1, 500], perDay: [20, 1, 500], mailsPerDay: [200, 1, 10_000], perNetwork: [5, 1, 1000], perAddress: [3, 1, 20] } as const;
type Numbers = { readonly [Name in keyof typeof NUMBERS]: number };

const isNames = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.length <= 32 && new Set(value).size === value.length && value.every((one) => typeof one === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(one));
const isWhole = (value: unknown, least: number, most: number): value is number => Number.isSafeInteger(value) && (value as number) >= least && (value as number) <= most;

function readMail(value: unknown, { only, invalid, schemes }: Tools): MailSetting {
  const { directory, url, credentialRef, from } = only(value, 'signUp.mail', ['directory', 'url', 'credentialRef', 'from']);
  if (directory !== undefined) {
    if (typeof directory !== 'string' || directory === '' || url !== undefined || credentialRef !== undefined || from !== undefined) throw invalid('signUp.mail', 'has a directory and nothing else, or url, credentialRef and from');
    return { directory };
  }
  const address = typeof url === 'string' && URL.canParse(url) ? new URL(url) : undefined;
  if (address?.protocol !== 'https:' || address.username !== '' || address.password !== '' || address.hash !== '') throw invalid('signUp.mail.url', 'must be an https address');
  if (!isSecretRef(credentialRef, schemes)) throw invalid('signUp.mail.credentialRef', 'must be a secret reference, never a secret');
  if (typeof from !== 'string' || !FROM.test(from)) throw invalid('signUp.mail.from', 'must be the address the letters come from');
  return { url: address.href, credentialRef: credentialRef as SecretRef, from };
}

export function readSignUp(value: unknown, tools: Tools): TrialsSetting {
  const { only, invalid, consoleHost } = tools;
  const given = only(value, 'signUp', ['host', 'trials', 'port', 'mail', 'packs', 'models', ...Object.keys(NUMBERS)]);
  const { host, trials, port, packs, models } = given;
  if (typeof host !== 'string' || !HOST.test(host)) throw invalid('signUp.host', 'must be a host name in lower case, without a port');
  if (typeof trials !== 'string' || !HOST.test(trials)) throw invalid('signUp.trials', 'must be the domain below which the trials are, in lower case');
  for (const other of [host, ...(consoleHost === undefined ? [] : [consoleHost])]) if (other === trials || other.endsWith(`.${trials}`)) throw invalid('signUp.trials', 'must be a domain for trials and nothing else');
  // Two sign-ins on one host would share their cookies.
  if (host === consoleHost) throw invalid('signUp.host', 'must be another host than consoleHost');
  if (port !== undefined && port !== 'own' && !isWhole(port, 1, 65_535)) throw invalid('signUp.port', 'must be the number of a port, or own');
  if (!isNames(packs)) throw invalid('signUp.packs', 'must list the packs somebody can choose from');
  const numbers = Object.fromEntries(Object.entries(NUMBERS).map(([name, [usual, least, most]]) => {
    const wanted = given[name] ?? usual;
    if (!isWhole(wanted, least, most)) throw invalid(`signUp.${name}`, `must be a whole number from ${least} to ${most}`);
    return [name, wanted];
  })) as unknown as Numbers;
  if (numbers.warnDays >= numbers.days && given['warnDays'] !== undefined) throw invalid('signUp.warnDays', 'must be less than signUp.days');
  return { host, trials, packs, listening: {}, ...numbers, warnDays: Math.min(numbers.warnDays, numbers.days - 1), mail: readMail(given['mail'], tools), ...(port === undefined ? {} : { port }), ...(models === undefined ? {} : { models: readModels(models, tools) }) };
}

function readModels(value: unknown, { only, invalid }: Tools): NonNullable<TrialsSetting['models']> {
  const { routes, dailyTokens } = only(value, 'signUp.models', ['routes', 'dailyTokens']);
  if (!isNames(routes)) throw invalid('signUp.models.routes', 'must list the routes a trial may use');
  if (!isWhole(dailyTokens, 1, 10_000_000)) throw invalid('signUp.models.dailyTokens', 'must say how many tokens one trial may use on a day');
  return { routes, dailyTokens };
}
