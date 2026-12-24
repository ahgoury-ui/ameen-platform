/** The job behind `embed`. */
import { ErrorCodes, type EmbeddingRequest } from '@ameen/kernel';
import { badOutput, fail, utf8Length, type Breather } from '../common.js';
import { Anonymiser, knownValues } from '../privacy/anonymise.js';
import type { Backend } from '../providers/backend.js';
import type { GatewayConfig, RouteConfig } from '../routing/config.js';
import type { Job } from './attempts.js';
import { contextOf, trustedNames } from './chat.js';
import { noteUsage, type Meter } from './spending.js';

type Vectors = readonly (readonly number[])[];

const BASE_RESPONSE_BYTES = 1_048_576;
const RESPONSE_BYTES_PER_TEXT = 131_072;

/** Each text is replaced by itself, so that the same text has the same vector whatever it is sent with. */
async function cleaned(request: EmbeddingRequest, breather: Breather): Promise<readonly string[]> {
  const known = knownValues(request.personalValues ?? []);
  const texts: string[] = [];
  for (const text of request.texts) {
    texts.push(new Anonymiser(known).text(text));
    await breather.after(text.length);
  }
  return texts;
}

/** Vectors of different models cannot be compared, so only routes with the model of the first one may stand in for it. */
export function sameModel(candidates: readonly RouteConfig[]): readonly RouteConfig[] {
  return candidates.filter((route) => route.model === candidates[0]?.model);
}

export interface EmbedParts {
  readonly request: EmbeddingRequest;
  readonly anonymise: boolean;
  readonly config: GatewayConfig;
  readonly backends: ReadonlyMap<string, Backend>;
  readonly signal: AbortSignal;
  readonly breather: Breather;
}

export async function embedWork(parts: EmbedParts): Promise<Pick<Job<Vectors>, 'bound' | 'attempt'>> {
  const { config, signal } = parts;
  const texts = parts.anonymise ? await cleaned(parts.request, parts.breather) : parts.request.texts;
  const input = texts.reduce((sum, text) => sum + utf8Length(text) + 16, 0);
  return {
    bound: () => ({ input, output: 0 }),
    // Shares the shape of a chat attempt, and has no parts to give.
    async *attempt(route: RouteConfig, meter: Meter) {
      const backend = parts.backends.get(route.provider);
      if (!backend?.embed) throw fail(ErrorCodes.UNAVAILABLE, 'no_embeddings');
      const checker = new Anonymiser();
      const trusted = trustedNames(route);
      const context = contextOf(config, signal, BASE_RESPONSE_BYTES + texts.length * RESPONSE_BYTES_PER_TEXT, (body) => parts.anonymise && checker.assertClean(body, trusted));
      const reply = await backend.embed(route.model, texts, context);
      noteUsage(meter, reply);
      const [first] = reply.vectors;
      // `Array.from` also visits places that no vector was put in.
      if (reply.vectors.length !== texts.length || !first?.length || !Array.from(reply.vectors).every((vector) => vector?.length === first.length && vector.every(Number.isFinite))) {
        throw badOutput('not one vector of equal length for each text');
      }
      return reply.vectors;
    },
  };
}
