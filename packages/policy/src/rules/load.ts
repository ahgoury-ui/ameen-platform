/**
 * Validation of a rule set, whole, before it is stored and again before it is used. An unknown
 * key, field or operator, or a value of the wrong type, is an error here: nothing is left to be
 * found out while deciding, where the only safe answer would be a refusal.
 */
import { AUTH_LEVELS, ErrorCodes, POLICY_EFFECTS, PlatformError, canonicalJson, cryptoRegistry, type CryptoRegistry } from '@ameen/kernel';
import { parseDecimal, compareDecimal } from '../decimal.js';
import { checkComparison, isRecord, type Check } from './load-comparison.js';
import { fieldKind, isDynamicPath, zoneFormatter } from './fields.js';
import type { RuleSet, RuleSetIssue } from './types.js';

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CODE = /^[a-z][a-z0-9_]{0,63}$/;
const UNIT = /^[A-Za-z0-9_-]{1,16}$/;
const ACTION_PATTERN = /^(\*|[A-Za-z0-9][A-Za-z0-9._:-]{0,126}\*?)$/;
const MAX_RULES = 500;
const MAX_LIMITS = 100;
const MAX_ISSUES = 100;
const MAX_DEPTH = 8;
const MAX_CHILDREN = 64;
const MAX_NODES = 5000;
/** The values all the lists of a rule set may hold together: what one decision can be made to compare. */
const MAX_LISTED_VALUES = 20_000;
/** The canonical JSON of a rule set, in characters. */
const MAX_CHARS = 262_144;
const MAX_WINDOW_SECONDS = 366 * 86_400;
const MAX_COUNT = 1000;

function keys(value: Record<string, unknown>, allowed: readonly string[], path: string, check: Check): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) check.issue(`${path}.${key}`, 'unknown key');
}

function text(value: unknown, pattern: RegExp, path: string, check: Check, what: string): value is string {
  if (typeof value === 'string' && pattern.test(value)) return true;
  check.issue(path, `must be ${what}`);
  return false;
}

function optionalText(value: unknown, max: number, path: string, check: Check): void {
  if (value !== undefined && (typeof value !== 'string' || value.length === 0 || value.length > max || !value.isWellFormed())) check.issue(path, `must be a text of 1 to ${max} characters`);
}

function checkCondition(value: unknown, path: string, depth: number, check: Check): void {
  check.nodes += 1;
  if (check.nodes > MAX_NODES) return check.issue(path, `a rule set has at most ${MAX_NODES} conditions`);
  if (depth > MAX_DEPTH) return check.issue(path, `conditions nest at most ${MAX_DEPTH} deep`);
  if (!isRecord(value)) return check.issue(path, 'must be a condition object');
  const names = Object.keys(value);
  const [only] = names;
  if (names.length === 1 && (only === 'all' || only === 'any')) {
    const children = value[only];
    if (!Array.isArray(children) || children.length === 0 || children.length > MAX_CHILDREN) return check.issue(`${path}.${only}`, `must list 1 to ${MAX_CHILDREN} conditions`);
    children.forEach((child, index) => checkCondition(child, `${path}.${only}[${index}]`, depth + 1, check));
    return;
  }
  if (names.length === 1 && only === 'not') return checkCondition(value['not'], `${path}.not`, depth + 1, check);
  keys(value, ['field', 'op', 'value'], path, check);
  checkComparison(value, path, check);
}

function checkEffectParts(rule: Record<string, unknown>, path: string, check: Check): void {
  const effect = rule['effect'];
  if (!POLICY_EFFECTS.includes(effect as never)) check.issue(`${path}.effect`, `must be one of ${POLICY_EFFECTS.join(', ')}`);
  const confirmation = rule['confirmation'];
  if (confirmation !== undefined) {
    if (effect !== 'confirm') check.issue(`${path}.confirmation`, 'belongs to the effect confirm only');
    if (!isRecord(confirmation)) check.issue(`${path}.confirmation`, 'must be an object');
    else {
      keys(confirmation, ['expiresInMs', 'dualControl', 'prompt'], `${path}.confirmation`, check);
      const expires = confirmation['expiresInMs'];
      if (expires !== undefined && (!Number.isSafeInteger(expires) || (expires as number) < 1000 || (expires as number) > 86_400_000)) check.issue(`${path}.confirmation.expiresInMs`, 'must be a whole number from 1000 to 86400000');
      if (confirmation['dualControl'] !== undefined && typeof confirmation['dualControl'] !== 'boolean') check.issue(`${path}.confirmation.dualControl`, 'must be true or false');
      const prompt = confirmation['prompt'];
      if (prompt !== undefined && (!isRecord(prompt) || Object.keys(prompt).length > 32 || Object.values(prompt).some((line) => typeof line !== 'string' || line.length > 1000))) check.issue(`${path}.confirmation.prompt`, 'must map up to 32 locales to texts of up to 1000 characters');
    }
  }
  const level = rule['requiredAuthLevel'];
  if (level !== undefined && (effect !== 'step_up' || !AUTH_LEVELS.includes(level as never) || level === 'anonymous')) check.issue(`${path}.requiredAuthLevel`, 'belongs to the effect step_up and names a level above anonymous');
  if (rule['queue'] !== undefined && (effect !== 'escalate' || typeof rule['queue'] !== 'string' || !ID.test(rule['queue']))) check.issue(`${path}.queue`, 'belongs to the effect escalate and is a short lowercase name');
}

