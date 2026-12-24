/** Made-up personal values. The numbers have the right form and belong to nobody: they come from published examples. */
import assert from 'node:assert/strict';

export const PII = {
  name: 'Zubaida Khalifa',
  firstName: 'Zubaida',
  email: 'zubaida.k@mail.example',
  phone: '+971 50 123 4567',
  phoneNumber: 971501234567,
  digits: '971501234567',
  card: '4111 1111 1111 1111',
  account: 'GB82 WEST 1234 5698 7654 32',
  address: '14 Palm Crescent, Flat 9',
} as const;

/** Looks for the values in any spacing and any case, also written as numbers. */
export function assertNoPii(text: string): void {
  const squeezed = text.toLowerCase().replace(/[\s()+-]/g, '');
  for (const [kind, value] of Object.entries(PII)) assert.ok(!squeezed.includes(String(value).toLowerCase().replace(/[\s()+-]/g, '')), `${kind} was found`);
}
