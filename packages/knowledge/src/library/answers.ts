/**
 * Answers a person wrote and a second person approved. One is given only for the very questions it
 * was approved for, in its language, to callers who may see it, and only while every source it
 * rests on is still in use in the version it was written from.
 */
import { ErrorCodes, canonicalJson, type ActorRef, type ApprovedAnswer, type JsonObject, type Locale, type StoragePort, type TenantScope } from '@ameen/kernel';
import { Pace, refusal } from '../common.js';
import { inUse } from '../search/search.js';
import { clean, oneLine } from '../text/clean.js';
import { questionKey } from '../text/question.js';
import type { Library } from './library.js';
import { checkId, checkLabels, checkLine, checkLocale, checkTime, onlyKeys, wrong } from './terms.js';
import { ANSWERS, asJson, isExpired, maySee, type SourceRecord } from './types.js';

export interface AnswerValue {
  readonly locale: Locale;
  /** Each way of asking it was approved for. */
  readonly questions: readonly string[];
  readonly text: string;
  readonly labels: readonly string[];
  readonly expiresAt: string | null;
  /** What it was written from. When one of these is replaced or withdrawn, the answer is not given any more. */
  readonly sources: readonly { readonly id: string; readonly version: string }[];
}

export interface AnswerRecord extends AnswerValue {
  readonly id: string;
  readonly approvedAt: string;
}

export interface AnswerPayload {
  readonly answer: string;
  readonly value: AnswerValue;
  /** The revision it is written over; 0 for a new one. */
  readonly replaces: number;
}

export type AnswerState = 'given' | 'expired' | 'source_gone';

const MAX_QUESTIONS = 20;
const MAX_ANSWER = 2000;
/** A time at which nothing has run out yet. */
const WHENEVER = 0;

const paragraphs = (text: string): string => clean(text).text.split('\n').map(oneLine).filter((line) => line !== '').join('\n');
const languageOf = (locale: Locale): string => (locale.split('-')[0] as string).toLowerCase();

export function checkAnswer(value: unknown): AnswerValue {
  const { locale, questions, text, labels, expiresAt, sources } = onlyKeys(value, 'an answer', ['locale', 'questions', 'text', 'labels', 'expiresAt', 'sources']);
  if (!Array.isArray(questions) || questions.length === 0 || questions.length > MAX_QUESTIONS) throw wrong(`an answer has 1 to ${MAX_QUESTIONS} questions`);
  const asked = [...new Set(questions.map((question) => checkLine(question, 'a question', 300)))];
  if (asked.some((question) => questionKey(question) === '')) throw wrong('a question holds more than a greeting');
  const said = typeof text === 'string' && text.length <= 2 * MAX_ANSWER ? paragraphs(text) : '';
  if (said === '' || said.length > MAX_ANSWER) throw wrong(`an answer has 1 to ${MAX_ANSWER} characters`);
  if (!Array.isArray(sources) || sources.length > 10) throw wrong('an answer rests on up to 10 sources');
  const from = sources.map((source) => {
    const { id, version } = onlyKeys(source, 'a source of an answer', ['id', 'version']);
    if (typeof version !== 'string' || !/^[A-Za-z0-9]{1,32}$/.test(version)) throw wrong('a source of an answer names its version');
    return { id: checkId(id), version };
  });
  return { locale: checkLocale(locale), questions: asked, text: said, labels: checkLabels(labels), expiresAt: checkTime(expiresAt), sources: from };
}

/** The questions of a whole tenant many times over; above that they are read again. */
const MOST_KEYS = 50_000;

export class Answers {
  /** Approved questions as they are compared, each made once: anybody may ask, and every question is compared with all of them. */
  readonly #keys = new Map<string, string>();
  /** Characters of approved questions that were read to compare them. */
  read = 0;

  constructor(private readonly storage: StoragePort, private readonly library: Library) {}

  async all(scope: TenantScope): Promise<readonly { readonly record: AnswerRecord; readonly revision: number }[]> {
    const found: { readonly record: AnswerRecord; readonly revision: number }[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.storage.documents.query(scope, ANSWERS, { limit: 500, ...(cursor === undefined ? {} : { cursor }) });
      found.push(...page.items.map(({ value, version }) => ({ record: value as unknown as AnswerRecord, revision: version })));
      cursor = page.cursor;
    } while (cursor !== undefined);
    return found;
  }

