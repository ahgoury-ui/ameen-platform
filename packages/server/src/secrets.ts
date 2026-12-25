/** The secret stores of a deployment, from its configuration, and the keys that are kept in them. */
import { ErrorCodes, PlatformError, cryptoRegistry, isSecretRef, platformScope, type Clock, type MacKey, type PlatformConfig, type PrivateKeyRecord, type SignatureAlgorithm, type SigningKey } from '@ameen/kernel';
import {
  awsSecretsManagerSecrets, azureKeyVaultSecrets, createSecrets, envSecrets, fileSecrets, googleSecretManagerSecrets, runtimeWait, vaultSecrets,
  type AwsSecretsManagerOptions, type AzureKeyVaultOptions, type Fetcher, type GoogleSecretManagerOptions, type SecretAdapter, type Secrets, type VaultOptions,
} from '@ameen/model-gateway';
import { availableSigningAlgorithms } from '@ameen/trust';
import type { OperatorSettings, SecretStoreSetting } from './settings.js';

export interface SecretsInput {
  readonly config: PlatformConfig;
  readonly settings: OperatorSettings;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly fetcher: Fetcher;
  readonly clock: Clock;
}

function remoteStore({ scheme, settings }: SecretStoreSetting, remote: { readonly fetcher: Fetcher; readonly clock: Clock; readonly wait: typeof runtimeWait }): SecretAdapter {
  const options = { ...settings, ...remote } as unknown;
  if (scheme === 'azure-kv') return azureKeyVaultSecrets(options as AzureKeyVaultOptions);
  if (scheme === 'aws-sm') return awsSecretsManagerSecrets(options as AwsSecretsManagerOptions);
  if (scheme === 'gcp-sm') return googleSecretManagerSecrets(options as GoogleSecretManagerOptions);
  return vaultSecrets(options as VaultOptions);
}

export function openSecrets({ config, settings, environment, fetcher, clock }: SecretsInput): Secrets {
  const adapters: SecretAdapter[] = [];
  const { schemes, directory } = config.secrets;
  if (schemes.includes('env')) adapters.push(envSecrets(environment));
  if (schemes.includes('file') && directory !== undefined) adapters.push(fileSecrets({ directory }));
  for (const store of settings.secretStores) adapters.push(remoteStore(store, { fetcher, clock, wait: runtimeWait }));
  const missing = schemes.filter((scheme) => scheme !== 'file' && !adapters.some((adapter) => adapter.scheme === scheme));
  if (missing.length > 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `no secret store is set up for the accepted scheme ${missing.join(', ')}`);
  return createSecrets({ adapters, tenantPrefixes: settings.tenantSecretPrefixes, clock });
}

export async function readSecret(secrets: Secrets, ref: string, what: string): Promise<string> {
  try {
    if (!isSecretRef(ref, [ref.slice(0, ref.indexOf(':'))])) throw new Error('not a reference');
    return (await secrets.resolve(platformScope(), ref)).reveal();
  } catch {
    // Neither the value nor what the store answered is repeated.
    throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, `the secret for ${what} cannot be read`);
  }
}

/** The signing keys as `tools/make-signing-key.mjs` writes them: a JSON list of private key records. */
export function parseSigningKeys(text: string): readonly SigningKey[] {
  try {
    const records = JSON.parse(text) as unknown;
    if (!Array.isArray(records) || records.length === 0 || records.length > 4) throw new Error('not a list');
    return records.map((record) => cryptoRegistry.importPrivateKey(record as PrivateKeyRecord<SignatureAlgorithm>)) as readonly SigningKey[];
  } catch {
    throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, 'the signing key cannot be read: it must be a JSON list of private key records, as tools/make-signing-key.mjs writes it');
  }
}

/** A key pair for each algorithm this runtime has. */
export function makeSigningKeys(kid: string): readonly SigningKey[] {
  return availableSigningAlgorithms().map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid }).privateKey) as readonly SigningKey[];
}

/** The secrets mixed into the hashes of API keys. Each is at least 32 bytes, in base64url. */
export async function readPeppers(secrets: Secrets, refs: readonly string[]): Promise<readonly MacKey[]> {
  return Promise.all(refs.map(async (ref) => {
    const bytes = Buffer.from((await readSecret(secrets, ref, 'the hashes of API keys (apiKeyPeppers)')).trim(), 'base64url');
    if (bytes.byteLength < 32) throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, 'a secret of apiKeyPeppers is shorter than 32 bytes in base64url');
    // Each hash names the key it was made with, so that an old one is found while it is still listed.
    return cryptoRegistry.importSecretKey({ alg: 'hmac-sha-256', kid: `pepper-${cryptoRegistry.hash('sha-256', bytes).value.slice(0, 12)}`, bytes });
  }));
}
