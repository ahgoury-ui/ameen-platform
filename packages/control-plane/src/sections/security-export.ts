/** Where a tenant's security events are sent: seen by whoever watches over it, changed by two people. */
import type { JsonObject } from '@ameen/kernel';
import type { ControlPlaneDeps } from '../deps.js';
import { NONE } from '../input.js';
import { SECURITY_EXPORT_KIND } from '../kinds.js';
import { routes, type Call, type Route } from '../route.js';

export function securityExportRoutes({ securityExport, policy: { approvals } }: ControlPlaneDeps): readonly Route[] {
  const ask = async ({ scope, input, by }: Call, settings: JsonObject | null): Promise<object> =>
    ({ change: await approvals.submit(scope, { kind: SECURITY_EXPORT_KIND, payload: { settings, replaces: input.integer('version') }, reason: input.text('reason'), maker: by }) });
  return routes('tenant', 'security-export', [
    { method: 'GET', path: '/security-export', permission: ['security.manage', 'audit.read'], writes: false, input: NONE, summary: 'Where security events are sent, and whether they arrive.', run: ({ scope }) => securityExport.view(scope) },
    {
      method: 'POST', path: '/security-export/changes', permission: ['security.manage'], writes: true, input: { url: 'text', credentialRef: 'text', scheme: 'text?', version: 'integer', reason: 'reason' }, summary: 'Asks for security events to be sent to an address, with a reference to the secret that opens it. A second person decides.',
      run: (call) => ask(call, securityExport.check(call.scope, { url: call.input.text('url'), credentialRef: call.input.text('credentialRef'), ...(call.input.has('scheme') ? { scheme: call.input.text('scheme') } : {}) }) as JsonObject),
    },
    { method: 'POST', path: '/security-export/off', permission: ['security.manage'], writes: true, input: { version: 'integer', reason: 'reason' }, summary: 'Asks for the export to be switched off. A second person decides, and that it was switched off is the last event that is sent.', run: (call) => ask(call, null) },
  ]);
}
