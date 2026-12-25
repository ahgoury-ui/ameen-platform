/** Server-sent events: one stream per turn, with a sign of life while the turn runs, and an end the client can tell from a broken line. */
import type { ServerResponse } from 'node:http';
import type { WebChannel } from '@ameen/channels';
import { ErrorCodes, PlatformError, toPlatformError, type TenantScope, type TurnEvent } from '@ameen/kernel';
import { SAFE_HEADERS, type Headers } from './reply.js';

const HEARTBEAT_MS = 15_000;

export interface Streams {
  /** Sends the events of one turn. Resolves when the turn has ended, also when the client has gone: the turn itself is not stopped. */
  send(response: ServerResponse, input: { readonly channel: WebChannel; readonly scope: TenantScope; readonly events: AsyncIterable<TurnEvent>; readonly headers: Headers; readonly onError: (error: unknown) => void }): Promise<void>;
  /** Tells every client that is still waiting to ask again elsewhere, and ends their streams. */
  endAll(): void;
}

function write(response: ServerResponse, event: string, data: unknown): void {
  // `JSON.stringify` leaves no line break in the data, so one line holds it.
  if (!response.writableEnded && !response.destroyed) response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function createStreams(heartbeatMs = HEARTBEAT_MS): Streams {
  const open = new Set<ServerResponse>();
  const interrupted = (): unknown => ({ error: new PlatformError(ErrorCodes.UNAVAILABLE, 'server: the node stops').toPublic() });
  return {
    async send(response, { channel, scope, events, headers, onError }) {
      response.writeHead(200, { ...SAFE_HEADERS, 'content-type': 'text/event-stream; charset=utf-8', 'x-accel-buffering': 'no', ...headers });
      response.write(': open\n\n');
      open.add(response);
      const heartbeat = setInterval(() => {
        if (!response.destroyed) response.write(': waiting\n\n');
      }, heartbeatMs);
      heartbeat.unref();
      try {
        for await (const event of events) {
          const { event: name, data } = channel.toEvent(scope, event);
          write(response, name, data);
        }
      } catch (error) {
        onError(error);
        write(response, 'error', { error: toPlatformError(error).toPublic() });
      } finally {
        clearInterval(heartbeat);
        open.delete(response);
        response.end();
      }
    },
    endAll() {
      for (const response of open) {
        write(response, 'error', interrupted());
        response.end();
      }
      open.clear();
    },
  };
}
