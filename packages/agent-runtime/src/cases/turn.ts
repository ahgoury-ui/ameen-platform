/** The case of the customer a turn is of: what the turn adds to it, and what its answer says of it. */
import { ErrorCodes, publicMessageFor, type Tenant, type TenantScope, type TurnRequest } from '@ameen/kernel';
import { replaceTold } from '../act.js';
import type { Findings } from '../intake.js';
import { say } from '../messages.js';
import { localized } from '../text.js';
import type { Part, TurnContext } from '../types.js';
import type { Asked, Cases, Handed, Whose } from './cases.js';
import { hasRoom } from './fold.js';
import { answerLine, customerLine, messageOf, type Message } from './history.js';
import type { HandoffSettings } from './settings.js';
import type { CaseEvent, CaseState, Deed, Line } from './types.js';
import { fetched, shownOf, sureOf, type Found, type Shown } from './view.js';

export interface OfTurn {
  readonly scope: TenantScope;
  readonly tenant: Tenant;
  readonly request: TurnRequest;
  readonly turnId: string;
  readonly sessionKey: string;
  readonly settings: HandoffSettings | null;
  /** The customer's message, as the way in left it. */
  readonly message: Message;
  readonly persons: readonly string[];
  readonly stamp?: string;
}

/** Everyone a customer counts as in a turn: themselves, whoever speaks for them, and the person behind that. */
export function personsIn({ customer, actor, principal }: Pick<TurnRequest, 'customer' | 'actor' | 'principal'>): string[] {
  const all = [customer.id, actor?.id, actor?.onBehalfOf?.id, principal?.id, principal?.responsible?.id];
  return [...new Set(all.filter((id): id is string => typeof id === 'string'))];
}

const inPerson = ({ customer, actor }: Pick<TurnRequest, 'customer' | 'actor'>): boolean => actor === undefined || (actor.kind === 'customer' && actor.id === customer.id && actor.onBehalfOf === undefined);

/** The way to people for a turn. Nothing for a tenant that never named a queue: then nothing more is read and nothing more is kept. */
export async function caseOfTurn(cases: Cases, { scope, tenant, request, findings, turnId, startedAt, session, stamp }: Pick<OfTurn, 'scope' | 'tenant' | 'request' | 'turnId' | 'stamp'> & { readonly findings: Findings; readonly startedAt: number; readonly session: { readonly key: string } }): Promise<{ readonly cases?: CaseOfTurn }> {
  const { settings, version } = await cases.settings(scope);
  if (version === 0) return {};
  const said = messageOf(request.input, findings, new Date(startedAt).toISOString(), request.customer.authLevel);
  // Whoever reads it must see when it is not the customer who writes.
  const message = inPerson(request) ? said : { ...said, marks: [...(said.marks ?? []), 'not_in_person'] };
  const found = await cases.store.of(scope, cases.store.keyOf(scope, request.customer.id, cases.nameOf(scope, request.sessionId)));
  return { cases: new CaseOfTurn(cases, { scope, tenant, request, turnId, sessionKey: session.key, settings, message, persons: personsIn(request), ...(stamp === undefined ? {} : { stamp }) }, found) };
}

export class CaseOfTurn {
  readonly cases: Cases;
  readonly of: OfTurn;
  /** The case that was open when the turn began. */
  readonly before: CaseState | undefined;
  /** This turn said itself that something was given to people, so its answer needs no word more on where it stands. */
  handed: Handed | undefined;
  /** Those that ended and still have something to say. */
  readonly ended: readonly CaseState[];
  /** The turn was not the assistant's to answer. */
  aside = false;
  /** The end of the case that this turn's own answer says. */
  left: string | undefined;

  constructor(cases: Cases, of: OfTurn, { open, ended }: Found) {
    this.cases = cases;
    this.of = of;
    this.before = open;
    this.ended = ended;
  }

  /** Whether the customer speaks themselves, and nobody for them. */
  get inPerson(): boolean {
    return inPerson(this.of.request);
  }

  /** What the customer is given beside the answer: where their request stands, and what people wrote. */
  async shown(locale: string, again = false): Promise<Shown> {
    const { scope, request: { customer, sessionId } } = this.of;
    const { store } = this.cases;
    const found = await store.of(scope, store.keyOf(scope, customer.id, this.cases.nameOf(scope, sessionId)));
    return sureOf(this.cases, scope, shownOf(found, { level: customer.authLevel, locale, ...(this.left === undefined ? {} : { without: this.left }) }), !again);
  }

  /** After the answer was given back. */
  async fetched({ given }: Shown): Promise<void> {
    await fetched(this.cases, this.of.scope, given);
  }

  get line(): Line {
    return customerLine(this.of.turnId, this.of.message);
  }

