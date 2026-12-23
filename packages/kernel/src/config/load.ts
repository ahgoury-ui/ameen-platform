import { ErrorCodes, PlatformError } from '../errors.js';
import { deepFreeze, isPlainObject } from '../freeze.js';
import { CONDITIONAL_REQUIREMENTS, CONFIG_SPEC, ENVIRONMENT_MAP, type FieldSpec, type PlatformConfig } from './schema.js';
import { DEFAULT_SECRET_SCHEMES, isSecretScheme, secretRefProblem } from './secret-ref.js';

/** One problem in a configuration. `path` is the dotted location; the message never repeats the value. */
export interface ConfigIssue {
  readonly path: string;
  readonly message: string;
}

interface Context {
  readonly issues: ConfigIssue[];
  readonly schemes: readonly string[];
}

type Plain = Record<string, unknown>;

const isPlain: (value: unknown) => value is Plain = isPlainObject;
const join = (path: string, key: string): string => (path ? `${path}.${key}` : key);

/**
 * Validates a boot configuration and fills in defaults. With `{}` the result runs offline: memory
 * store, mock model, no telemetry export. Throws `validation_failed` listing every problem, each
 * with its path, in `details.issues`. Unknown keys are problems at every level, and only plain
 * objects are read: a Map, a class instance or an object with inherited settings is refused.
 */
export function loadConfig(input: unknown): PlatformConfig {
  const context: Context = { issues: [], schemes: schemesOf(input) };
  const value = readField(CONFIG_SPEC, input, '', context);
  if (context.issues.length === 0 && isPlain(value)) checkRequirements(value, context);
  if (context.issues.length > 0) {
    const summary = context.issues.map((issue) => `${issue.path || '(root)'}: ${issue.message}`).join('; ');
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `invalid configuration: ${summary}`, {
      details: { issues: context.issues },
    });
  }
  return deepFreeze(value) as PlatformConfig;
}

/**
 * Maps environment variables to a configuration object for `loadConfig`. Pure: reads only the
 * record it is given. Only the documented names are read; a value that is not a number where one
 * is expected is passed through so that validation reports it.
 */
export function configFromEnv(env: Readonly<Record<string, string | undefined>>): Record<string, unknown> {
  const config: Plain = {};
  for (const [name, path, kind] of ENVIRONMENT_MAP) {
    const text = env[name];
    if (text === undefined) continue;
    const keys = path.split('.');
    const last = keys.pop() as string;
    let target = config;
    for (const key of keys) {
      target[key] ??= {};
      target = target[key] as Plain;
    }
    target[last] = fromText(text, kind);
  }
  return config;
}

function fromText(text: string, kind: 'text' | 'number' | 'list'): unknown {
  if (kind === 'number') return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : text;
  if (kind === 'list') return text.split(',').map((item) => item.trim());
  return text;
}

/** The reference schemes in force while validating: the configured ones when they are well formed. */
function schemesOf(input: unknown): readonly string[] {
  const secrets = isPlain(input) ? input['secrets'] : undefined;
  const schemes = isPlain(secrets) ? secrets['schemes'] : undefined;
  return Array.isArray(schemes) && schemes.every(isSecretScheme) ? (schemes as string[]) : DEFAULT_SECRET_SCHEMES;
}

function readField(spec: FieldSpec, value: unknown, path: string, context: Context): unknown {
  if (spec.type === 'object') return readObject(spec.fields, value, path, context);
  if (value === undefined) return 'default' in spec ? spec.default : undefined;
  const problem = problemWith(spec, value, path, context);
  if (problem) context.issues.push({ path, message: problem });
  return Array.isArray(value) ? [...(value as unknown[])] : value;
}

function readObject(fields: Readonly<Record<string, FieldSpec>>, value: unknown, path: string, context: Context): unknown {
  if (value !== undefined && !isPlain(value)) {
    context.issues.push({ path, message: 'must be a plain object' });
    return undefined;
  }
  const given: Plain = value ?? {};
  for (const key of Object.keys(given)) {
    if (!Object.hasOwn(fields, key)) context.issues.push({ path: join(path, key), message: 'unknown setting' });
  }
  const result: Plain = {};
  for (const [key, spec] of Object.entries(fields)) {
    const field = readField(spec, given[key], join(path, key), context);
    if (field !== undefined) result[key] = field;
  }
  return result;
}

/** Why `value` does not fit `spec`; `undefined` when it does. List items are reported one by one. */
function problemWith(spec: Exclude<FieldSpec, { type: 'object' }>, value: unknown, path: string, context: Context): string | undefined {
  switch (spec.type) {
    case 'enum':
      return typeof value === 'string' && spec.values.includes(value) ? undefined : `must be one of: ${spec.values.join(', ')}`;
    case 'string':
      return typeof value === 'string' && spec.pattern.test(value) ? undefined : `must be ${spec.expected}`;
    case 'integer':
    case 'number': {
      const fits = typeof value === 'number' && Number.isFinite(value) && value >= spec.min && value <= spec.max;
      const whole = spec.type === 'number' || Number.isInteger(value);
      return fits && whole ? undefined : `must be ${spec.type === 'integer' ? 'a whole number' : 'a number'} from ${spec.min} to ${spec.max}`;
    }
    case 'url':
      return urlProblem(value);
    case 'secretRef':
      return secretRefProblem(value, context.schemes);
    case 'stringList':
      if (!Array.isArray(value) || value.length === 0) return 'must be a non-empty list';
      value.forEach((item, index) => {
        const fits = typeof item === 'string' && spec.pattern.test(item);
        if (!fits) context.issues.push({ path: `${path}[${index}]`, message: `must be ${spec.expected}` });
      });
      return undefined;
  }
}

function checkRequirements(config: Plain, context: Context): void {
  for (const { when, require, hint } of CONDITIONAL_REQUIREMENTS) {
    if (lookup(config, when[0]) === when[1] && lookup(config, require) === undefined) {
      context.issues.push({ path: require, message: hint });
    }
  }
}

function lookup(config: Plain, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (isPlain(value) ? value[key] : undefined), config);
}

/**
 * An endpoint is an http or https URL with nothing that could carry a credential: no user or
 * password (`@`), no query (`?`), no fragment (`#`), wherever those characters appear. Provider
 * parameters get their own settings.
 */
function urlProblem(value: unknown): string | undefined {
  const expected = 'must be an http or https URL without credentials, query or fragment';
  if (typeof value !== 'string' || /[\s?#@]/.test(value)) return expected;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return expected;
  }
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '' ? undefined : expected;
}
