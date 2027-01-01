/** Each way out for invoices that is in the repository holds what the port promises. */
import { test } from 'node:test';
import { createDocumentBilling } from '../../packages/server/src/billing.js';
import { standIn } from '../../packages/control-plane/tests/metering-kit.js';
import { holdsThePort } from './billing-port.js';

test('the documents that a person takes', async () => holdsThePort(createDocumentBilling()));

test('a company that sends them, as the tests have it: the same id twice is one invoice', async () => {
  const other = standIn();
  await holdsThePort(other, () => [...other.got.keys()]);
});
