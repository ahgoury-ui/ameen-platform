/** What a request about personal data reaches here: the calls in which a customer signed in, and the digits the site showed them. */
import type { DataSubjectSource, JsonObject, KeyValueStore } from '@ameen/kernel';
import { CALL_MARK, CODES, CODE_MARK, type Records } from './record.js';

export function callsSource({ records, kv }: { readonly records: Pick<Records, 'get' | 'forget' | 'linked'>; readonly kv: Pick<KeyValueStore, 'get' | 'delete'> }): DataSubjectSource {
  const { linked } = records;
  const iso = (at: number): string => new Date(at).toISOString();
  return {
    name: 'calls',
    async collect(scope, subjectId) {
      const found: JsonObject[] = [];
      for (const name of await linked.names(scope, subjectId)) {
        if (name.startsWith(CODE_MARK)) {
          const code = (await kv.get<JsonObject>(scope, CODES, name.slice(CODE_MARK.length)))?.value;
          if (code) found.push({ digitsShownUntil: iso(Number(code['until'])) });
          continue;
        }
        const call = await records.get(scope, name.slice(CALL_MARK.length));
        // Only while it is their sign-in: what is left of the call is nobody's.
        if (call?.signedIn?.customerId === subjectId) found.push({ calledAt: iso(call.begun), locale: call.locale, signedIn: { since: call.signedIn.since, until: iso(call.signedIn.until) } });
      }
      return found;
    },
    async erase(scope, subjectId) {
      let gone = 0;
      for (const name of await linked.names(scope, subjectId)) {
        const isCode = name.startsWith(CODE_MARK);
        const key = name.slice((isCode ? CODE_MARK : CALL_MARK).length);
        // Also a call whose sign-in has ended: what was said last in it may still be theirs.
        if (isCode ? await kv.delete(scope, CODES, key) : await records.forget(scope, key)) gone += 1;
        await linked.remove(scope, subjectId, name);
      }
      return gone;
    },
  };
}
