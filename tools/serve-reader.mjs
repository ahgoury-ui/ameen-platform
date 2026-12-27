/**
 * Starts the program that reads documents and pictures where there is no network (decision 0097).
 * It is given a socket and nothing else: no database, no secret, no setting of the platform.
 * Usage: node tools/serve-reader.mjs
 *   READER_SOCKET   where it listens; the servers of the machine have the same path
 *   READER_MODELS   directory with the files pictures are read with (npm run models:fetch). Without it no picture is read
 *   READER_AT_ONCE  how many documents are read at the same time (3)
 * It ends with 1 where its network is open or the system sets no limit on its memory.
 */
import { createLog, startReader } from '@ameen/server';

const { READER_SOCKET: socketPath, READER_MODELS: models, READER_AT_ONCE: many = '3', LOG_LEVEL: level } = process.env;
const log = createLog({ level: level === 'warn' || level === 'error' ? level : 'info', service: 'ameen-reader' });
try {
  if (!socketPath) throw new Error('READER_SOCKET must name the socket');
  if (!/^([1-9]|[12]\d|3[0-2])$/.test(many)) throw new Error('READER_AT_ONCE must be a whole number from 1 to 32');
  const service = await startReader({ socketPath, atOnce: Number(many), log, ...(models ? { models } : {}) });
  const stop = () => void service.stop().then(() => (log('info', 'reader.stopped'), process.exit(0)));
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
} catch (error) {
  console.error(`serve-reader: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
