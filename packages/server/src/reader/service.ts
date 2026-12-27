/**
 * The reader in a place of its own (decision 0097): a program that reads documents and pictures for
 * the servers of this machine, where there is no network, no secret, no database and a hard limit on
 * memory. It starts one process for each document, as a server without it does (decision 0081).
 * It does not start where its network is open or its memory has no limit.
 */
import { chmodSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { READER_ENTRY, READER_FILES } from '@ameen/knowledge';
import type { Log } from '../log.js';
import { SURROUNDINGS, missingWalls, openNetwork, type Surroundings } from './network.js';
import { pictureProgram } from './pictures.js';
import { readInProcess, type Outcome, type Program, type Running } from './process.js';
import { FirstLine, greeting, wantedOf, type Wanted } from './talk.js';

export interface ReaderServiceOptions {
  /** Where the socket is made: a file only the server and this program can reach. */
  readonly socketPath: string;
  /** The files pictures are read with, as `npm run models:fetch` puts them. Without them no picture is read. */
  readonly models?: string;
  /** Documents and pictures read at the same time. Whoever comes beyond them waits. */
  readonly atOnce?: number;
  readonly log: Log;
  /** For tests, in place of what the system says. */
  readonly around?: Surroundings;
  /** For tests, in place of the programs that read. */
  readonly programs?: { readonly document?: Program; readonly picture?: Program };
}

export interface ReaderService {
  /** Ends what is read and takes nothing more. Settles when no process is left. */
  stop(): Promise<void>;
}

/** Two documents and a picture, which is what one server asks for at once by default. */
const AT_ONCE = 3;
/** Whoever was greeted says what he wants within this time. */
const ASKED_WITHIN_MS = 15_000;
const NOBODY_ELSE = 0o660;

const answerOf = (value: object): Buffer => {
  const text = Buffer.from(JSON.stringify(value), 'utf8');
  return Buffer.concat([Buffer.from(`${text.length}\n`, 'latin1'), text]);
};

/** What is given over a connection: one request and its bytes, no more. */
function takeOne(socket: Socket): Promise<{ readonly wanted: Wanted; readonly bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const first = new FirstLine();
    const parts: Buffer[] = [];
    let [held, wanted]: [number, Wanted | undefined] = [0, undefined];
    const timer = setTimeout(() => reject(new Error('nothing was asked')), ASKED_WITHIN_MS);
    const end = (run: () => void): void => {
      clearTimeout(timer);
      run();
    };
    const hold = (part: Buffer): void => {
      parts.push(part);
      held += part.length;
      if (wanted && held > wanted.size) throw new Error('more than was said');
      if (wanted && held === wanted.size) end(() => resolve({ wanted: wanted as Wanted, bytes: Buffer.concat(parts) }));
    };
    socket.on('data', (part: Buffer) => {
      try {
        if (wanted) return hold(part);
        const said = first.take(part);
        if (!said) return;
        wanted = wantedOf(said.line);
        hold(said.rest);
      } catch (error) {
        end(() => reject(error instanceof Error ? error : new Error('nonsense')));
      }
    });
    socket.once('close', () => end(() => reject(new Error('whoever asked is gone'))));
  });
}

class Service implements ReaderService {
  readonly #server: Server;
  readonly #all = new Set<Running>();
  readonly #sockets = new Set<Socket>();
  readonly #waiting: (() => void)[] = [];
  #free: number;
  #stopped = false;

  constructor(private readonly options: ReaderServiceOptions) {
    this.#free = options.atOnce ?? AT_ONCE;
    this.#server = createServer((socket) => void this.#serve(socket));
  }

  listen(): Promise<void> {
    const { socketPath } = this.options;
    // What an earlier reader left. On Windows, where only tests run this, the name is no file.
    if (process.platform !== 'win32') rmSync(socketPath, { force: true });
    return new Promise((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(socketPath, () => {
        if (process.platform !== 'win32') chmodSync(socketPath, NOBODY_ELSE);
        resolve();
      });
    });
  }

  #programFor(kind: Wanted['kind']): Program | undefined {
    const { programs = {}, models } = this.options;
    if (kind === 'document') return programs.document ?? { entry: READER_ENTRY, files: READER_FILES };
    return programs.picture ?? (models === undefined ? undefined : pictureProgram(models));
  }

  /** Where the files for pictures are is said here and not by whoever asks. */
  #told({ kind, told }: Wanted): object {
    return kind === 'picture' ? { ...told, models: this.options.models } : told;
  }

  async #read(socket: Socket): Promise<Outcome> {
    const { wanted, bytes } = await takeOne(socket);
    const program = this.#programFor(wanted.kind);
    if (!program) return { answer: { refused: 'models_missing' } };
    const running = readInProcess(program, wanted.limits, this.#told(wanted), bytes);
    this.#all.add(running);
    void running.gone.then(() => this.#all.delete(running));
    socket.once('close', () => running.end());
    if (socket.destroyed || this.#stopped) running.end();
    const outcome = await running.outcome;
    await running.gone;
    return outcome;
  }

  /** Waits for a turn. `false`: whoever asked left before it came. */
  async #turn(socket: Socket): Promise<boolean> {
    if (this.#free > 0) {
      this.#free -= 1;
      return true;
    }
    return new Promise((resolve) => {
      const come = (): void => resolve(true);
      this.#waiting.push(come);
      socket.once('close', () => {
        const at = this.#waiting.indexOf(come);
        if (at >= 0) this.#waiting.splice(at, 1);
        resolve(false);
      });
    });
  }

  #next(): void {
    const next = this.#waiting.shift();
    if (next) next();
    else this.#free += 1;
  }

  async #serve(socket: Socket): Promise<void> {
    this.#sockets.add(socket);
    socket.on('error', () => undefined).once('close', () => this.#sockets.delete(socket));
    if (!(await this.#turn(socket))) return;
    try {
      // Looked at again for each document: a network may be given to a container while it runs.
      const open = await openNetwork(this.options.around ?? SURROUNDINGS);
      socket.write(greeting(open === undefined));
      if (open !== undefined) {
        this.options.log('error', 'reader.network.open', { hint: 'nothing is read here while there is a network' });
        return void socket.end();
      }
      socket.end(answerOf(await this.#read(socket)));
    } catch {
      // Whoever said nothing of ours, or left, gets no answer.
      socket.destroy();
    } finally {
      this.#next();
    }
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    const closed = new Promise<void>((resolve) => void this.#server.close(() => resolve()));
    const left = [...this.#all];
    for (const running of left) running.end();
    for (const socket of this.#sockets) socket.destroy();
    await Promise.all([closed, ...left.map(({ gone }) => gone)]);
  }
}

/** Rejects where a wall is missing, with the names of all that are. */
export async function startReader(options: ReaderServiceOptions): Promise<ReaderService> {
  const missing = await missingWalls(options.around);
  if (missing.length > 0) throw new Error(`the reader does not start: ${missing.join('; ')}`);
  const service = new Service(options);
  await service.listen();
  options.log('info', 'reader.started', { pictures: options.models !== undefined });
  return service;
}
