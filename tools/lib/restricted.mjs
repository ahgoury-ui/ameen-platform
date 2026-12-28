/**
 * What a cluster asks of pods that are not trusted, looked up in rendered objects:
 * `restricted-v2`, the default constraints of OpenShift, and `restricted`, the strictest Pod Security
 * Standard of Kubernetes. Stricter than both where this platform promises more: a file system that is
 * only read, no added right at all, no token, and seccomp said and not left to a default.
 */

/** @typedef {Record<string, any>} Plain */
/** @typedef {'restricted-v2' | 'restricted'} Rules */

const VOLUMES = new Set(['configMap', 'csi', 'downwardAPI', 'emptyDir', 'ephemeral', 'persistentVolumeClaim', 'projected', 'secret']);
/** What no pod may ask for, whatever the value. */
const NEVER = ['hostNetwork', 'hostPID', 'hostIPC', 'shareProcessNamespace'];

/** The pod of an object that makes one. @param {Plain} object @returns {Plain | undefined} */
export function podOf({ kind, spec }) {
  if (kind === 'Pod') return { spec };
  if (kind === 'CronJob') return spec.jobTemplate.spec.template;
  return ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job'].includes(kind) ? spec.template : undefined;
}

/** @param {Plain} pod */
export const containersOf = ({ spec }) => [...(spec.initContainers ?? []), ...(spec.containers ?? []), ...(spec.ephemeralContainers ?? [])];

/** @param {Plain} given a `securityContext` @param {Rules} rules @returns {string[]} */
function identity(given, rules) {
  const { runAsUser, runAsGroup, fsGroup, seLinuxOptions, seccompProfile, appArmorProfile, windowsOptions, sysctls, procMount } = given;
  const range = rules === 'restricted-v2';
  return [
    range && runAsUser !== undefined && 'names a user, where the namespace gives one',
    range && fsGroup !== undefined && 'names a group for its volumes, where the namespace gives one',
    range && runAsGroup !== undefined && runAsGroup !== 0 && 'names a group other than 0',
    runAsUser === 0 && 'runs as root',
    given['runAsNonRoot'] === false && 'may run as root',
    seLinuxOptions !== undefined && 'names SELinux options',
    seccompProfile !== undefined && seccompProfile.type !== 'RuntimeDefault' && 'has another seccomp profile than RuntimeDefault',
    appArmorProfile !== undefined && appArmorProfile.type !== 'RuntimeDefault' && 'has another AppArmor profile than RuntimeDefault',
    windowsOptions !== undefined && 'names options of Windows',
    sysctls !== undefined && 'changes the kernel',
    procMount !== undefined && procMount !== 'Default' && 'sees more of /proc',
  ].filter((one) => typeof one === 'string');
}

/** Probes and steps that the node would send to another host than the pod. @param {Plain} container @returns {string[]} */
function askingOthers({ livenessProbe, readinessProbe, startupProbe, lifecycle = {} }) {
  const handlers = Object.entries({ livenessProbe, readinessProbe, startupProbe, postStart: lifecycle.postStart, preStop: lifecycle.preStop });
  return handlers.filter(([, handler]) => handler?.httpGet?.host || handler?.tcpSocket?.host).map(([name]) => `has a ${name} that asks another host`);
}

/** @param {Plain} container @param {Plain} ofPod @returns {string[]} */
function walls({ securityContext: own = {}, ports = [] }, ofPod) {
  const { capabilities = {}, allowPrivilegeEscalation, privileged, readOnlyRootFilesystem } = own;
  return [
    privileged && 'is privileged',
    allowPrivilegeEscalation !== false && 'may gain rights (allowPrivilegeEscalation)',
    !(capabilities.drop ?? []).includes('ALL') && 'does not drop every capability',
    (capabilities.add ?? []).length > 0 && `adds capabilities (${(capabilities.add ?? []).join(', ')})`,
    readOnlyRootFilesystem !== true && 'can write to its file system',
    (own.runAsNonRoot ?? ofPod['runAsNonRoot']) !== true && 'does not say that it is not root',
    (own.seccompProfile ?? ofPod['seccompProfile'])?.type === undefined && 'says no seccomp profile',
    ports.some((/** @type {Plain} */ { hostPort }) => hostPort) && 'takes a port of the node',
  ].filter((one) => typeof one === 'string');
}

/** @param {Plain} spec */
const hasToken = ({ volumes = [] }) => volumes.some((/** @type {Plain} */ { projected }) => projected?.sources?.some((/** @type {Plain} */ { serviceAccountToken }) => serviceAccountToken !== undefined));

/**
 * Every breach of the rules, with the place where it is.
 * @param {readonly Plain[]} objects @param {Rules} rules @returns {string[]}
 */
export function breachesOf(objects, rules) {
  return objects.flatMap((object) => {
    const pod = podOf(object);
    if (!pod) return [];
    const { spec } = pod;
    const ofPod = spec.securityContext ?? {};
    const found = [
      ...identity(ofPod, rules),
      ...NEVER.filter((name) => spec[name]).map((name) => `asks for ${name}`),
      ...(spec.automountServiceAccountToken === false && !hasToken(spec) ? [] : ['is given a token of the cluster']),
      ...(spec.volumes ?? []).flatMap((/** @type {Plain} */ volume) => Object.keys(volume).filter((key) => key !== 'name' && !VOLUMES.has(key)).map((key) => `has a volume of the kind ${key}`)),
      ...Object.keys(pod['metadata']?.annotations ?? {}).filter((name) => /seccomp|apparmor/.test(name)).map((name) => `has the annotation ${name}`),
    ].map((breach) => `${object['kind']}/${object['metadata'].name} ${breach}`);
    return [...found, ...containersOf(pod).flatMap((container) => [...identity(container.securityContext ?? {}, rules), ...walls(container, ofPod), ...askingOthers(container)].map((breach) => `${object['kind']}/${object['metadata'].name}, container ${container.name}, ${breach}`))];
  });
}
