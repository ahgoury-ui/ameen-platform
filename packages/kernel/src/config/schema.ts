import type { RegionTag } from '../contracts/common.js';
import { DEFAULT_SECRET_SCHEMES, type SecretRef } from './secret-ref.js';

/** What this process does. `all`: everything in one process; `edge`: serves requests; `worker`: runs jobs. */
export type Role = 'all' | 'edge' | 'worker';

/**
 * The boot configuration of one process. Tenant settings are not here: they live in the store.
 * Every secret is a reference; no field ever holds a secret value.
 */
export interface PlatformConfig {
  readonly role: Role;
  readonly environment: 'development' | 'test' | 'production';
  /** Where this deployment runs. Residency checks compare against it. */
  readonly region?: RegionTag;
  readonly server: {
    readonly host: string;
    readonly port: number;
    /** How long in-flight turns get to finish on shutdown. */
    readonly shutdownGraceMs: number;
    /** How long a connection on which nothing is asked stays open. Behind a proxy that keeps connections it must be longer than the proxy keeps them. */
    readonly keepAliveMs: number;
    /** How long a start may take. A process that is not ready by then ends with an error. */
    readonly startTimeoutMs: number;
    /** `none`, or addresses or CIDR ranges of the proxies in front of this process. Production must say. Only their forwarded headers are read; none are by default. */
    readonly trustedProxies: readonly string[];
    /** Whether a named proxy is believed about the host as well (`X-Forwarded-Host`). `ignore` where the proxy keeps `Host` and hands on what the client wrote there, as the load balancers of clouds do. */
    readonly forwardedHost: 'believe' | 'ignore';
    /** Directory with the built files of the web widget. */
    readonly widgetDirectory: string;
    /** Directory with the built files of the console for staff. */
    readonly consoleDirectory: string;
    /** File with the operator's settings: outbound allow list, secret stores, token services, issuers and reserved hosts. */
    readonly settingsPath?: string;
    /** The socket of the program that reads documents in a place without a network. Absent: this process starts one of its own for each document. */
    readonly readerSocket?: string;
    /** Production starts without `readerSocket` only where this accepts that documents are read beside the secrets, with the user and the network of the server. */
    readonly readWithoutWalls: 'refuse' | 'accept';
  };
  readonly store: {
    readonly kind: 'memory' | 'sqlite' | 'postgres';
    /** Database file, for `sqlite`. */
    readonly path?: string;
    /** Reference to the connection string, for `postgres`. */
    readonly urlRef?: SecretRef;
    readonly poolSize: number;
  };
  readonly model: {
    /** Name of a provider adapter registered in the model gateway. `mock` needs no network. */
    readonly provider: string;
    readonly endpoint?: string;
    readonly credentialRef?: SecretRef;
    readonly region?: RegionTag;
    /** File with the model routes of this deployment. Required for any provider other than `mock`. */
    readonly routesPath?: string;
    /** What a start does whose store has no inventory of models: take the configured routes over, or begin with none in service. `ask`: such a start is refused where it matters, until somebody says which. */
    readonly firstStart: 'ask' | 'adopt' | 'empty';
  };
  readonly secrets: {
    /** Reference schemes this deployment accepts. Each needs a `SecretsPort` adapter. */
    readonly schemes: readonly string[];
    /** Directory the `file` scheme reads from. */
    readonly directory?: string;
  };
  readonly trust: {
    /** Reference to the signing key set for receipts and checkpoints. Required in production. Absent elsewhere: a key made at start. */
    readonly signingKeyRef?: SecretRef;
  };
  readonly keys: {
    /** Directory with the wrapping key of each tenant, apart from the database and from its backups. Without it they lie beside the file of SQLite, among the tenant's own rows in PostgreSQL, and in memory with the memory store. */
    readonly directory?: string;
    /** Reference to the keys under which the files of that directory are wrapped: the first for new files, the others for older ones. Required in production. */
    readonly wrappingKeyRef?: SecretRef;
    /** `adopt`: keys of tenants that were kept as they are, before there was a wrapping key, are taken and sealed. `refuse`: such a key is refused where there is a wrapping key. */
    readonly unsealed: 'refuse' | 'adopt';
  };
  readonly packs: {
    readonly directory: string;
    /** File with the public keys whose signature on a pack is accepted. Without it, only a deployment that accepts the development key loads any. */
    readonly trustedKeysPath?: string;
  };
  readonly evidence: {
    /** The tables that lay the platform beside laws and standards. Without the directory there are none, and no pack of evidence. */
    readonly directory: string;
  };
  readonly telemetry: {
    readonly exporter: 'none' | 'console' | 'otlp';
    readonly endpoint?: string;
    /** Reference to the headers a collector asks for, such as its key: `name=value,name=value`. */
    readonly headersRef?: SecretRef;
    readonly serviceName: string;
    readonly sampleRatio: number;
    readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  };
  readonly limits: {
    readonly requestBytes: number;
    readonly resultBytes: number;
    readonly tenantRequestsPerMinute: number;
    readonly customerRequestsPerMinute: number;
    /** Requests one node works on at once, and how many of them may be one tenant's. */
    readonly requestsInFlight: number;
    readonly tenantRequestsInFlight: number;
    readonly turnTimeoutMs: number;
    readonly modelTimeoutMs: number;
    readonly actionTimeoutMs: number;
    readonly maxToolSteps: number;
  };
}

