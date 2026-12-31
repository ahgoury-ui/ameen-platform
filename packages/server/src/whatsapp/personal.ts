/** What a request about personal data reaches here: by the id of a line, and by that of a customer who signed in on one. */
import type { DataSubjectSource, JsonObject, TenantScope } from '@ameen/kernel';
import type { Inbox } from './inbox.js';
import { isLine, type People } from './people.js';
import type { Sending } from './sender.js';

export function whatsappSource({ people, inbox, sender }: { readonly people: People; readonly inbox: Pick<Inbox, 'collect' | 'forget'>; readonly sender: Pick<Sending, 'collect' | 'forget'> }): DataSubjectSource {
  const linesOf = async (scope: TenantScope, subjectId: string): Promise<readonly string[]> => (isLine(subjectId) ? [subjectId] : people.linesOf(scope, subjectId));
  const iso = (at: number): string => new Date(at).toISOString();
  return {
    name: 'whatsapp',
    async collect(scope, subjectId) {
      const found: JsonObject[] = [];
      for (const line of await linesOf(scope, subjectId)) {
        const [person, items, sent] = [await people.get(scope, line), await inbox.collect(scope, line), await sender.collect(scope, line)];
        if (!person && items.length === 0 && sent.length === 0) continue;
        // Whoever signed in on somebody else's telephone is not told its number.
        const own = isLine(subjectId);
        found.push({
          line, ...(person ? { lastWroteAt: iso(person.at), locale: person.locale, ...(own && person.to.number !== undefined ? { number: person.to.number } : {}), ...(person.signedIn ? { signedIn: { since: person.signedIn.since, until: iso(person.signedIn.until) } } : {}) } : {}),
          ...(own ? { notAnsweredYet: items.map(({ at, content }) => ({ at: iso(at), ...(content.kind === 'text' ? { text: content.text } : { kind: content.kind }) })) } : {}),
          sent: sent.map(({ state, at }) => ({ at: iso(at), state })),
        });
      }
      return found;
    },
    async erase(scope, subjectId) {
      let gone = 0;
      for (const line of await linesOf(scope, subjectId)) gone += (await people.forget(scope, line)) + (await inbox.forget(scope, line)) + (await sender.forget(scope, line));
      return gone;
    },
  };
}
