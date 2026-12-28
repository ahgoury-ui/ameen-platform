/** The lint for restricted clusters finds every breach that is planted. That the chart has none is tested in tools/chart, where there is a Helm. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { breachesOf } from '../lib/restricted.mjs';

type Plain = Record<string, any>;
const container = (): Plain => ({ name: 'server', securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] }, readOnlyRootFilesystem: true } });
const template = (): Plain => ({ spec: { automountServiceAccountToken: false, securityContext: { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } }, containers: [container()], initContainers: [{ ...container(), name: 'reader' }], volumes: [{ name: 'config', configMap: { name: 'ameen' } }] } });
const deployment = (of = template()): Plain => ({ kind: 'Deployment', metadata: { name: 'ameen' }, spec: { template: of } });

/** What is found when one thing is changed. */
function planted(change: (pod: Plain) => void, rules: 'restricted-v2' | 'restricted' = 'restricted-v2'): string {
  const pod = template();
  change(pod);
  return breachesOf([deployment(pod)], rules).join('\n');
}

test('a pod with every wall has no breach, by both rules, and what makes no pod is not looked at', () => {
  for (const rules of ['restricted-v2', 'restricted'] as const) assert.deepEqual(breachesOf([deployment(), { kind: 'Service', metadata: { name: 'ameen' }, spec: {} }], rules), []);
});

const BREACHES: readonly (readonly [string, (pod: Plain) => void, RegExp])[] = [
  ['a capability is added', ({ spec }) => (spec.containers[0].securityContext.capabilities.add = ['NET_ADMIN']), /container server, adds capabilities \(NET_ADMIN\)/],
  ['also the one that both rules let pass', ({ spec }) => (spec.containers[0].securityContext.capabilities.add = ['NET_BIND_SERVICE']), /adds capabilities/],
  ['not every capability is dropped', ({ spec }) => (spec.containers[0].securityContext.capabilities.drop = ['NET_RAW']), /does not drop every capability/],
  ['it may gain rights', ({ spec }) => delete spec.containers[0].securityContext.allowPrivilegeEscalation, /may gain rights/],
  ['it is privileged', ({ spec }) => (spec.containers[0].securityContext.privileged = true), /is privileged/],
  ['it can write to its file system', ({ spec }) => (spec.containers[0].securityContext.readOnlyRootFilesystem = false), /can write/],
  ['no seccomp profile', ({ spec }) => delete spec.securityContext.seccompProfile, /says no seccomp profile/],
  ['a seccomp profile that lets everything pass', ({ spec }) => (spec.containers[0].securityContext.seccompProfile = { type: 'Unconfined' }), /another seccomp profile/],
  ['a seccomp profile of the node', ({ spec }) => (spec.securityContext.seccompProfile = { type: 'Localhost', localhostProfile: 'x' }), /another seccomp profile/],
  ['root', ({ spec }) => (spec.securityContext.runAsUser = 0), /runs as root/],
  ['nothing says that it is not root', ({ spec }) => delete spec.securityContext.runAsNonRoot, /does not say that it is not root/],
  ['a container takes it back', ({ spec }) => (spec.containers[0].securityContext.runAsNonRoot = false), /may run as root/],
  ['the network of the node', ({ spec }) => (spec.hostNetwork = true), /asks for hostNetwork/],
  ['a port of the node', ({ spec }) => (spec.containers[0].ports = [{ containerPort: 1, hostPort: 1 }]), /takes a port of the node/],
  ['a directory of the node', ({ spec }) => spec.volumes.push({ name: 'x', hostPath: { path: '/' } }), /volume of the kind hostPath/],
  ['a token of the cluster', ({ spec }) => delete spec.automountServiceAccountToken, /given a token/],
  ['a container that starts before the others', ({ spec }) => (spec.initContainers[0].securityContext = {}), /container reader, may gain rights/],
  ['the containers see the processes of each other', ({ spec }) => (spec.shareProcessNamespace = true), /asks for shareProcessNamespace/],
  ['no AppArmor for the pod', ({ spec }) => (spec.securityContext.appArmorProfile = { type: 'Unconfined' }), /another AppArmor profile/],
  ['no AppArmor for a container', ({ spec }) => (spec.initContainers[0].securityContext.appArmorProfile = { type: 'Unconfined' }), /container reader, has another AppArmor profile/],
  ['an AppArmor profile by the annotation of before', (pod) => (pod['metadata'] = { annotations: { 'container.apparmor.security.beta.kubernetes.io/server': 'unconfined' } }), /has the annotation container\.apparmor/],
  ['the processes of the node', ({ spec }) => (spec.hostPID = true), /asks for hostPID/],
  ['the memory others on the node share', ({ spec }) => (spec.hostIPC = true), /asks for hostIPC/],
  ['a setting of the kernel', ({ spec }) => (spec.securityContext.sysctls = [{ name: 'net.ipv4.ping_group_range', value: '0 1' }]), /changes the kernel/],
  ['all of /proc', ({ spec }) => (spec.containers[0].securityContext.procMount = 'Unmasked'), /sees more of \/proc/],
  ['a process of the node, as Windows has it', ({ spec }) => (spec.securityContext.windowsOptions = { hostProcess: true }), /names options of Windows/],
  ['a container that is added to a running pod', ({ spec }) => (spec.ephemeralContainers = [{ name: 'debug', securityContext: {} }]), /container debug, may gain rights/],
  ['a token of the cluster among its files', ({ spec }) => spec.volumes.push({ name: 'x', projected: { sources: [{ serviceAccountToken: { path: 'token' } }] } }), /given a token/],
  ['a probe that asks another machine', ({ spec }) => (spec.containers[0].readinessProbe = { httpGet: { host: '10.0.0.1', port: 80 } }), /container server, has a readinessProbe that asks another host/],
  ['a step at its end that asks another machine', ({ spec }) => (spec.containers[0].lifecycle = { preStop: { tcpSocket: { host: '10.0.0.1', port: 80 } } }), /container server, has a preStop that asks another host/],
  ['SELinux options', ({ spec }) => (spec.securityContext.seLinuxOptions = { type: 'spc_t' }), /names SELinux options/],
];

for (const [name, change, found] of BREACHES) {
  test(`found: ${name}`, () => {
    for (const rules of ['restricted-v2', 'restricted'] as const) assert.match(planted(change, rules), found);
  });
}

test('OpenShift gives the user and the group itself: naming one is a breach there, and none on Kubernetes', () => {
  for (const change of [({ spec }: Plain) => (spec.securityContext.runAsUser = 65532), ({ spec }: Plain) => (spec.initContainers[0].securityContext.runAsUser = 65533), ({ spec }: Plain) => (spec.securityContext.fsGroup = 65532)]) {
    assert.match(planted(change), /where the namespace gives one/);
    assert.equal(planted(change, 'restricted'), '');
  }
});

test('every kind that makes pods is looked at', () => {
  const pod = template();
  pod['spec'].containers[0].securityContext.privileged = true;
  const [metadata, inJob] = [{ name: 'x' }, { template: pod }];
  const objects = [{ kind: 'Pod', metadata, spec: pod['spec'] }, { kind: 'CronJob', metadata, spec: { jobTemplate: { spec: inJob } } }, ...['Job', 'StatefulSet', 'DaemonSet', 'ReplicaSet'].map((kind) => ({ kind, metadata, spec: inJob }))];
  assert.equal(breachesOf(objects, 'restricted-v2').length, objects.length);
});
