/**
 * What may leave. Everything goes through `Cleaner`: a name that is not in the kernel's closed list
 * or a value of another form is left out and counted. Behind that stands the platform's own
 * detector of personal data, for a word that has the right form and should not be there.
 */
import { TELEMETRY_ATTRIBUTES, telemetryValue, type AttributeForm, type TelemetryAttributeName, type TelemetryAttributes } from '@ameen/kernel';
import { detectPersonalData } from '@ameen/model-gateway';
import { ADDED_PREFIX } from '@ameen/packs';
import type { LogFields } from '../log.js';

export type Value = string | number | boolean;
export type Clean = Partial<Record<TelemetryAttributeName, Value>>;

/** An action that a tenant made has a name somebody there wrote, and that can be anybody's. It leaves as one of its own, whichever it is. */
const toolOf = (id: string): string => (id.startsWith(ADDED_PREFIX) ? ADDED_PREFIX.replace(/\W+$/, '') : id);

/** Words that were looked at. They are few, so each is looked at once. */
const MOST_KNOWN = 5000;

export class Cleaner {
  #leftOut = 0;
  readonly #known = new Map<string, boolean>();

  /** How many attributes had no place on the list or not its form. In sound code: none. */
  get leftOut(): number {
    return this.#leftOut;
  }

  clean(attributes: TelemetryAttributes): Clean {
    const kept: Clean = {};
    for (const [name, value] of Object.entries(attributes) as [TelemetryAttributeName, unknown][]) {
      if (value === undefined) continue;
      const form: AttributeForm | undefined = Object.hasOwn(TELEMETRY_ATTRIBUTES, name) ? TELEMETRY_ATTRIBUTES[name] : undefined;
      const fits = form === undefined ? undefined : telemetryValue(form, value);
      if (fits === undefined || (typeof fits === 'string' && (form === 'word' || form === 'name') && this.#personal(fits, form))) this.#leftOut += 1;
      else kept[name] = name === 'gen_ai.tool.name' ? toolOf(String(fits)) : fits;
    }
    return kept;
  }

  #personal(value: string, form: 'word' | 'name'): boolean {
    const known = this.#known.get(value);
    if (known !== undefined) return known;
    // The name of a model comes from the operator's file and often ends in a date, which reads as some number.
    const found = detectPersonalData(value).some(({ kind }) => form === 'word' || kind !== 'NUMBER');
    if (this.#known.size >= MOST_KNOWN) this.#known.clear();
    this.#known.set(value, found);
    return found;
  }
}

/** The fields of the log that go to a collector, and as what. Every other field stays in the log of the process, such as a hint or the text of a refused start. */
const LOG_FIELDS: Readonly<Record<string, TelemetryAttributeName>> = {
  turnId: 'ameen.turn.id', requestId: 'ameen.request.id', count: 'ameen.count', total: 'ameen.count', inFlight: 'ameen.count', notices: 'ameen.count', since: 'ameen.since', ms: 'ameen.duration_ms', afterMs: 'ameen.duration_ms',
  counter: 'ameen.incident', stage: 'ameen.stage', queue: 'ameen.queue', ledger: 'ameen.ledger', pack: 'ameen.pack', mode: 'ameen.mode', clean: 'ameen.clean', outcome: 'ameen.outcome', how: 'ameen.outcome', format: 'ameen.format', role: 'ameen.role', store: 'ameen.store',
};

export function attributesOfLog(event: string, fields: LogFields): { readonly attributes: TelemetryAttributes; readonly tenant: string | undefined } {
  const attributes: Partial<Record<TelemetryAttributeName, Value | undefined>> = {};
  for (const [field, value] of Object.entries(fields)) {
    const name = Object.hasOwn(LOG_FIELDS, field) ? LOG_FIELDS[field] : undefined;
    if (name) attributes[name] = value;
  }
  const { reason, code, route, tenant } = fields;
  if (reason !== undefined || code !== undefined) attributes['error.type'] = reason ?? code;
  if (typeof route === 'string' && event.startsWith('models.')) attributes['ameen.model.route'] = route;
  return { attributes, tenant: typeof tenant === 'string' ? tenant : undefined };
}
