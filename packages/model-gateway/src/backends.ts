/** Makes a backend for each configured provider. */
import { ErrorCodes, isPlatformError, type SecretRef, type SecretsPort } from '@ameen/kernel';
import { fail, type Outside, type Wait } from './common.js';
import { createOutbound, type Fetcher } from './outbound/guard.js';
import { anthropicMapping } from './providers/anthropic.js';
import { createHttpBackend, type Backend, type Credential } from './providers/backend.js';
import { googleMapping } from './providers/google.js';
import { createMockBackend, type MockScript } from './providers/mock.js';
import { openAiMapping } from './providers/openai.js';
import type { ProviderMapping } from './providers/types.js';
import type { GatewayConfig, ProviderConfig } from './routing/config.js';

/** A secrets port that keeps values for a while can also be told that one was refused. */
export type GatewaySecrets = SecretsPort & { forget?(ref: SecretRef): void };

export interface BackendDeps {
  readonly fetcher: Fetcher | undefined;
  readonly secrets: GatewaySecrets | undefined;
  readonly outside: Outside;
  readonly wait: Wait;
  readonly mock?: MockScript;
}

function mappingOf(provider: ProviderConfig): ProviderMapping {
  const { bearer, apiVersion = '', maxTokensField, streamUsage } = provider;
  if (provider.kind === 'anthropic') return anthropicMapping({ auth: bearer ? 'bearer' : 'x-api-key', apiVersion });
  if (provider.kind === 'google') return googleMapping({ auth: bearer ? 'bearer' : 'x-goog-api-key' });
  return openAiMapping({ auth: bearer ? 'bearer' : 'api-key', maxTokensField, streamUsage, ...(provider.kind === 'azure-openai' ? { azureApiVersion: apiVersion } : {}) });
}

/** The operator's credential, resolved for each request in no tenant's name. */
function credentialOf(ref: SecretRef, secrets: GatewaySecrets, outside: Outside): Credential {
  return {
    async resolve() {
      try {
        return await outside((scope) => secrets.resolve(scope, ref));
      } catch (error) {
        // The text of a foreign error could hold anything, so only the platform's own ones are passed on.
        throw isPlatformError(error) && error.code === ErrorCodes.CREDENTIAL_MISSING ? error : fail(ErrorCodes.CREDENTIAL_MISSING, 'credential_unavailable');
      }
    },
    forget: () => secrets.forget?.(ref),
  };
}

export function createBackends(config: GatewayConfig, deps: BackendDeps): ReadonlyMap<string, Backend> {
  const providers = Object.entries(config.providers);
  const destinations = providers.flatMap(([, provider]) => (provider.endpoint === undefined ? [] : [{ url: provider.endpoint, allowHttp: provider.allowHttp }]));
  const outbound = createOutbound({ fetcher: deps.fetcher, destinations, wait: deps.wait });
  return new Map(
    providers.map(([id, provider]): [string, Backend] => {
      const { endpoint, credentialRef } = provider;
      if (endpoint === undefined || credentialRef === undefined) return [id, createMockBackend(deps.mock)];
      if (credentialRef !== 'none' && !deps.secrets) throw fail(ErrorCodes.VALIDATION_FAILED, 'no_secrets_port', { provider: id });
      const credential = credentialRef === 'none' || !deps.secrets ? {} : { credential: credentialOf(credentialRef, deps.secrets, deps.outside) };
      return [id, createHttpBackend({ endpoint, mapping: mappingOf(provider), outbound, ...credential })];
    }),
  );
}
