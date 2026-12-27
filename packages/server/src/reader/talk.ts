/**
 * How a server and a reader in a closed place speak, over a socket that is a file (decision 0097).
 * The reader says first whether its network is closed; only then is a document given to it.
 *
 *   reader:  {"reader":1,"closed":true}\n
 *   server:  {"kind":"document","size":…,"limits":{…},"told":{…}}\n and the bytes
 *   reader:  a line with a length, and so many bytes of JSON: how the reading ended
 */
export const SPEECH = 1;
export type Kind = 'document' | 'picture';

export interface Wanted {
  readonly kind: Kind;
  /** Bytes of the document. */
  readonly size: number;
  readonly limits: { readonly timeoutMs: number; readonly memoryMb: number; readonly maxAnswerBytes: number };
  readonly told: object;
}

/** What is put around an answer to say how the reading ended. */
export const AROUND_BYTES = 256;
/** A greeting, and the line that says what comes. */
const MOST_LINE = 65_536;

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Collects what comes until there is a line, and gives it with what came after it. Throws when there is none within reason. */
export class FirstLine {
  readonly #parts: Buffer[] = [];
  #held = 0;

  take(part: Buffer): { readonly line: Plain; readonly rest: Buffer } | undefined {
    this.#parts.push(part);
    this.#held += part.length;
    const end = part.indexOf(10);
    if (end < 0) {
      if (this.#held > MOST_LINE) throw new Error('no line');
      return undefined;
    }
    const all = Buffer.concat(this.#parts.splice(0));
    const at = this.#held - part.length + end;
    if (at > MOST_LINE) throw new Error('a line too long');
    const line: unknown = JSON.parse(all.subarray(0, at).toString('utf8'));
    if (!isPlain(line)) throw new Error('not a line of ours');
    return { line, rest: all.subarray(at + 1) };
  }
}

export const greeting = (closed: boolean): string => `${JSON.stringify({ reader: SPEECH, closed })}\n`;
/** Whether whoever speaks is a reader of ours that says its network is closed. */
export const isClosedReader = ({ reader, closed }: Plain): boolean => reader === SPEECH && closed === true;

const within = (value: unknown, least: number, most: number): value is number => Number.isSafeInteger(value) && (value as number) >= least && (value as number) <= most;

/** No document and no page of one is larger, and no answer: the limits of the server are lower. */
export const MOST_BYTES = 64 * 1024 * 1024;

export function wantedOf(line: Plain): Wanted {
  const { kind, size, limits, told } = line;
  if ((kind !== 'document' && kind !== 'picture') || !within(size, 0, MOST_BYTES) || !isPlain(limits) || !isPlain(told)) throw new Error('not a request of ours');
  const { timeoutMs, memoryMb, maxAnswerBytes } = limits;
  if (!within(timeoutMs, 1, 300_000) || !within(memoryMb, 1, 8192) || !within(maxAnswerBytes, 1, MOST_BYTES)) throw new Error('not limits of ours');
  return { kind, size, limits: { timeoutMs, memoryMb, maxAnswerBytes }, told };
}
