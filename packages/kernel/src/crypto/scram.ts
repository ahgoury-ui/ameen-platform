import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { ErrorCodes, PlatformError } from '../errors.js';
import { randomBytes } from './random.js';

const ITERATIONS = 4096;

/**
 * What PostgreSQL keeps in place of a password (SCRAM-SHA-256, RFC 5802 and 7677), in the form that its CREATE ROLE
 * takes. So a statement that sets a password has none in it, and neither has a log in which that statement ends.
 */
export function postgresPasswordVerifier(password: string, salt: Uint8Array = randomBytes(16)): string {
  // Other characters would first have to be brought into one form (SASLprep), and the client that signs in must do the same.
  if (!/^[\x20-\x7e]+$/.test(password)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'a password for the database is of printable ASCII characters');
  const salted = pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256');
  const keyed = (words: string): Buffer => createHmac('sha256', salted).update(words).digest();
  const stored = createHash('sha256').update(keyed('Client Key')).digest('base64');
  return `SCRAM-SHA-256$${ITERATIONS}:${Buffer.from(salt).toString('base64')}$${stored}:${keyed('Server Key').toString('base64')}`;
}
