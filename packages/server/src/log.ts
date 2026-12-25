/**
 * The operational log: one JSON object per line. An entry has a name and measurements or
 * identifiers of the platform itself. Free text of errors, customer identifiers, addresses, tokens
 * and stack traces do not go in: an error is logged as its code and the reason the platform gave it.
 */
import { isPlatformError, systemClock, type Clock } from '@ameen/kernel';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Readonly<Record<string, string | number | boolean | undefined>>;
export type Log = (level: LogLevel, event: string, fields?: LogFields) => void;

const LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

export function createLog(options: { readonly level: LogLevel; readonly service: string; readonly clock?: Clock; readonly write?: (line: string) => void }): Log {
  const { level: least, service, clock = systemClock, write = (line) => void process.stderr.write(`${line}\n`) } = options;
  return (level, event, fields = {}) => {
    if (LEVELS.indexOf(level) < LEVELS.indexOf(least)) return;
    try {
      write(JSON.stringify({ at: new Date(clock.now()).toISOString(), level, service, event, ...fields }));
    } catch {
      // A log that cannot be written stops nothing.
    }
  };
}

const REASON = /^[a-z][a-z0-9_]{0,63}$/;

/** What the log may say about an error. Its message can hold anything, so it is left out. */
export function errorFields(error: unknown): LogFields {
  if (!isPlatformError(error)) return { code: 'internal', kind: error instanceof Error && REASON.test(error.name.toLowerCase()) ? error.name : 'unknown' };
  const reason = error.details?.['reason'];
  return { code: error.code, ...(typeof reason === 'string' && REASON.test(reason) ? { reason } : {}) };
}
