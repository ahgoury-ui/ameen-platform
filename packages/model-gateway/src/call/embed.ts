/** The job behind `embed`. */
import { ErrorCodes, type EmbeddingRequest } from '@ameen/kernel';
import { badOutput, fail, utf8Length } from '../common.js';
import { Anonymiser } from '../privacy/anonymise.js';
import type { Backend } from '../providers/backend.js';
import type { GatewayConfig, RouteConfig } from '../routing/config.js';
import type { Job, Meter } from './attempts.js';
import { contextOf, trustedNames } from './chat.js';

type Vectors = readonly (readonly number[])[];

const BASE_RESPONSE_BYTES = 1_048_576;
const RESPONSE_BYTES_PER_TEXT = 131_072;

/** Each text is replaced by itself, so that the same text has the same vector whatever it is sent with. */
function cleaned(request: EmbeddingRequest): readonly string[] {
  return request.texts.map((text) => {
    const anonymiser = new Anonymiser();
    for (const value of request.personalValues ?? []) anonymiser.know(value);
    return anonymiser.text(text);
  });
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
}

export function embedWork(parts: EmbedParts): Pick<Job<Vectors>, 'bound' | 'attempt'> {
  const { config, signal } = parts;
  const texts = parts.anonymise ? cleaned(parts.request) : parts.request.texts;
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
      if (reply.usage) meter.usage = reply.usage;
      const [first] = reply.vectors;
      // `Array.from` also visits places that no vector was put in.
      if (reply.vectors.length !== texts.length || !first?.length || !Array.from(reply.vectors).every((vector) => vector?.length === first.length && vector.every(Number.isFinite))) {
        throw badOutput('not one vector of equal length for each text');
      }
      return reply.vectors;
    },
  };
}
