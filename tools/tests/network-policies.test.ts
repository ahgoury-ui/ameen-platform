/** What Kubernetes refuses of an address block and no schema says. That the chart has none is tested in tools/chart. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exceptsOutside } from '../lib/network-policies.mjs';

const policy = (cidr: string, except: readonly string[]) => ({ kind: 'NetworkPolicy', metadata: { name: 'out' }, spec: { egress: [{ to: [{ ipBlock: { cidr, except } }] }] } });

test('an exception lies in its block, and is smaller', () => {
  assert.deepEqual(exceptsOutside([policy('0.0.0.0/0', ['10.0.0.0/8', '169.254.0.0/16']), policy('::/0', ['::/96', '64:ff9b::/96', 'fc00::/7', 'fe80::/10']), policy('10.0.0.0/8', ['10.1.2.0/24'])]), []);
  for (const [cidr, except] of [['10.0.0.0/8', '11.0.0.0/16'], ['10.0.0.0/8', '10.0.0.0/8'], ['10.1.0.0/16', '10.0.0.0/8'], ['fc00::/7', 'fe80::/10'], ['::/0', '10.0.0.0/8'], ['0.0.0.0/0', 'nonsense'], ['0.0.0.0/0', '10.0.0.0/33']] as const) assert.equal(exceptsOutside([policy(cidr, [except])]).length, 1, `${except} in ${cidr}`);
});

test('an IPv4 address written as IPv6 is one of IPv4 to Kubernetes, and so in no block of IPv6', () => {
  assert.deepEqual(exceptsOutside([policy('::/0', ['::ffff:0:0/96'])]), ['NetworkPolicy/out: ::ffff:0:0/96 is not a part of ::/0']);
  assert.equal(exceptsOutside([policy('::/0', ['::ffff:10.0.0.0/104'])]).length, 1);
});

test('who may come in is looked at as well', () => {
  assert.equal(exceptsOutside([{ kind: 'NetworkPolicy', metadata: { name: 'in' }, spec: { ingress: [{ from: [{ ipBlock: { cidr: '10.0.0.0/8', except: ['11.0.0.0/16'] } }] }] } }]).length, 1);
});
