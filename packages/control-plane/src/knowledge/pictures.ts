/** What was read from pictures, beside the pictures: the figures a person compares, the places that were not read, and the file itself (decision 0085). */
import { ErrorCodes, PlatformError, type JsonObject, type TenantScope } from '@ameen/kernel';
import type { SourceRecord, Version } from '@ameen/knowledge';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import type { Call } from '../route.js';

/** `active`: the one in use. Otherwise the one that waits, where one does. */
export const versionOf = ({ active, waiting }: SourceRecord, wanted: string | undefined): Version | null => (wanted === 'active' ? active : (waiting ?? active));

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

function figuresOf(given: JsonObject | undefined): { readonly id: string; readonly text: string }[] {
  return Object.entries(given ?? {}).map(([id, text]) => {
    if (typeof text !== 'string') throw invalid('a figure is named by its number, with its text');
    return { id, text };
  });
}

export function pictureHandlers({ knowledge: { library } }: ControlPlaneDeps) {
  const gone = (): PlatformError => new PlatformError(ErrorCodes.NOT_FOUND, 'knowledge: there is no such picture here', { details: { reason: 'unknown_source' } });
  const versionIn = async ({ scope, params, input }: Call): Promise<Version> => {
    const version = versionOf((await library.parts.shelf.need(scope, params['id'] as string)).record, input.optionalText('version'));
    if (!version?.scanned) throw gone();
    return version;
  };

  return {
    async scannedOf(scope: TenantScope, source: string, version: Version): Promise<object | null> {
      const { scanned } = version;
      if (!scanned) return null;
      const marks = await library.scans?.marks(scope, source, version);
      const confirmed = new Set(scanned.confirmed);
      return {
        pages: scanned.pages, notRead: scanned.notRead, figures: scanned.figures, open: scanned.open, struck: scanned.struck.length,
        // Where the text came with a bundle, or pictures are no longer read here, there is nothing to look at.
        marks: marks ? { pages: marks.pages, figures: marks.figures.map((figure) => ({ ...figure, confirmed: confirmed.has(figure.id) })), gaps: marks.gaps } : null,
      };
    },

    async page(call: Call): Promise<object> {
      const [version, page] = [await versionIn(call), call.input.integer('page')];
      const bytes = await library.scans?.page(call.scope, call.params['id'] as string, version, page);
      if (!bytes) throw gone();
      return { version: version.id, page, type: 'image/png', picture: base64(bytes) };
    },

    async original(call: Call): Promise<object> {
      const version = await versionIn(call);
      const bytes = await library.scans?.original(call.scope, call.params['id'] as string, version);
      if (!bytes) throw gone();
      return { version: version.id, name: version.terms.origin.kind === 'file' ? version.terms.origin.name : version.terms.title, format: version.format, data: base64(bytes) };
    },

    async compare({ scope, params, input, by }: Call): Promise<void> {
      const { scans } = library;
      if (!scans) throw gone();
      await scans.compared(scope, params['id'] as string, { version: input.text('version'), right: figuresOf(input.has('right') ? input.json('right') : undefined), wrong: figuresOf(input.has('wrong') ? input.json('wrong') : undefined), by: actorOf(by) });
    },
  };
}