function checkRule(value: unknown, path: string, seen: Set<string>, check: Check): void {
  if (!isRecord(value)) return check.issue(path, 'must be a rule object');
  keys(value, ['id', 'description', 'when', 'effect', 'reason', 'confirmation', 'requiredAuthLevel', 'queue'], path, check);
  if (text(value['id'], ID, `${path}.id`, check, 'a short lowercase id')) {
    if (seen.has(value['id'])) check.issue(`${path}.id`, 'is used by another rule or limit');
    seen.add(value['id']);
  }
  optionalText(value['description'], 512, `${path}.description`, check);
  checkCondition(value['when'], `${path}.when`, 1, check);
  checkEffectParts(value, path, check);
  const reason = value['reason'];
  if (reason === undefined) return;
  if (!isRecord(reason)) return check.issue(`${path}.reason`, 'must be an object');
  keys(reason, ['code', 'message'], `${path}.reason`, check);
  text(reason['code'], CODE, `${path}.reason.code`, check, 'a lowercase code');
  optionalText(reason['message'], 512, `${path}.reason.message`, check);
}

function checkVelocity(value: Record<string, unknown>, path: string, check: Check): void {
  if (!['customer', 'session', 'tenant'].includes(value['per'] as string)) check.issue(`${path}.per`, 'must be customer, session or tenant');
  const window = value['windowSeconds'];
  if (!Number.isSafeInteger(window) || (window as number) < 1 || (window as number) > MAX_WINDOW_SECONDS) check.issue(`${path}.windowSeconds`, `must be a whole number from 1 to ${MAX_WINDOW_SECONDS}`);
  const count = value['maxCount'];
  if (!Number.isSafeInteger(count) || (count as number) < 1 || (count as number) > MAX_COUNT) check.issue(`${path}.maxCount`, `must be a whole number from 1 to ${MAX_COUNT}`);
  if (value['maxTotal'] !== undefined) checkQuantity(value['maxTotal'], `${path}.maxTotal`, check);
}

function checkQuantity(value: unknown, path: string, check: Check): void {
  const parsed = typeof value === 'string' ? parseDecimal(value) : undefined;
  if (!parsed || compareDecimal(parsed, { units: 0n, scale: 0 }) < 0) check.issue(path, 'must be a decimal text that is not negative, such as "5000.00"');
}

function checkLimit(value: unknown, path: string, seen: Set<string>, check: Check): void {
  if (!isRecord(value)) return check.issue(path, 'must be a limit object');
  const kind = value['kind'];
  if (kind !== 'ceiling' && kind !== 'velocity') return check.issue(`${path}.kind`, 'must be ceiling or velocity');
  const own = kind === 'ceiling' ? ['max'] : ['per', 'windowSeconds', 'maxCount', 'maxTotal'];
  keys(value, ['id', 'kind', 'actions', 'currency', 'effect', ...own], path, check);
  if (text(value['id'], ID, `${path}.id`, check, 'a short lowercase id')) {
    if (seen.has(value['id'])) check.issue(`${path}.id`, 'is used by another rule or limit');
    seen.add(value['id']);
  }
  const actions = value['actions'];
  if (!Array.isArray(actions) || actions.length === 0 || actions.length > 64 || actions.some((action) => typeof action !== 'string' || !ACTION_PATTERN.test(action))) {
    check.issue(`${path}.actions`, 'must list 1 to 64 action ids; a trailing * covers every id with that start');
  }
  if (value['currency'] !== undefined) text(value['currency'], UNIT, `${path}.currency`, check, 'a short code');
  if (value['effect'] !== undefined && value['effect'] !== 'deny' && value['effect'] !== 'escalate') check.issue(`${path}.effect`, 'must be deny or escalate');
  if (kind === 'ceiling') checkQuantity(value['max'], `${path}.max`, check);
  else checkVelocity(value, path, check);
}

