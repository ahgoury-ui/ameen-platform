/** Runs a server as a process: starts it, stops it on a signal, and says with the exit code how that went. */
import { isPlatformError } from '@ameen/kernel';
import { createLog, errorFields } from './log.js';
import { startServer, type PlatformServer, type ServerOptions } from './server.js';

export interface RunOptions extends ServerOptions {
  /** Called once the server answers. A rejection stops it again. */
  readonly onStarted?: (server: PlatformServer) => Promise<void> | void;
  readonly process?: NodeJS.Process;
}

/**
 * `SIGTERM` and `SIGINT` stop the server; so does the message `shutdown` of a parent process, for
 * systems that have no such signals. A second one changes nothing: the stop that runs goes on.
 */
export async function runServer(options: RunOptions): Promise<void> {
  const own = options.process ?? process;
  const log = options.log ?? createLog({ level: 'info', service: 'ameen' });
  let server: PlatformServer | undefined;
  let asked = false;
  const stop = (): void => {
    asked = true;
    if (!server) return;
    server.stop().then(
      () => own.exit(0),
      (error: unknown) => {
        log('error', 'server.stop.failed', errorFields(error));
        own.exit(1);
      },
    );
  };
  own.on('SIGTERM', stop);
  own.on('SIGINT', stop);
  own.on('message', (message) => {
    if (message === 'shutdown') stop();
  });
  // An error nobody handled leaves the process in an unknown state. The turns it held are taken up by another node.
  own.on('uncaughtException', (error) => {
    log('error', 'process.uncaught', errorFields(error));
    own.exit(1);
  });
  try {
    server = await startServer(options);
    await options.onStarted?.(server);
    if (asked) stop();
  } catch (error) {
    // The messages of the platform's own refusals name settings, never values. Anything else is named by its kind only.
    log('error', 'server.start.failed', { ...errorFields(error), ...(isPlatformError(error) ? { detail: error.message } : {}) });
    if (server) await server.stop().catch(() => undefined);
    own.exit(1);
  }
}
