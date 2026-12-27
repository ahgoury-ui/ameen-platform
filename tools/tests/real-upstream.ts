/** A hosted model that is none: it answers in the two formats as the offline stub does, and can be told to fail and to repeat what it was sent. */
import type { Fetcher } from '@ameen/model-gateway';
import { keywordStub } from '../lib/pack-engine.mjs';

export interface Asked {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Readonly<Record<string, unknown>>;
}
interface Message {
  readonly role: string;
  readonly content: unknown;
}

const textOf = (content: unknown): string => (Array.isArray(content) ? content.map((part) => String((part as { text?: string }).text ?? '')).join('') : String(content ?? ''));

/** What it says to a call, whichever format it came in. */
export function answerOf({ url, body }: Asked, usage: object | undefined = undefined): object {
  const messages = body['messages'] as readonly Message[];
  const anthropic = url.endsWith('/v1/messages');
  const system = anthropic ? String(body['system'] ?? '') : textOf(messages.find(({ role }) => role === 'system')?.content);
  const form = (anthropic ? (body['output_config'] as { format?: object } | undefined)?.format : body['response_format']) !== undefined;
  const user = messages.filter(({ role }) => role !== 'system').map(({ role, content }) => ({ role, content: textOf(content) }));
  const text = keywordStub({ system, messages: user, tools: [], ...(form ? { output: {} } : {}) } as never)?.text ?? 'I can help with that.';
  return anthropic
    ? { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], stop_reason: 'end_turn', usage: usage ?? { input_tokens: 700, output_tokens: 20 } }
    : { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }], usage: usage ?? { prompt_tokens: 700, completion_tokens: 20 } };
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers });

/** `how` may answer a call itself; otherwise it is answered as above. */
export function upstream(how: (asked: Asked, index: number) => Response | Promise<Response> | undefined = () => undefined): { readonly asked: Asked[]; readonly fetcher: Fetcher } {
  const asked: Asked[] = [];
  return {
    asked,
    fetcher: async (url, init) => {
      const one = { url, headers: init.headers, body: JSON.parse(init.body ?? '{}') as Asked['body'] };
      asked.push(one);
      init.signal.throwIfAborted();
      return (await how(one, asked.length - 1)) ?? json(answerOf(one));
    },
  };
}
