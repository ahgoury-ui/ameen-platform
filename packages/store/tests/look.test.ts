import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import type { StreamKey } from '../src/changes.js';
import { ChangeLook } from '../src/postgres/look.js';
import type { SqlTx, SqlValue } from '../src/sql/database.js';

/** A database with 300 changed streams that manages only so many rows before its statement timeout. */
function slowDatabase(manages: number): { read: <T>(work: (tx: SqlTx) => Promise<T>) => Promise<T>; asked: number[] } {
  const asked: number[] = [];
  const row = (n: number): object => ({ tenantId: 't', stream: `s${n}`, sequence: 1, position: String(n), wanted: true });
  const all = async (sql: string, params: readonly SqlValue[]): Promise<object[]> => {
    if (sql.includes('server_timeline')) return [{ timeline: '00000001', snapshot: '1000:1000:' }];
    const size = sql.includes('stream_heads') ? (params[1] as string[]).length : Number(params[4]);
    asked.push(size);
    if (size > manages) throw new PlatformError(ErrorCodes.TIMEOUT, 'the database took too long');
    if (sql.includes('stream_heads')) return (params[2] as string[]).map((stream) => ({ tenantId: 't', stream, sequence: 1 }));
    const from = Number(params[5]);
    return Array.from({ length: Math.min(size, 300 - from) }, (_, index) => ({ ...row(from + index + 1), place: index + 1 }));
  };
  return { read: (work) => work({ all } as unknown as SqlTx), asked };
}

test('a look that the database breaks off is tried with less until it gets through, and nothing is lost', async () => {
  for (const manages of [1, 40, 1_000]) {
    const database = slowDatabase(manages);
    const looker = new ChangeLook(database.read);
    let cursor: string | undefined = '{"timeline":"00000001","since":"500:500:"}';
    const seen: string[] = [];
    let failures = 0;
    for (let more = true; more; ) {
      try {
        const look = await looker.look(cursor, [], ['']);
        seen.push(...look.grown.map(({ stream }) => stream));
        ({ cursor, more } = look);
      } catch (error) {
        assert.equal((error as PlatformError).code, ErrorCodes.TIMEOUT);
        failures += 1;
        assert.ok(failures < 1_000);
      }
    }
    assert.deepEqual(seen, Array.from({ length: 300 }, (_, n) => `s${n + 1}`));
  }
});

test('the streams of subscribers are asked for in portions, too', async () => {
  const streams: StreamKey[] = Array.from({ length: 2_500 }, (_, n) => ['t', `s${n}`]);
  const database = slowDatabase(1_000);
  assert.equal((await new ChangeLook(database.read).look(undefined, streams, [])).heads.length, 2_500);
  assert.deepEqual(database.asked, [1_000, 1_000, 500]);
});
