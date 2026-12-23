import { systemClock, type Clock } from './clock.js';
import { cryptoRegistry } from './crypto/index.js';
import { ErrorCodes, PlatformError } from './errors.js';

/** Makes identifiers. Code takes an `IdGenerator` instead of making its own, so tests control them. */
export interface IdGenerator {
  /** A new identifier, `prefix_` first when a prefix is given. */
  next(prefix?: string): string;
}

export interface IdGeneratorOptions {
  readonly clock?: Clock;
  /** Source of random bytes. Defaults to the crypto registry. */
  readonly randomBytes?: (length: number) => Uint8Array;
}

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const PREFIX_PATTERN = /^[a-z][a-z0-9]{0,15}$/;
const RANDOM_BYTES = 10;

/**
 * Identifiers of 26 lowercase characters: 48 bits of time, then 80 random bits, in Crockford
 * base 32. They sort by creation time to the millisecond and are safe in URLs, keys and file names.
 * They are identifiers, not secrets: use `cryptoRegistry.randomToken()` for anything that grants access.
 */
export function createIdGenerator(options: IdGeneratorOptions = {}): IdGenerator {
  const clock = options.clock ?? systemClock;
  const random = options.randomBytes ?? ((length: number) => cryptoRegistry.randomBytes(length));
  return {
    next(prefix) {
      if (prefix !== undefined && !PREFIX_PATTERN.test(prefix)) {
        throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'id prefix must be 1 to 16 lowercase letters or digits, starting with a letter');
      }
      const bytes = random(RANDOM_BYTES);
      if (bytes.length !== RANDOM_BYTES) throw new PlatformError(ErrorCodes.INTERNAL, 'random source returned the wrong length');
      const id = encodeTime(clock.now()) + encodeBytes(bytes);
      return prefix === undefined ? id : `${prefix}_${id}`;
    },
  };
}

function encodeTime(ms: number): string {
  if (!Number.isInteger(ms) || ms < 0 || ms >= 2 ** 48) throw new PlatformError(ErrorCodes.INTERNAL, 'clock is out of range for an id');
  let text = '';
  let rest = ms;
  for (let index = 0; index < 10; index += 1) {
    text = ALPHABET.charAt(rest % 32) + text;
    rest = Math.floor(rest / 32);
  }
  return text;
}

/** 80 bits as 16 characters of 5 bits each. */
function encodeBytes(bytes: Uint8Array): string {
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let text = '';
  for (let index = 0; index < 16; index += 1) {
    text = ALPHABET.charAt(Number(bits & 31n)) + text;
    bits >>= 5n;
  }
  return text;
}