/** A field with no `default` is optional and absent from the result when not given. */
export type FieldSpec =
  | { readonly type: 'object'; readonly fields: Readonly<Record<string, FieldSpec>> }
  | { readonly type: 'enum'; readonly values: readonly string[]; readonly default: string }
  | { readonly type: 'string'; readonly pattern: RegExp; readonly expected: string; readonly default?: string }
  | { readonly type: 'integer'; readonly min: number; readonly max: number; readonly default: number }
  | { readonly type: 'number'; readonly min: number; readonly max: number; readonly default: number }
  | { readonly type: 'stringList'; readonly pattern: RegExp; readonly expected: string; readonly default: readonly string[] }
  | { readonly type: 'url' }
  | { readonly type: 'secretRef' };

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const slug = (expected: string, fallback?: string): FieldSpec =>
  fallback === undefined ? { type: 'string', pattern: SLUG, expected } : { type: 'string', pattern: SLUG, expected, default: fallback };
const url: FieldSpec = { type: 'url' };
const PATH = /^[^\0]{1,1024}$/;
const integer = (min: number, max: number, fallback: number): FieldSpec => ({ type: 'integer', min, max, default: fallback });

export const CONFIG_SPEC: FieldSpec = {
  type: 'object',
  fields: {
    role: { type: 'enum', values: ['all', 'edge', 'worker'], default: 'all' },
    environment: { type: 'enum', values: ['development', 'test', 'production'], default: 'development' },
    region: slug('a region tag of lowercase letters, digits and hyphens'),
    server: {
      type: 'object',
      fields: {
        host: { type: 'string', pattern: /^[A-Za-z0-9.:-]{1,253}$/, expected: 'a host name or address', default: '127.0.0.1' },
        port: integer(0, 65535, 8080),
        shutdownGraceMs: integer(0, 600_000, 25_000),
        keepAliveMs: integer(1000, 3_600_000, 5000),
        startTimeoutMs: integer(1000, 3_600_000, 120_000),
        trustedProxies: { type: 'stringList', pattern: /^(none|[0-9A-Fa-f.:]{2,45}(\/\d{1,3})?)$/, expected: 'none, an address or a CIDR range', default: [] },
        forwardedHost: { type: 'enum', values: ['believe', 'ignore'], default: 'believe' },
        widgetDirectory: { type: 'string', pattern: PATH, expected: 'a directory path', default: './apps/widget/dist' },
        consoleDirectory: { type: 'string', pattern: PATH, expected: 'a directory path', default: './apps/console/dist' },
        settingsPath: { type: 'string', pattern: PATH, expected: 'a file path' },
        readerSocket: { type: 'string', pattern: /^(?=.*\S)[^\0]{1,1024}$/, expected: 'a file path, and not an empty one' },
        readWithoutWalls: { type: 'enum', values: ['refuse', 'accept'], default: 'refuse' },
      },
    },
    store: {
      type: 'object',
      fields: {
        kind: { type: 'enum', values: ['memory', 'sqlite', 'postgres'], default: 'memory' },
        path: { type: 'string', pattern: PATH, expected: 'a file path' },
        urlRef: { type: 'secretRef' },
        poolSize: integer(1, 1000, 10),
      },
    },
    model: {
      type: 'object',
      fields: {
        provider: slug('a provider name of lowercase letters, digits and hyphens', 'mock'),
        endpoint: url,
        credentialRef: { type: 'secretRef' },
        region: slug('a region tag of lowercase letters, digits and hyphens'),
        routesPath: { type: 'string', pattern: PATH, expected: 'a file path' },
        firstStart: { type: 'enum', values: ['ask', 'adopt', 'empty'], default: 'ask' },
      },
    },
    secrets: {
      type: 'object',
      fields: {
        schemes: {
          type: 'stringList',
          pattern: /^[a-z][a-z0-9-]{0,31}$/,
          expected: 'a scheme name of lowercase letters, digits and hyphens',
          default: DEFAULT_SECRET_SCHEMES,
        },
        directory: { type: 'string', pattern: PATH, expected: 'a directory path' },
      },
    },
    trust: { type: 'object', fields: { signingKeyRef: { type: 'secretRef' } } },
    keys: { type: 'object', fields: { directory: { type: 'string', pattern: PATH, expected: 'a directory path' }, wrappingKeyRef: { type: 'secretRef' }, unsealed: { type: 'enum', values: ['refuse', 'adopt'], default: 'refuse' } } },
    packs: { type: 'object', fields: { directory: { type: 'string', pattern: PATH, expected: 'a directory path', default: './packs' }, trustedKeysPath: { type: 'string', pattern: PATH, expected: 'a file path' } } },
    evidence: { type: 'object', fields: { directory: { type: 'string', pattern: PATH, expected: 'a directory path', default: './frameworks' } } },
    telemetry: {
      type: 'object',
      fields: {
        exporter: { type: 'enum', values: ['none', 'console', 'otlp'], default: 'none' },
        endpoint: url,
        headersRef: { type: 'secretRef' },
        serviceName: { type: 'string', pattern: /^[A-Za-z0-9._-]{1,64}$/, expected: 'a service name', default: 'ameen' },
        sampleRatio: { type: 'number', min: 0, max: 1, default: 1 },
        logLevel: { type: 'enum', values: ['debug', 'info', 'warn', 'error'], default: 'info' },
      },
    },
    limits: {
      type: 'object',
      fields: {
        requestBytes: integer(1024, 16_777_216, 65_536),
        resultBytes: integer(1024, 16_777_216, 262_144),
        tenantRequestsPerMinute: integer(1, 1_000_000, 6000),
        customerRequestsPerMinute: integer(1, 100_000, 60),
        requestsInFlight: integer(1, 100_000, 1000),
        tenantRequestsInFlight: integer(1, 100_000, 250),
        turnTimeoutMs: integer(1000, 600_000, 60_000),
        modelTimeoutMs: integer(1000, 600_000, 30_000),
        actionTimeoutMs: integer(100, 600_000, 15_000),
        maxToolSteps: integer(1, 50, 6),
      },
    },
  },
};

