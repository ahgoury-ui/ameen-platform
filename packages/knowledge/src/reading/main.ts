/**
 * The program of the process that reads one document and ends. It takes from its input one line of
 * JSON that says what comes, and then the bytes of the document; it gives one line with the length
 * of its answer, and then the answer. Nothing else is said to anybody, whatever goes wrong.
 */
import { closeNetwork, limitMemory, silence, withoutWebAssembly, EXIT_LEFT_ALONE } from './alone.js';
import type { ReadRequest } from './port.js';
import { readDocument } from './read.js';
import { Refused } from './refused.js';

/** What the process is told of a document. The tenant is not in it. */
export interface Told extends Omit<ReadRequest, 'bytes'> {
  readonly size: number;
  /** Bytes this process may hold in all. */
  readonly maxMemory: number;
}

let answered = false;

/** Says one thing and ends. A fault that comes after it, of what a document left running, changes nothing. */
function answer(value: unknown): void {
  if (answered) return;
  answered = true;
  const text = Buffer.from(JSON.stringify(value), 'utf8');
  process.stdout.write(`${text.length}\n`);
  process.stdout.write(text, () => process.exit(0));
}

async function work(told: Told, bytes: Uint8Array): Promise<void> {
  try {
    limitMemory(told.maxMemory);
    answer(await readDocument({ ...told, bytes }));
  } catch (error) {
    // Anything else is a fault of the reader that a document brought about. It says no more than that.
    answer({ refused: error instanceof Refused ? error.details.reason : 'reading_failed' });
  }
}

silence();
closeNetwork();
withoutWebAssembly();
process.on('uncaughtException', () => answer({ refused: 'reading_failed' }));

const parts: Buffer[] = [];
let [held, told]: [number, Told | undefined] = [0, undefined];
process.stdin.on('data', (part: Buffer) => {
  parts.push(part);
  held += part.length;
  if (!told) {
    const all = Buffer.concat(parts.splice(0));
    const end = all.indexOf(10);
    parts.push(end < 0 ? all : all.subarray(end + 1));
    if (end < 0) return;
    told = JSON.parse(all.subarray(0, end).toString('utf8')) as Told;
    held = all.length - end - 1;
  }
  if (held !== told.size) return;
  held = -1;
  void work(told, new Uint8Array(Buffer.concat(parts.splice(0))));
});
// The server keeps this open for as long as it waits for an answer.
process.stdin.on('end', () => process.exit(EXIT_LEFT_ALONE));
process.stdin.on('error', () => process.exit(EXIT_LEFT_ALONE));