  whose(locale: string): Whose {
    const { request: { customer, channel, sessionId }, sessionKey, stamp, persons } = this.of;
    return { ...(customer.id === undefined ? {} : { customerId: customer.id }), persons, level: customer.authLevel, locale, session: sessionId, sessionKeys: [sessionKey], channel, ...(stamp === undefined ? {} : { stamp }) };
  }

  async handOn(asked: Omit<Asked, 'message'>, locale: string): Promise<Handed> {
    this.handed = await this.cases.handOn(this.of.scope, this.of.tenant, { ...asked, message: this.line }, this.whose(locale));
    return this.handed;
  }

  /** What stands at the end of an answer while the case waits. Nothing when the turn has said it, or the case is no longer waiting. */
  async standing(locale: string): Promise<{ readonly text: string; readonly state: CaseState } | undefined> {
    if (!this.before || this.handed || this.before.phase !== 'waiting') return undefined;
    const { scope, tenant, settings } = this.of;
    const state = await this.cases.store.read(scope, this.before.id).catch(() => undefined);
    if (state?.phase !== 'waiting') return undefined;
    const text = hasRoom(state, 'customer', this.of.message.text) ? await this.cases.standing(scope, tenant, state, 'caseWaits', locale, settings) : say('caseNoRoom', locale);
    return { text, state };
  }

  /** After the answer was kept: the message and the answer are on the case that waits, or was taken in the meantime. The message stands there too when only it fits, as the customer was told. A case that has ended meanwhile takes nothing more. */
  async noteAnswer(text: string, deeds: readonly Deed[]): Promise<void> {
    const id = this.handed?.caseId ?? this.before?.id;
    if (id === undefined || this.aside) return;
    const answer = answerLine(this.of.turnId, text, this.cases.at(), this.of.message.level, deeds);
    await this.cases.change(this.of.scope, id, (state) => {
      if (state.phase === 'closed') return undefined;
      const missing = [this.line, answer].filter((line) => line.text !== '' && !state.lines.some(({ key }) => key === line.key));
      const [first, second] = missing;
      if (!first || !hasRoom(state, first.from, first.text)) return undefined;
      const both = second && hasRoom({ lines: [...state.lines, { ...first, sequence: state.sequence }], chars: state.chars + first.text.length }, second.from, second.text);
      return (both ? missing : [first]).map((data): CaseEvent => ({ type: 'line', data }));
    });
  }
}

/**
 * Brings to people what the gateway sent to one, or the customer asked one for, and puts into the answer what became of that. It
 * is one step of the turn's record: a turn that is taken up again says the same.
 */
export async function handedOver(ctx: TurnContext, parts: readonly Part[]): Promise<Part[]> {
  const first = parts.find(({ passOn }) => passOn);
  if (!first) return [...parts];
  const [one, ...also] = parts.flatMap(({ passOn }) => (passOn ? [passOn] : [])).map(({ why, queue, action, receipt }) =>
    ({ why, ...(queue === undefined ? {} : { queue }), about: { turn: ctx.turnId, ...(action === undefined ? {} : { action }), ...(receipt === undefined ? {} : { receipt }) } }));
  if (!one) return [...parts];
  const told = (await ctx.journal.step('case', async () => {
    const asked = { seed: ctx.turnId, ...one, ...(also.length === 0 ? {} : { also }) };
    const { how, text, caseId } = ctx.cases ? await ctx.cases.handOn(asked, ctx.locale) : { how: 'nobody' as const, text: say('nobodyTold', ctx.locale), caseId: undefined };
    return { how, text, ...(caseId === undefined ? {} : { caseId }) };
  })) as unknown as Handed;
  if (ctx.cases) ctx.cases.handed = told;
  return parts.map((part) => {
    if (!part.passOn) return part;
    const { passOn, ...rest } = part;
    const title = part.route.action ? localized(part.route.action.title, ctx.locale) || part.route.action.id : '';
    const about = passOn.why === 'policy' ? say('escalated', ctx.locale, { title }) : '';
    // Somebody who asked for a person and got none was not passed on. What policy keeps for a person is, whoever hears of it.
    const none = passOn.why === 'asked' && told.caseId === undefined;
    const next: Part = { ...rest, acted: !none || part.acted === true, ...(none ? { outcome: 'failed', status: 'failed', error: { code: ErrorCodes.UNAVAILABLE, message: publicMessageFor(ErrorCodes.UNAVAILABLE), retryable: false } } : {}), text: [about, ...(part === first ? [told.text] : [])].filter((text) => text !== '').join(' ') };
    // A sentence of the engine with the title of a queue and a count: said as it stands.
    ctx.fixed.add(next.text);
    replaceTold(ctx, part, next);
    return next;
  });
}