/** Settings that are required only when another setting has a certain value. */
export const CONDITIONAL_REQUIREMENTS: readonly { readonly when: readonly [path: string, value: string]; readonly require: string; readonly hint: string }[] = [
  { when: ['environment', 'production'], require: 'trust.signingKeyRef', hint: 'is required when environment is production: receipts must be signed with a key that outlives the process' },
  { when: ['store.kind', 'postgres'], require: 'store.urlRef', hint: 'is required when store.kind is postgres, for example env:DATABASE_URL' },
  { when: ['store.kind', 'sqlite'], require: 'store.path', hint: 'is required when store.kind is sqlite' },
  { when: ['telemetry.exporter', 'otlp'], require: 'telemetry.endpoint', hint: 'is required when telemetry.exporter is otlp' },
];

/** Environment variable, config path, and how the text is read. Other variables are ignored. */
export const ENVIRONMENT_MAP: readonly (readonly [name: string, path: string, kind: 'text' | 'number' | 'list'])[] = [
  ['ROLE', 'role', 'text'],
  ['APP_ENV', 'environment', 'text'],
  ['REGION', 'region', 'text'],
  ['HOST', 'server.host', 'text'],
  ['PORT', 'server.port', 'number'],
  ['SHUTDOWN_GRACE_MS', 'server.shutdownGraceMs', 'number'],
  ['KEEP_ALIVE_MS', 'server.keepAliveMs', 'number'],
  ['START_TIMEOUT_MS', 'server.startTimeoutMs', 'number'],
  ['TRUSTED_PROXIES', 'server.trustedProxies', 'list'],
  ['FORWARDED_HOST', 'server.forwardedHost', 'text'],
  ['WIDGET_DIR', 'server.widgetDirectory', 'text'],
  ['CONSOLE_DIR', 'server.consoleDirectory', 'text'],
  ['SETTINGS_PATH', 'server.settingsPath', 'text'],
  ['READER_SOCKET', 'server.readerSocket', 'text'],
  ['READ_WITHOUT_WALLS', 'server.readWithoutWalls', 'text'],
  ['STORE', 'store.kind', 'text'],
  ['STORE_PATH', 'store.path', 'text'],
  ['STORE_URL_REF', 'store.urlRef', 'text'],
  ['STORE_POOL_SIZE', 'store.poolSize', 'number'],
  ['MODEL_PROVIDER', 'model.provider', 'text'],
  ['MODEL_ENDPOINT', 'model.endpoint', 'text'],
  ['MODEL_CREDENTIAL_REF', 'model.credentialRef', 'text'],
  ['MODEL_REGION', 'model.region', 'text'],
  ['MODEL_ROUTES', 'model.routesPath', 'text'],
  ['MODEL_FIRST_START', 'model.firstStart', 'text'],
  ['SECRET_SCHEMES', 'secrets.schemes', 'list'],
  ['SECRETS_DIR', 'secrets.directory', 'text'],
  ['SIGNING_KEY_REF', 'trust.signingKeyRef', 'text'],
  ['KEYS_DIR', 'keys.directory', 'text'],
  ['WRAPPING_KEY_REF', 'keys.wrappingKeyRef', 'text'],
  ['KEYS_UNSEALED', 'keys.unsealed', 'text'],
  ['PACKS_TRUSTED_KEYS', 'packs.trustedKeysPath', 'text'],
  ['PACKS_DIR', 'packs.directory', 'text'],
  ['FRAMEWORKS_DIR', 'evidence.directory', 'text'],
  ['TELEMETRY_EXPORTER', 'telemetry.exporter', 'text'],
  ['TELEMETRY_ENDPOINT', 'telemetry.endpoint', 'text'],
  ['TELEMETRY_HEADERS_REF', 'telemetry.headersRef', 'text'],
  ['TELEMETRY_SERVICE_NAME', 'telemetry.serviceName', 'text'],
  ['TELEMETRY_SAMPLE_RATIO', 'telemetry.sampleRatio', 'number'],
  ['LOG_LEVEL', 'telemetry.logLevel', 'text'],
  ['LIMIT_REQUEST_BYTES', 'limits.requestBytes', 'number'],
  ['LIMIT_RESULT_BYTES', 'limits.resultBytes', 'number'],
  ['LIMIT_TENANT_REQUESTS_PER_MINUTE', 'limits.tenantRequestsPerMinute', 'number'],
  ['LIMIT_CUSTOMER_REQUESTS_PER_MINUTE', 'limits.customerRequestsPerMinute', 'number'],
  ['LIMIT_REQUESTS_IN_FLIGHT', 'limits.requestsInFlight', 'number'],
  ['LIMIT_TENANT_REQUESTS_IN_FLIGHT', 'limits.tenantRequestsInFlight', 'number'],
  ['LIMIT_TURN_TIMEOUT_MS', 'limits.turnTimeoutMs', 'number'],
  ['LIMIT_MODEL_TIMEOUT_MS', 'limits.modelTimeoutMs', 'number'],
  ['LIMIT_ACTION_TIMEOUT_MS', 'limits.actionTimeoutMs', 'number'],
  ['LIMIT_MAX_TOOL_STEPS', 'limits.maxToolSteps', 'number'],
];
