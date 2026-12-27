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

export function checkConfig(config: PlatformConfig): void {
  const { environment, store, model, packs, telemetry, trust, server } = config;
  const problems: string[] = [];
  if (telemetry.exporter === 'otlp') problems.push('TELEMETRY_EXPORTER=otlp is not available in this version');
  if (model.provider !== 'mock' && model.routesPath === undefined) problems.push('MODEL_ROUTES must name the file with the model routes when MODEL_PROVIDER is not mock');
  if (model.provider === 'mock' && model.routesPath !== undefined) problems.push('MODEL_ROUTES is set but MODEL_PROVIDER is mock');
  if (model.endpoint !== undefined || model.credentialRef !== undefined) problems.push('the endpoint and the credential of a model belong in the file of MODEL_ROUTES, not in MODEL_ENDPOINT or MODEL_CREDENTIAL_REF');
  if (store.kind === 'memory' && config.role !== 'all') problems.push('STORE=memory works for ROLE=all only: another process cannot see it');
  if (server.trustedProxies.includes(NO_PROXIES) && server.trustedProxies.length > 1) problems.push('TRUSTED_PROXIES says none and names proxies');
  if (server.readerSocket !== undefined && server.readWithoutWalls === 'accept') problems.push('READER_SOCKET and READ_WITHOUT_WALLS=accept are both set: say one of them');
  if (environment !== 'production') return refuse(problems);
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