function checkSettings(value: Record<string, unknown>, check: Check): void {
  if (value['schema'] !== 1) check.issue('$.schema', 'must be 1');
  text(value['version'], VERSION, '$.version', check, '1 to 64 letters, digits, dots, hyphens or underscores');
  optionalText(value['description'], 1024, '$.description', check);
  if (value['defaultEffect'] !== undefined && value['defaultEffect'] !== 'deny' && value['defaultEffect'] !== 'escalate') check.issue('$.defaultEffect', 'must be deny or escalate');
  const zone = value['timeZone'];
  if (zone !== undefined) {
    try {
      if (typeof zone !== 'string' || zone.length > 64) throw new RangeError('not a zone');
      zoneFormatter(zone);
    } catch {
      check.issue('$.timeZone', 'must be a time zone name the runtime knows, such as Asia/Dubai');
    }
  }
  const amount = value['amount'];
  if (amount === undefined) return;
  if (!isRecord(amount)) return check.issue('$.amount', 'must be an object');
  keys(amount, ['field', 'currencyField'], '$.amount', check);
  for (const name of ['field', 'currencyField']) {
    const path = amount[name];
    if ((path !== undefined || name === 'field') && (typeof path !== 'string' || !isDynamicPath(path) || fieldKind(path) !== 'dynamic')) check.issue(`$.amount.${name}`, 'must be a path under args or context');
  }
}

function tooLarge(input: unknown): boolean {
  try {
    return canonicalJson(input).length > MAX_CHARS;
  } catch {
    return true;
  }
}

/** Everything wrong with a rule set; empty when it is valid. */
export function checkRuleSet(input: unknown): RuleSetIssue[] {
  const issues: RuleSetIssue[] = [];
  const check: Check = { nodes: 0, work: 0, usesTime: false, issue: (path, message) => void (issues.length < MAX_ISSUES && issues.push({ path, message })) };
  if (!isRecord(input)) return [{ path: '$', message: 'a rule set must be an object' }];
  keys(input, ['schema', 'version', 'description', 'timeZone', 'defaultEffect', 'amount', 'rules', 'limits'], '$', check);
  checkSettings(input, check);
  const seen = new Set<string>();
  const { rules, limits } = input;
  if (!Array.isArray(rules) || rules.length > MAX_RULES) check.issue('$.rules', `must list up to ${MAX_RULES} rules`);
  else rules.forEach((rule, index) => checkRule(rule, `$.rules[${index}]`, seen, check));
  if (limits !== undefined) {
    if (!Array.isArray(limits) || limits.length > MAX_LIMITS) check.issue('$.limits', `must list up to ${MAX_LIMITS} limits`);
    else limits.forEach((limit, index) => checkLimit(limit, `$.limits[${index}]`, seen, check));
  }
  if (check.usesTime && input['timeZone'] === undefined) check.issue('$.timeZone', 'is required because a rule reads a time field');
  if (check.work > MAX_LISTED_VALUES) check.issue('$.rules', `the lists of a rule set hold at most ${MAX_LISTED_VALUES} values together`);
  if (issues.length === 0 && tooLarge(input)) check.issue('$', `a rule set is at most ${MAX_CHARS} characters of JSON`);
  return issues;
}

/** A rule set that passed validation, with the digest that identifies exactly this content. */
export interface LoadedRuleSet {
  readonly content: RuleSet;
  /** `sha-256:<digest of the canonical JSON of the content>`. */
  readonly digest: string;
  /** What a decision reports and a receipt records: `<version>@<digest>`. */
  readonly policyVersion: string;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** `validation_failed`, with every issue in `details.issues`, unless the rule set is valid. */
export function loadRuleSet(input: unknown, crypto: CryptoRegistry = cryptoRegistry): LoadedRuleSet {
  const issues = checkRuleSet(input);
  if (issues.length > 0) {
    const first = issues[0] as RuleSetIssue;
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `rule set is not valid: ${first.path} ${first.message}${issues.length > 1 ? ` (and ${issues.length - 1} more)` : ''}`, { details: { issues } });
  }
  const canonical = canonicalJson(input);
  const content = deepFreeze(JSON.parse(canonical) as RuleSet);
  const digest = crypto.formatDigest(crypto.hash('sha-256', canonical));
  return Object.freeze({ content, digest, policyVersion: `${content.version}@${digest}` });
}
