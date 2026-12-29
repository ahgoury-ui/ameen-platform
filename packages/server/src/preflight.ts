/**
 * What a deployment in production must not run on. Every setting that is safe for a demonstration
 * and not for customers is refused here, all of them in one message, before anything is opened.
 */
import { ErrorCodes, PlatformError, type PlatformConfig } from '@ameen/kernel';
import { NO_PROXIES } from './http/address.js';
import type { GatewayConfig } from '@ameen/model-gateway';

function refuse(problems: readonly string[]): void {
  if (problems.length === 0) return;
  throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `the server does not start: ${problems.join('; ')}`, { details: { problems } });
}

const LOOPBACK: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];

/** A collector is named by where it listens. Its credential goes over a connection that nobody else reads. */
function collectorProblems({ environment, telemetry: { exporter, endpoint, headersRef } }: PlatformConfig): readonly string[] {
  const problems: string[] = [];
  if (exporter !== 'otlp' && (endpoint !== undefined || headersRef !== undefined)) problems.push(`TELEMETRY_ENDPOINT or TELEMETRY_HEADERS_REF is set but TELEMETRY_EXPORTER is ${exporter}`);
  const url = endpoint === undefined ? undefined : new URL(endpoint);
  if (url && /\/v1\/(traces|metrics|logs)\/*$/.test(url.pathname)) problems.push('TELEMETRY_ENDPOINT names the collector, such as https://collector.example:4318, without /v1/traces: the path of each signal is added');
  if (environment === 'production' && headersRef !== undefined && url?.protocol === 'http:' && !LOOPBACK.includes(url.hostname)) problems.push('TELEMETRY_HEADERS_REF needs an https TELEMETRY_ENDPOINT: the credential of the collector would be sent in the clear');
  return problems;
}

export function checkConfig(config: PlatformConfig): void {
  const { environment, store, model, packs, trust, server } = config;
  const problems: string[] = [];
  problems.push(...collectorProblems(config));
  if (model.provider !== 'mock' && model.routesPath === undefined) problems.push('MODEL_ROUTES must name the file with the model routes when MODEL_PROVIDER is not mock');
  if (model.provider === 'mock' && model.routesPath !== undefined) problems.push('MODEL_ROUTES is set but MODEL_PROVIDER is mock');
  if (model.endpoint !== undefined || model.credentialRef !== undefined) problems.push('the endpoint and the credential of a model belong in the file of MODEL_ROUTES, not in MODEL_ENDPOINT or MODEL_CREDENTIAL_REF');
  if (store.kind === 'memory' && config.role !== 'all') problems.push('STORE=memory works for ROLE=all only: another process cannot see it');
  if (server.trustedProxies.includes(NO_PROXIES) && server.trustedProxies.length > 1) problems.push('TRUSTED_PROXIES says none and names proxies');
  if (server.readerSocket !== undefined && server.readWithoutWalls === 'accept') problems.push('READER_SOCKET and READ_WITHOUT_WALLS=accept are both set: say one of them');
  if (config.keys.unsealed === 'adopt' && config.keys.wrappingKeyRef === undefined) problems.push('KEYS_UNSEALED=adopt seals keys under the wrapping key, and WRAPPING_KEY_REF names none');
  if (environment !== 'production') return refuse(problems);
  if (config.keys.wrappingKeyRef === undefined) problems.push('WRAPPING_KEY_REF is required: without it the keys of the tenants would lie readable where they are kept');
  if (store.kind === 'memory') problems.push('STORE=memory loses everything at a restart; use postgres');
  if (model.provider === 'mock') problems.push('MODEL_PROVIDER=mock answers without a model');
  if (packs.trustedKeysPath === undefined) problems.push('PACKS_TRUSTED_KEYS must name the keys that sign packs; the development key is not accepted');
  if (trust.signingKeyRef === undefined) problems.push('SIGNING_KEY_REF is required');
  if (server.trustedProxies.length === 0) problems.push('TRUSTED_PROXIES must say which proxies stand in front, or none: behind a proxy that is not named, every customer has its address');
  if (server.trustedProxies.some((range) => /\/0+$/.test(range))) problems.push('TRUSTED_PROXIES trusts every address');
  if (server.readerSocket === undefined && server.readWithoutWalls !== 'accept') problems.push('READER_SOCKET must name the program that reads documents where there is no network; READ_WITHOUT_WALLS=accept has them read beside the secrets of this server instead');
  return refuse(problems);
}

/** The model routes a file names. The offline model is not among them in production. */
export function checkRoutes(config: PlatformConfig, routes: GatewayConfig): void {
  const problems: string[] = [];
  if (config.model.provider !== 'mock' && !Object.hasOwn(routes.providers, config.model.provider)) problems.push(`MODEL_PROVIDER names ${config.model.provider}, which is not in the file of MODEL_ROUTES`);
  if (config.environment === 'production' && Object.values(routes.providers).some((provider) => provider.kind === 'mock')) problems.push('the file of MODEL_ROUTES has a mock provider');
  refuse(problems);
}