  async #asks(record: AnswerRecord, key: string, pace: Pace): Promise<boolean> {
    for (const question of record.questions) {
      let own = this.#keys.get(question);
      if (own === undefined) {
        if (this.#keys.size >= MOST_KEYS) this.#keys.clear();
        this.#keys.set(question, (own = questionKey(question)));
        this.read += question.length;
        if (pace.due(question.length)) await pace.rest();
      }
      if (own === key) return true;
    }
    return false;
  }

  /** Whether each source is in use in that version now. */
  #stands(value: AnswerValue, using: readonly { readonly record: SourceRecord }[]): boolean {
    return value.sources.every(({ id, version }) => using.some(({ record }) => record.id === id && record.active?.id === version));
  }

  async states(scope: TenantScope): Promise<ReadonlyMap<string, AnswerState>> {
    const now = this.library.parts.clock.now();
    const using = inUse(await this.library.parts.shelf.all(scope), now);
    return new Map((await this.all(scope)).map(({ record }) => [record.id, isExpired(record.expiresAt, now) ? 'expired' : this.#stands(record, using) ? 'given' : 'source_gone']));
  }

  /** The answer to exactly this question, when the caller may have it. */
  async find(scope: TenantScope, question: { readonly text: string; readonly locale: Locale; readonly accessLabels: readonly string[] }): Promise<ApprovedAnswer | undefined> {
    const key = question.text.length > 600 ? '' : questionKey(question.text);
    if (key === '') return undefined;
    const now = this.library.parts.clock.now();
    const caller = new Set(question.accessLabels);
    const pace = new Pace(this.library.parts.giveWay);
    const fitting: AnswerRecord[] = [];
    for (const { record } of await this.all(scope)) {
      if (languageOf(record.locale) !== languageOf(question.locale) || !maySee(record.labels, caller) || isExpired(record.expiresAt, now)) continue;
      if (await this.#asks(record, key, pace)) fitting.push(record);
    }
    if (fitting.length === 0) return undefined;
    const using = inUse(await this.library.parts.shelf.all(scope), now).filter(({ version }) => maySee(version.terms.labels, caller));
    const standing = fitting.filter((record) => this.#stands(record, using));
    // One that is meant for this caller goes before one for everybody. Two that fit equally well are no approved answer.
    const best = standing.some(({ labels }) => labels.length > 0) ? standing.filter(({ labels }) => labels.length > 0) : standing;
    const [only] = best;
    if (!only || best.length > 1) return undefined;
    return { id: only.id, text: only.text, ui: [], confidence: 1, citation: { id: `answer:${only.id}`, kind: 'approved_answer', sourceId: only.id, title: only.questions[0] as string, retrievedAt: only.approvedAt } };
  }

  /** What is put to a second person. `sources` are names; their versions are those in use now. */
  async proposal(scope: TenantScope, id: string, input: { readonly locale: unknown; readonly questions: unknown; readonly text: unknown; readonly labels: unknown; readonly expiresAt: unknown; readonly sources: readonly string[] }, at = this.library.parts.clock.now()): Promise<AnswerPayload> {
    checkId(id);
    const using = inUse(await this.library.parts.shelf.all(scope), at);
    const sources = [...new Set(input.sources)].map((name) => {
      const version = using.find(({ record }) => record.id === name)?.version;
      if (!version) throw refusal('source_not_in_use', 'an answer rests on sources that are in use');
      return { id: name, version: version.id };
    });
    const value = checkAnswer({ ...input, sources });
    const payload = { answer: id, value, replaces: (await this.all(scope)).find(({ record }) => record.id === id)?.revision ?? 0 };
    await this.assertUsable(scope, payload, at);
    return payload;
  }

  async assertUsable(scope: TenantScope, { answer, value, replaces }: AnswerPayload, at = this.library.parts.clock.now()): Promise<void> {
    const { limits, shelf } = this.library.parts;
    checkId(answer);
    checkAnswer(value);
    const all = await this.all(scope);
    if ((all.find(({ record }) => record.id === answer)?.revision ?? 0) !== replaces) throw refusal('changed', 'the answer changed since this was put forward', ErrorCodes.CONFLICT);
    if (replaces === 0 && all.length >= limits.maxAnswers) throw refusal('quota_answers', `a tenant has up to ${limits.maxAnswers} approved answers`);
    const size = (one: AnswerValue): number => canonicalJson(asJson(one)).length;
    if (all.reduce((sum, { record }) => sum + (record.id === answer ? 0 : size(record)), size(value)) > limits.maxAnswerCharacters) throw refusal('quota_answers', `the approved answers of a tenant hold up to ${limits.maxAnswerCharacters} characters together`);
    if (isExpired(value.expiresAt, at)) throw refusal('expired', 'the expiry has passed already');
    const using = inUse(await shelf.all(scope), at);
    if (!this.#stands(value, using)) throw refusal('source_not_in_use', 'a source of this answer is not in use in that version', ErrorCodes.CONFLICT);
    for (const { id } of value.sources) {
      const labels = using.find(({ record }) => record.id === id)?.version.terms.labels ?? [];
      // Whoever may see the answer may see what it was written from.
      if (labels.length > 0 && (value.labels.length === 0 || value.labels.some((label) => !labels.includes(label)))) throw refusal('source_labels', 'the answer could be seen by people who may not see its source');
    }
    const keys = new Set(value.questions.map(questionKey));
    const taken = all.some(({ record }) => record.id !== answer && languageOf(record.locale) === languageOf(value.locale) && record.labels.join() === value.labels.join() && record.questions.some((question) => keys.has(questionKey(question))));
    if (taken) throw refusal('question_taken', 'another approved answer is given for one of these questions');
  }

  async use(scope: TenantScope, payload: AnswerPayload, by: ActorRef, at?: number): Promise<void> {
    await this.assertUsable(scope, payload, at);
    const { answer, value, replaces } = payload;
    await this.storage.documents.put(scope, ANSWERS, answer, asJson({ id: answer, ...value, approvedAt: this.library.now() }) as JsonObject, { ifVersion: replaces });
    await this.library.note(scope, 'answer.used', by, answer, { locale: value.locale, digest: this.library.parts.shelf.nameOf(value) });
  }

  async withdraw(scope: TenantScope, id: string, { by, reason }: { readonly by: ActorRef; readonly reason: string }): Promise<void> {
    if (!(await this.storage.documents.delete(scope, ANSWERS, checkId(id)))) throw refusal('unknown_source', 'there is no such answer', ErrorCodes.NOT_FOUND);
    await this.library.note(scope, 'answer.withdrawn', by, id, { reason: reason.slice(0, 200) });
  }

  /** Answers as a bundle carries them: their sources by name, because versions are made where they are used. */
  async exported(scope: TenantScope): Promise<readonly JsonObject[]> {
    // One that has run out, or whose source has, is still what two people approved.
    const using = inUse(await this.library.parts.shelf.all(scope), WHENEVER);
    return (await this.all(scope)).filter(({ record }) => this.#stands(record, using)).map(({ record: { id, approvedAt: _approvedAt, sources, ...value } }) => asJson({ id, ...value, sources: sources.map((source) => source.id) }));
  }

  checkExport(item: unknown): { readonly id: string; readonly value: Omit<AnswerValue, 'sources'>; readonly sources: readonly string[] } {
    const { id, sources, ...rest } = onlyKeys(item, 'an answer of a bundle', ['id', 'locale', 'questions', 'text', 'labels', 'expiresAt', 'sources']);
    if (!Array.isArray(sources)) throw wrong('an answer names its sources');
    const { sources: _none, ...value } = checkAnswer({ ...rest, sources: [] });
    return { id: checkId(id), value, sources: sources.map(checkId) };
  }

  /** Puts an answer of a bundle in the place of the one that is there, also where it has run out since: then none is given, and not another than the bundle holds. */
  async restore(scope: TenantScope, item: unknown, by: ActorRef): Promise<void> {
    const { id, value, sources } = this.checkExport(item);
    await this.use(scope, await this.proposal(scope, id, { ...value, sources }, WHENEVER), by, WHENEVER);
  }
}
