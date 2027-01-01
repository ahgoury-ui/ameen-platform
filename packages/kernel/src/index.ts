/**
 * @ameen/kernel: contracts, ports, errors, tenant context, crypto registry and config schema.
 * No I/O: nothing here reads a file, a socket or the environment. See docs/guides/kernel.md.
 */
export * from './errors.js';
export * from './json.js';
export { fitsResultSchema, resultSchemaProblem } from './result-schema.js';
export * from './clock.js';
export * from './ids.js';
export * from './secret-value.js';

export { PlatformScope, TenantScope, isTenantId, isTrialId, parseTenantId } from './tenant/scope.js';
export type { TenantId } from './tenant/scope.js';
export * from './tenant/context.js';

export * from './contracts/common.js';
export type * from './contracts/tenant.js';
export type * from './contracts/identity.js';
export * from './contracts/autonomy.js';
export type * from './contracts/ui.js';
export type * from './contracts/action.js';
export * from './contracts/policy.js';
export type * from './contracts/receipt.js';
export type * from './contracts/turn.js';

export type * from './ports/storage.js';
export type * from './ports/platform-storage.js';
export * from './ports/model.js';
export type * from './ports/action.js';
export type * from './ports/channel.js';
export type * from './ports/outbound.js';
export type * from './ports/speech.js';
export type * from './ports/billing.js';
export type * from './ports/mail.js';
export type * from './ports/turn.js';
export type * from './ports/secrets.js';
export type * from './ports/keys.js';
export { createLocalKeyService, keepKey, memoryKeyVault, takeKey, type KeptKey, type KeyVault } from './keys/local.js';
export type * from './ports/signing.js';
export { createLocalSigningService, type HeldSigningKey } from './keys/local-signing.js';
export type * from './ports/policy.js';
export type * from './ports/identity.js';
export type * from './ports/telemetry.js';
export * from './telemetry/vocabulary.js';
export { errorTypeOf, safeTelemetry } from './telemetry/safe.js';
export type * from './ports/trust.js';
export type * from './ports/personal-data.js';
export { nameOfSession, sessionName } from './session-name.js';
export { LINE_PREFIX, isLineId, lettersOf, lineId } from './line.js';
export { createPersonIndex, personKey, type PersonIndex } from './person-index.js';
export type * from './ports/packs.js';
export type * from './ports/knowledge.js';

export { loadConfig, configFromEnv } from './config/load.js';
export type { ConfigIssue } from './config/load.js';
export type { PlatformConfig, Role } from './config/schema.js';
export { DEFAULT_SECRET_SCHEMES, isSecretRef, parseSecretRef } from './config/secret-ref.js';
export type { ParsedSecretRef, SecretRef } from './config/secret-ref.js';

export * from './crypto/index.js';
