import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, isPlatformError, publicMessageFor, toPlatformError } from '../src/index.js';

/** The catalogue is a stored contract: receipts, logs and clients keep these strings. */
const PINNED = {
  TENANT_MISSING: 'tenant_missing',
  TENANT_SCOPE_VIOLATION: 'tenant_scope_violation',
  VALIDATION_FAILED: 'validation_failed',
  NOT_FOUND: 'not_found',
  CONFLICT: 'conflict',
  UNAUTHENTICATED: 'unauthenticated',
  FORBIDDEN: 'forbidden',
  POLICY_DENIED: 'policy_denied',
  CONFIRMATION_REQUIRED: 'confirmation_required',
  CONFIRMATION_INVALID: 'confirmation_invalid',
  BINDING_MISSING: 'binding_missing',
  CREDENTIAL_MISSING: 'credential_missing',
  CONSENT_MISSING: 'consent_missing',
  SIGNATURE_INVALID: 'signature_invalid',
  INTEGRITY_FAILED: 'integrity_failed',
  ALGORITHM_UNSUPPORTED: 'algorithm_unsupported',
  ALGORITHM_MISMATCH: 'algorithm_mismatch',
  ALGORITHM_NOT_ALLOWED: 'algorithm_not_allowed',
  RESIDENCY_VIOLATION: 'residency_violation',
  BUDGET_EXHAUSTED: 'budget_exhausted',
  RATE_LIMITED: 'rate_limited',
  TIMEOUT: 'timeout',
  UNAVAILABLE: 'unavailable',
  OUTCOME_UNKNOWN: 'outcome_unknown',
  INTERNAL: 'internal',
};

test('the error catalogue is pinned', () => {
  assert.deepEqual({ ...ErrorCodes }, PINNED);
  assert.ok(Object.isFrozen(ErrorCodes));
});

test('every code has a governed public message', () => {
  for (const code of Object.values(ErrorCodes)) {
    const message = publicMessageFor(code);
    assert.ok(message.length > 10, code);
    assert.doesNotMatch(message, /undefined|Error|stack/);
  }
});

test('the public form never carries the internal detail, the details or the cause', () => {
  const cause = new Error('connect ECONNREFUSED 10.0.0.7:5432');
  const error = new PlatformError(ErrorCodes.UNAVAILABLE, 'store pool exhausted for tenant demo-shop', {
    cause,
    details: { host: '10.0.0.7' },
  });
  assert.equal(error.code, 'unavailable');
  assert.equal(error.cause, cause);
  assert.equal(error.message, 'store pool exhausted for tenant demo-shop');
  assert.deepEqual(error.details, { host: '10.0.0.7' });
  const shown = error.toPublic();
  assert.deepEqual(shown, { code: 'unavailable', message: publicMessageFor('unavailable'), retryable: true });
  const serialised = JSON.stringify({ error });
  assert.doesNotMatch(serialised, /10\.0\.0\.7|pool|demo-shop|ECONNREFUSED/);
  assert.deepEqual(JSON.parse(serialised).error, shown);
});

test('only transient codes are retryable', () => {
  const retryable = Object.values(ErrorCodes).filter((code) => new PlatformError(code).retryable);
  assert.deepEqual(retryable.sort(), ['rate_limited', 'timeout', 'unavailable']);
});

test('an unknown code is refused', () => {
  assert.throws(() => new PlatformError('made_up' as never), /unknown error code/);
});

test('toPlatformError keeps platform errors and wraps anything else as internal', () => {
  const known = new PlatformError(ErrorCodes.CONFLICT);
  assert.equal(toPlatformError(known), known);
  const wrapped = toPlatformError(new TypeError('x is not a function'));
  assert.ok(isPlatformError(wrapped));
  assert.equal(wrapped.code, 'internal');
  assert.doesNotMatch(wrapped.toPublic().message, /not a function/);
  assert.ok(wrapped.cause instanceof TypeError);
  assert.equal(toPlatformError('plain string').code, 'internal');
  assert.equal(isPlatformError(new Error('no')), false);
});
