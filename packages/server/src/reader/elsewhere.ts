/**
 * Has a document read by the reader in its closed place, and not here (decision 0097). Whatever goes
 * wrong on the way, the document is not read on this side instead: that would be the open network again.
 */
import { connect } from 'node:net';
import { Answer, ENDED, type Outcome, type ProcessLimits, type Running, type Start } from './process.js';
import { AROUND_BYTES, FirstLine, isClosedReader, type Kind } from './talk.js';

/** A reader that is busy greets nobody. After so long, whoever waits is told to come again. */
const GREETED_WITHIN_MS = 30_000;
/** The reader ends what takes too long. When even that is not heard of, it is taken for gone. */
const BEYOND_MS = 10_000;

/** The reader is ours, and still what it says is held to its form: it stands where documents of strangers are open. */
function outcomeOf(value: unknown): Outcome {
  if (typeof value !== 'object' || value === null) return { ended: 'nonsense' };
  const said = value as Record<string, unknown>;
  if (Object.keys(said).length === 1 && 'answer' in said) return { answer: said['answer'] };
  const [ended, code] = [ENDED.find((one) => one === said['ended']), said['code']];
  if (ended === undefined || (code !== undefined && !Number.isSafeInteger(code))) return { ended: 'nonsense' };
  return { ended, ...(code === undefined ? {} : { code: code as number }) };
}

function readElsewhere(path: string, kind: Kind, limits: ProcessLimits, told: object, bytes: Uint8Array): Running {
  const socket = connect(path);
  let settle: (outcome: Outcome) => void = () => undefined;
  const outcome = new Promise<Outcome>((resolve) => (settle = resolve));
  const over = (one: Outcome): void => {
    settle(one);
    clearTimeout(timer);
    socket.destroy();
  };
  let timer = setTimeout(() => over({ ended: 'no_start' }), GREETED_WITHIN_MS);
  const first = new FirstLine();
  const answer = new Answer(limits.maxAnswerBytes + AROUND_BYTES);
  let greeted = false;
  const greet = (part: Buffer): void => {
    const said = first.take(part);
    if (!said) return;
    // Nothing of a document goes to a reader that does not say that its network is closed.
    if (!isClosedReader(said.line) || said.rest.length > 0) return over({ ended: 'no_start' });
    greeted = true;
    clearTimeout(timer);
    timer = setTimeout(() => over({ ended: 'timeout' }), limits.timeoutMs + BEYOND_MS);
    socket.write(`${JSON.stringify({ kind, size: bytes.length, limits, told })}\n`);
    socket.write(bytes);
  };
  const listen = (part: Buffer): void => {
    const found = answer.take(part);
    if (found) over('answer' in found ? outcomeOf(found.answer) : found);
  };
  socket.on('data', (part: Buffer) => {
    try {
      if (greeted) listen(part);
      else greet(part);
    } catch {
      over({ ended: greeted ? 'nonsense' : 'no_start' });
    }
  });
  const gone = new Promise<void>((resolve) => {
    // How the connection ended is told by what came before: a reader that is gone began nothing, or fell over with the document.
    socket.on('error', () => undefined);
    socket.on('close', () => {
      over({ ended: greeted ? 'crash' : 'no_start' });
      resolve();
    });
  });
  return { outcome, gone, end: () => over({ ended: 'closed' }) };
}

/** `path`: the socket of the reader, a file that this process may open and others may not. */
export const elsewhere = (path: string, kind: Kind): Start => (limits, told, bytes) => readElsewhere(path, kind, limits, told, bytes);
