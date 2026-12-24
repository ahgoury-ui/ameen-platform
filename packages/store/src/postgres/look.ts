import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { LOOK_PAGE, type Change, type Look, type StreamKey } from '../changes.js';
import { prefixRange } from '../front/text.js';
import type { SqlTx } from '../sql/database.js';

/** Where the server cannot be told apart from another one, consumers check for themselves this often. */
const RESYNC_MS = 60_000;

/**
 * What was reported so far: everything the snapshot `since` can see. While a report is under way it
 * also has `through`, the snapshot up to which it goes, and the last row that was read.
 */
interface Cursor {
  /** Of the server, `null` when unknown. A snapshot means nothing on another timeline. */
  readonly timeline: string | null;
  readonly since: string;
  readonly through?: string;
  readonly after?: readonly [position: string, stream: string, tenantId: string];
}

interface Moment {
  readonly timeline: string | null;
  readonly snapshot: string;
}

interface PageRow extends Change {
  readonly position: string;
  readonly wanted: boolean;
  readonly place: number;
}

const NOW = 'SELECT server_timeline() AS timeline, pg_current_snapshot()::text AS snapshot';
const HEADS = 'SELECT changed_tenant AS "tenantId", changed_stream AS "stream", changed_sequence AS "sequence" FROM stream_heads($1, $2, $3)';
const PAGE = `SELECT changed_tenant AS "tenantId", changed_stream AS "stream", changed_sequence AS "sequence", changed_position::text AS "position", changed_wanted AS "wanted", changed_place AS "place"
  FROM changed_streams($1, $2, $3, $4, $5, $6, $7, $8)`;

/** The number that the next transaction had when the snapshot was taken: `xmin:xmax:...`. */
const nextOf = (snapshot: string): bigint => BigInt(snapshot.split(':')[1] ?? 0);

/**
 * Finds out what changed since the last look: whatever its snapshot could not see yet, by the
 * transaction that wrote it. That is exact, in whatever order transactions commit. It goes page by
 * page, so that no look is long; one that the database breaks off is tried again with less.
 */
export class ChangeLook {
  #page = LOOK_PAGE;
  /** When consumers last started from what was then the present. */
  #synced = 0;

  constructor(
    /** Runs in one transaction that sees one moment of the database. */
    private readonly read: <T>(work: (tx: SqlTx) => Promise<T>) => Promise<T>,
    private readonly resyncMs = RESYNC_MS,
  ) {}

  async look(cursor: string | undefined, streams: readonly StreamKey[], prefixes: readonly string[]): Promise<Look> {
    try {
      const look = await this.read((tx) => this.#look(tx, cursor === undefined ? undefined : (JSON.parse(cursor) as Cursor), streams, prefixes));
      this.#page = Math.min(LOOK_PAGE, this.#page * 2);
      return look;
    } catch (error) {
      if (error instanceof PlatformError && error.code === ErrorCodes.TIMEOUT) this.#page = Math.max(1, Math.floor(this.#page / 4));
      throw error;
    }
  }

  async #look(tx: SqlTx, cursor: Cursor | undefined, streams: readonly StreamKey[], prefixes: readonly string[]): Promise<Look> {
    const [now] = (await tx.all<Moment>(NOW, [])) as [Moment];
    if (!cursor || !this.#isUsable(cursor, now)) {
      const heads = await this.#heads(tx, null, streams);
      this.#synced = performance.now();
      return { cursor: JSON.stringify({ timeline: now.timeline, since: now.snapshot }), heads, grown: [], more: false, resync: cursor !== undefined };
    }
    const { since, through = now.snapshot, after } = cursor;
    const heads = after ? [] : await this.#heads(tx, since, streams);
    const ranges = prefixes.map(prefixRange);
    const page = prefixes.length === 0 ? [] : await tx.all<PageRow>(PAGE, [since, through, ranges.map(([from]) => from), ranges.map(([, until]) => until), this.#page, ...(after ?? ['0', '', ''])]);
    const last = page.at(-1);
    const more = last?.place === this.#page;
    const next: Cursor = more ? { timeline: now.timeline, since, through, after: [last.position, last.stream, last.tenantId] } : { timeline: now.timeline, since: through };
    return { cursor: JSON.stringify(next), heads, grown: page.filter(({ wanted }) => wanted), more, resync: false };
  }

  /** After a failover the server may give out transaction numbers again that the cursor counts as seen. */
  #isUsable({ timeline, since, through = since }: Cursor, now: Moment): boolean {
    if (timeline !== now.timeline || nextOf(now.snapshot) < nextOf(through)) return false;
    return timeline !== null || performance.now() - this.#synced < this.resyncMs;
  }

  async #heads(tx: SqlTx, since: string | null, streams: readonly StreamKey[]): Promise<Change[]> {
    const heads: Change[] = [];
    for (let from = 0; from < streams.length; from += this.#page) {
      const some = streams.slice(from, from + this.#page);
      heads.push(...(await tx.all<Change>(HEADS, [since, some.map(([tenantId]) => tenantId), some.map(([, stream]) => stream)])));
    }
    return heads;
  }
}
