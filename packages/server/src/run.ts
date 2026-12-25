/** Runs a server as a process: starts it, stops it on a signal, and says with the exit code how that went. */
import { isPlatformError, loadConfig, type PlatformConfig } from '@ameen/kernel';
import { createLog, errorFields, type Log } from './log.js';
import { startServer, type PlatformServer, type ServerOptions } from './server.js';

export interface RunOptions extends ServerOptions {
  /** Called once the server answers. A rejection stops it again. It is part of the start. */
  readonly onStarted?: (server: PlatformServer) => Promise<void> | void;
  readonly process?: NodeJS.Process;
}

const DEFAULT_START_MS = 120_000;

/** The configuration when it can be read. When not, the start says why. */
function configOf(options: RunOptions): PlatformConfig | undefined {
  try {
    return loadConfig(options.config);
  } catch {
    return undefined;
  }
}

/** The life of one process. It ends once, whatever happens after. */
class Run {
  readonly #options: RunOptions;
  readonly #own: NodeJS.Process;
  readonly #config: PlatformConfig | undefined;
  readonly #log: Log;
  #server: PlatformServer | undefined;
  #stage = 'configuration';
  #ended = false;

  constructor(options: RunOptions) {
    this.#options = options;
    this.#own = options.process ?? process;
    this.#config = configOf(options);
    const { logLevel: level = 'info', serviceName: service = 'ameen' } = this.#config?.telemetry ?? {};
    this.#log = options.log ?? createLog({ level, service });
  }

  #end(code: number): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#own.exit(code);
  }

  #stop(): void {
    if (this.#ended) return;
    if (!this.#server) {
      // Nobody has been served yet, and what the start wrote was written whole: there is nothing to wait for.
      this.#log('info', 'server.stopped', { clean: true, during: 'start', stage: this.#stage });
      return this.#end(0);
    }
    this.#server.stop().then(
      () => this.#end(0),
      (error: unknown) => {
        this.#log('error', 'server.stop.failed', errorFields(error));
        this.#end(1);
      },
    );
  }

  #listen(): void {
    this.#own.on('SIGTERM', () => this.#stop());
    this.#own.on('SIGINT', () => this.#stop());
    this.#own.on('message', (message) => {
      if (message === 'shutdown') this.#stop();
    });
    // An error nobody handled leaves the process in an unknown state. The turns it held are taken up by another node.
    this.#own.on('uncaughtException', (error) => {
      this.#log('error', 'process.uncaught', errorFields(error));
      this.#end(1);
    });
  }

  async start(): Promise<void> {
    const { role, environment, store } = this.#config ?? {};
    this.#log('info', 'server.starting', { role, environment, store: store?.kind });
    this.#listen();
    const withinMs = this.#config?.server.startTimeoutMs ?? DEFAULT_START_MS;
    const timer = setTimeout(() => {
      this.#log('error', 'server.start.timeout', { stage: this.#stage, afterMs: withinMs });
      this.#end(1);
    }, withinMs);
    try {
      const server = await startServer({ ...this.#options, onStage: (stage) => (this.#stage = stage) });
      if (this.#ended) return await server.stop();
      this.#server = server;
      this.#stage = 'started';
      await this.#options.onStarted?.(server);
    } catch (error) {
      if (this.#ended) return;
      // The messages of the platform's own refusals name settings, never values. Anything else is named by its kind only.
      this.#log('error', 'server.start.failed', { stage: this.#stage, ...errorFields(error), ...(isPlatformError(error) ? { detail: error.message } : {}) });
      await this.#server?.stop().catch(() => undefined);
      this.#end(1);
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * `SIGTERM` and `SIGINT` stop the server; so does the message `shutdown` of a parent process, for
 * systems that have no such signals. A second one changes nothing: the stop that runs goes on.
 * A start that is stopped, or that takes longer than `server.startTimeoutMs`, ends the process at once.
 */
export async function runServer(options: RunOptions): Promise<void> {
  await new Run(options).start();
}
