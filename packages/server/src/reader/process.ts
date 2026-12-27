/** One document in one process: started for it, given it, and gone after it, whatever happens. */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface Program {
  readonly entry: string;
  /** Files and directories it may open. Everything else is closed to it. */
  readonly files: readonly string[];
}

export interface ProcessLimits {
  readonly timeoutMs: number;
  /** All it may hold. */
  readonly memoryMb: number;
  /** Of what it says, the first line included. */
  readonly maxAnswerBytes: number;
}

/** How a process ended that gave no answer. */
export const ENDED = ['timeout', 'crash', 'memory', 'flood', 'nonsense', 'no_start', 'closed'] as const;
export type Ended = (typeof ENDED)[number];
export type Outcome = { readonly answer: unknown } | { readonly ended: Ended; readonly code?: number };

const MEBI = 1024 * 1024;
/** The exit code by which the reader says that it was about to hold too much; see `alone.ts` of the knowledge package. */
const EXIT_MEMORY = 71;
/** By these the shell says that it could not start what it was given. */
const NOT_STARTED = [126, 127];
/** A process that was told to end and is still there after this long is counted out, so that no other waits for it for ever. */
const GONE_MS = 5000;
/** How often its memory is looked at, where the system says it. */
const LOOK_MS = 100;

/** Nothing of the server's own surroundings. Windows adds what it finds missing of these, so they are there and empty. */
const NOTHING: NodeJS.ProcessEnv = process.platform === 'win32' ? Object.fromEntries(['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'PATH', 'TEMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE'].map((name) => [name, ''])) : {};

const living = new Set<ChildProcess>();
process.on('exit', () => {
  for (const child of living) child.kill('SIGKILL');
});

export function argumentsFor({ entry, files }: Program, memoryMb: number): string[] {
  return [
    // No file but its own code, no other process, no worker, no native code, no inspector.
    '--permission', ...files.map((file) => `--allow-fs-read=${file}`), '--no-addons', '--disallow-code-generation-from-strings', '--disable-proto=delete',
    // Half of all is for the heap: what is unpacked lies outside of it.
    `--max-old-space-size=${Math.max(64, Math.floor(memoryMb / 2))}`, entry,
  ];
}

/** Seconds of processor time beyond the time it may take. */
const SPARE_SECONDS = 5;
/** What it ends with when the system took it down for its processor time. */
const OVER_TIME = 'SIGXCPU';
/** The system says so first (`SIGXCPU`), and a second later it ends the process whatever that does. The words of this script are fixed. The limit and the command are given to it apart, and it becomes the command: there is no second process. */
const LIMITED = 'ulimit -c 0; ulimit -t "$2"; ulimit -S -t "$1"; shift 2; exec "$@"';
const SHELL = '/bin/sh';

/**
 * The command that starts it. On Linux the system itself ends it when it used too much processor
 * time, also when this server is no longer there to do it, and writes no image of its memory.
 * Windows ends it together with the server.
 */
export function commandFor(program: Program, { timeoutMs, memoryMb }: Pick<ProcessLimits, 'timeoutMs' | 'memoryMb'>): readonly [command: string, args: string[]] {
  const args = argumentsFor(program, memoryMb);
  if (process.platform !== 'linux' || !existsSync(SHELL)) return [process.execPath, args];
  const seconds = Math.ceil(timeoutMs / 1000) + SPARE_SECONDS;
  return [SHELL, ['-c', LIMITED, 'sh', String(seconds), String(seconds + 1), process.execPath, ...args]];
}

/** Reads what the process says: a line with a length, and so many bytes. */
export class Answer {
  readonly #parts: Buffer[] = [];
  #held = 0;
  #size: number | undefined;

  constructor(private readonly most: number) {}

  /** `undefined`: there is more to come. */
  take(part: Buffer): Outcome | undefined {
    this.#held += part.length;
    if (this.#held > this.most) return { ended: 'flood' };
    this.#parts.push(part);
    if (this.#size === undefined) {
      const all = Buffer.concat(this.#parts.splice(0));
      const end = all.subarray(0, 16).indexOf(10);
      if (end < 0) return all.length > 16 ? { ended: 'nonsense' } : void this.#parts.push(all);
      const line = all.subarray(0, end).toString('latin1');
      if (!/^\d{1,12}$/.test(line)) return { ended: 'nonsense' };
      this.#size = Number(line);
      if (this.#size > this.most) return { ended: 'flood' };
      this.#parts.push(all.subarray(end + 1));
      this.#held = all.length - end - 1;
    }
    if (this.#held < this.#size) return undefined;
    try {
      return this.#held > this.#size ? { ended: 'nonsense' } : { answer: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(this.#parts))) as unknown };
    } catch {
      return { ended: 'nonsense' };
    }
  }
}

/** Linux says what a process holds, and takes a hint which one to end first when memory runs out. Elsewhere the process looks at itself. */
function watchMemory(child: ChildProcess, most: number, onOver: () => void): () => void {
  if (process.platform !== 'linux' || child.pid === undefined) return () => undefined;
  const at = `/proc/${child.pid}`;
  writeFile(`${at}/oom_score_adj`, '1000').catch(() => undefined);
  const timer = setInterval(() => {
    readFile(`${at}/status`, 'latin1').then((status) => {
      if (Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1] ?? 0) * 1024 > most) onOver();
    }, () => undefined);
  }, LOOK_MS);
  return () => clearInterval(timer);
}

export interface Running {
  readonly outcome: Promise<Outcome>;
  /** Settles when the process is no longer there. */
  readonly gone: Promise<void>;
  end(): void;
}

/** Begins to read one document, wherever that is done. */
export type Start = (limits: ProcessLimits, told: object, bytes: Uint8Array) => Running;

/** `told` is what the process is told before the document. */
export function readInProcess(program: Program, limits: ProcessLimits, told: object, bytes: Uint8Array): Running {
  const child = spawn(...commandFor(program, limits), { env: NOTHING, cwd: dirname(program.entry), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, detached: false });
  living.add(child);
  const answer = new Answer(limits.maxAnswerBytes);
  let settle: (outcome: Outcome) => void = () => undefined;
  const outcome = new Promise<Outcome>((resolve) => (settle = resolve));
  // The first outcome counts, and with it the process has nothing left to do.
  const over = (one: Outcome): void => {
    settle(one);
    clearTimeout(timer);
    stopWatching();
    child.kill('SIGKILL');
  };
  const timer = setTimeout(() => over({ ended: 'timeout' }), limits.timeoutMs);
  const stopWatching = watchMemory(child, limits.memoryMb * MEBI * 1.1, () => over({ ended: 'memory' }));
  const gone = new Promise<void>((resolve) => {
    const left = (): void => (living.delete(child), resolve());
    child.on('error', () => (over({ ended: 'no_start' }), child.pid === undefined && left()));
    child.on('close', (code, signal) => {
      over(signal === OVER_TIME ? { ended: 'timeout' }  : code === EXIT_MEMORY ? { ended: 'memory' } : NOT_STARTED.includes(code ?? 0) ? { ended: 'no_start' } : { ended: 'crash', ...(code === null ? {} : { code }) });
      left();
    });
    void outcome.then(() => setTimeout(resolve, GONE_MS).unref());
  });
  child.stdout?.on('data', (part: Buffer) => {
    const found = answer.take(part);
    if (found) over(found);
  });
  child.stdout?.on('error', () => undefined);
  // A process that ended before it took everything: how it ended is what counts.
  child.stdin?.on('error', () => undefined);
  child.stdin?.write(`${JSON.stringify(told)}\n`);
  child.stdin?.write(bytes);
  return { outcome, gone, end: () => over({ ended: 'closed' }) };
}

/** Read by a process of this server. */
export const here = (program: Program): Start => (limits, told, bytes) => readInProcess(program, limits, told, bytes);
