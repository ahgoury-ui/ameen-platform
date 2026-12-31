/** Who can hear and speak in this deployment, as the operator's settings say it. A tenant chooses one by its name and sets nothing of it. */
import type { RegionTag, SecretRef } from '@ameen/kernel';
import { isSecretRef } from '@ameen/kernel';

/** `logprobs` and `segments`: the two forms in which such servers say how sure they are. `none`: this one does not, and then nothing it heard is a yes. */
export type CertaintyForm = 'logprobs' | 'segments' | 'none';

export interface SpeechProvider {
  readonly name: string;
  /** Up to and with the version: `/audio/transcriptions` and `/audio/speech` stand below it. */
  readonly address: string;
  /** Where it works on what it is given. Absent, that is not known, and a tenant whose data is bound to a region cannot use it. */
  readonly region?: RegionTag;
  readonly keyRef?: SecretRef;
  readonly hears: { readonly model: string; readonly certainty: CertaintyForm };
  /** The voice for each language. */
  readonly speaks: { readonly model: string; readonly voices: Readonly<Record<string, string>> };
}

type Fields = Readonly<Record<string, unknown>>;
interface Reading {
  /** The members of an object, or a refusal that names the place. */
  only(value: unknown, at: string, keys: readonly string[]): Fields;
  invalid(at: string, expected: string): Error;
  readonly schemes: readonly string[];
}
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const isText = (value: unknown, most = 200): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= most;

function readOne(name: string, value: unknown, { only, invalid, schemes }: Reading): SpeechProvider {
  const at = `speech.${name.slice(0, 40)}`;
  if (!NAME.test(name) || name === 'offline') throw invalid(at, 'must be a name in lower case, other than offline');
  const { address, region, keyRef, hears, speaks } = only(value, at, ['address', 'region', 'keyRef', 'hears', 'speaks']);
  const url = isText(address, 2048) && URL.canParse(address) ? new URL(address) : undefined;
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') throw invalid(`${at}.address`, 'must be a web address without a query');
  if (region !== undefined && (typeof region !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(region))) throw invalid(`${at}.region`, 'must be the tag of a region');
  if (keyRef !== undefined && !isSecretRef(keyRef, schemes)) throw invalid(`${at}.keyRef`, 'must be a secret reference, never a secret');
  const { model: ear, certainty = 'none' } = only(hears, `${at}.hears`, ['model', 'certainty']);
  const { model: mouth, voices } = only(speaks, `${at}.speaks`, ['model', 'voices']);
  if (!isText(ear) || !isText(mouth)) throw invalid(at, 'must name a model to hear with and one to speak with');
  if (certainty !== 'logprobs' && certainty !== 'segments' && certainty !== 'none') throw invalid(`${at}.hears.certainty`, 'must be logprobs, segments or none');
  const named = Object.entries(only(voices, `${at}.speaks.voices`, typeof voices === 'object' && voices !== null ? Object.keys(voices).filter((language) => /^[a-z]{2,3}$/.test(language)) : []));
  if (named.length === 0 || !named.every(([, voice]) => isText(voice))) throw invalid(`${at}.speaks.voices`, 'must name a voice for a language, such as { "en": "…" }');
  return { name, address: url.href.replace(/\/+$/, ''), ...(region === undefined ? {} : { region: region as RegionTag }), ...(keyRef === undefined ? {} : { keyRef: keyRef as SecretRef }), hears: { model: ear, certainty }, speaks: { model: mouth, voices: Object.fromEntries(named) as Record<string, string> } };
}

export function readSpeechProviders(value: unknown, reading: Reading): readonly SpeechProvider[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.keys(value).length > 16) throw reading.invalid('speech', 'must map up to 16 names to providers');
  return Object.entries(value).map(([name, one]) => readOne(name, one, reading));
}
