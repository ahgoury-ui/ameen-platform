/** Server-sent events: the framing all provider streams share. An event that the stream ends in the middle of is dropped. */
import { ErrorCodes } from '@ameen/kernel';
import { fail } from '../common.js';

export interface SseEvent {
  readonly event: string;
  readonly data: string;
}

const MAX_EVENT_CHARS = 4_194_304;

/** Splits text that arrives in parts into lines, whichever of the three line ends is used and wherever the parts are cut. */
class Lines {
  #rest: string[] = [];
  #size = 0;
  #skipFeed = false;

  *push(text: string): Generator<string> {
    let from = this.#skipFeed && text.startsWith('\n') ? 1 : 0;
    if (text.length > 0) this.#skipFeed = false;
    for (let at = from; at < text.length; at += 1) {
      const char = text.charCodeAt(at);
      if (char !== 10 && char !== 13) continue;
      const line = this.#rest.join('') + text.slice(from, at);
      this.#rest = [];
      this.#size = 0;
      if (char === 13 && at + 1 === text.length) this.#skipFeed = true;
      if (char === 13 && text.charCodeAt(at + 1) === 10) at += 1;
      from = at + 1;
      yield line;
    }
    if (from < text.length) this.#rest.push(text.slice(from));
    this.#size += text.length - from;
    if (this.#size > MAX_EVENT_CHARS) throw fail(ErrorCodes.UNAVAILABLE, 'response_too_large');
  }
}

export async function* sseEvents(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<SseEvent, void, undefined> {
  const decoder = new TextDecoder('utf-8');
  const lines = new Lines();
  let [event, data, size] = ['', [] as string[], 0];
  for await (const chunk of chunks) {
    for (const line of lines.push(decoder.decode(chunk, { stream: true }))) {
      if (line === '') {
        if (data.length > 0) yield { event: event || 'message', data: data.join('\n') };
        [event, data, size] = ['', [], 0];
        continue;
      }
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(line.charAt(colon + 1) === ' ' ? colon + 2 : colon + 1);
      if (field === 'event') event = value;
      if (field === 'data') {
        data.push(value);
        size += value.length;
        if (size > MAX_EVENT_CHARS) throw fail(ErrorCodes.UNAVAILABLE, 'response_too_large');
      }
    }
  }
}
