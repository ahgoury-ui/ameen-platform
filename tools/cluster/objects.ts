/** The objects an operator has beside the chart: a database and certificates. The secrets and the volume are made as the guide says. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../tests/server-helpers.js';
import { DATA, NODE, RELEASE, SPACE } from './kube.js';

type Plain = Record<string, any>;
export const [API_PORT, FRONT_PORT, DATABASE_PORT] = [30080, 30081, 30432];
const compose = readFileSync(join(ROOT, 'deploy/compose/compose.yaml'), 'utf8');
const image = /image: (docker\.io\/pgvector\/\S+)/.exec(compose)?.[1];
const roles = readFileSync(join(ROOT, 'deploy/compose/postgres/10-roles.sh'), 'utf8');

const secret = (namespace: string, name: string, stringData: Readonly<Record<string, string>>): Plain => ({ apiVersion: 'v1', kind: 'Secret', metadata: { namespace, name }, stringData });

/** The same image, roles and secrets as in the recipe for one machine. What it holds is gone with its pod. */
export const database = (secrets: Readonly<Record<string, string>>): Plain[] => [
  { apiVersion: 'v1', kind: 'Namespace', metadata: { name: DATA } },
  secret(DATA, 'postgres', secrets),
  { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: DATA, name: 'postgres' }, data: { '10-roles.sh': roles } },
  { apiVersion: 'v1', kind: 'Service', metadata: { namespace: DATA, name: 'postgres' }, spec: { type: 'NodePort', selector: { app: 'postgres' }, ports: [{ port: 5432, nodePort: DATABASE_PORT }] } },
  {
    apiVersion: 'apps/v1', kind: 'Deployment', metadata: { namespace: DATA, name: 'postgres' },
    spec: {
      selector: { matchLabels: { app: 'postgres' } },
      template: {
        metadata: { labels: { app: 'postgres' } },
        spec: {
          containers: [{
            name: 'postgres', image,
            env: [{ name: 'POSTGRES_PASSWORD_FILE', value: '/run/secrets/postgres-password' }],
            volumeMounts: [{ name: 'secrets', mountPath: '/run/secrets', readOnly: true }, { name: 'roles', mountPath: '/docker-entrypoint-initdb.d' }],
            // Over the network: while the roles are made it listens to its own machine only.
            readinessProbe: { tcpSocket: { port: 5432 }, periodSeconds: 2 },
          }],
          automountServiceAccountToken: false,
          volumes: [{ name: 'secrets', secret: { secretName: 'postgres' } }, { name: 'roles', configMap: { name: 'postgres' } }],
        },
      },
    },
  },
];

/** What else the operator of this test has in the namespace of the release. */
export const own = (ca: string): Plain[] => [
  { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: SPACE, name: 'authority' }, data: { 'ca.crt': ca } },
  // In the place of an ingress controller, which would try again by itself and hide what this test looks for.
  { apiVersion: 'v1', kind: 'Service', metadata: { namespace: SPACE, name: 'way-in' }, spec: { type: 'NodePort', selector: { 'app.kubernetes.io/instance': RELEASE, 'app.kubernetes.io/component': 'server' }, ports: [{ port: 8080, targetPort: 'http', nodePort: API_PORT }] } },
];

/** Hands on what it gets, byte for byte, and tries nothing again: one that did would hide what the test looks for. */
const HAND_ON = `require('node:net').createServer((from) => {
  const to = require('node:net').connect(8080, 'ameen-front.${SPACE}.svc.cluster.local');
  from.pipe(to).pipe(from);
  from.on('error', () => to.destroy());
  to.on('error', () => from.destroy());
}).listen(${FRONT_PORT})`;
/**
 * In the place of an ingress controller before the Service of the front, which has no port on the nodes.
 * On the network of the node that directs, so that requests come from the network of the nodes, as the values say.
 */
export const wayToFront = (image: string): Plain[] => [{
  apiVersion: 'apps/v1', kind: 'Deployment', metadata: { namespace: DATA, name: 'way-to-front' },
  spec: {
    selector: { matchLabels: { app: 'way-to-front' } },
    template: {
      metadata: { labels: { app: 'way-to-front' } },
      spec: {
        hostNetwork: true, dnsPolicy: 'ClusterFirstWithHostNet', automountServiceAccountToken: false,
        nodeSelector: { 'node-role.kubernetes.io/control-plane': '' }, tolerations: [{ operator: 'Exists' }],
        containers: [{ name: 'way', image, command: [NODE, '-e', HAND_ON], readinessProbe: { tcpSocket: { port: FRONT_PORT }, periodSeconds: 2 } }],
      },
    },
  },
}];

/** What the operator writes. `nodes`: the network of the nodes, from which requests come in here. `here`: this machine, with the ports of what it serves. */
export function valuesOf({ image: [name, tag], settings, routes, nodes, here, ports }: { readonly image: readonly [string, string]; readonly settings: object; readonly routes: object; readonly nodes: string; readonly here: string; readonly ports: readonly number[] }): Plain {
  const from = (key: string, name = 'ameen-keys'): Plain => ({ name, key });
  return {
    image: { name, acceptTag: tag }, reader: { mode: 'closed' }, settings, modelRoutes: routes, model: { provider: 'own', firstStart: 'adopt' },
    secrets: { database: from('service-url', 'ameen-database'), databaseOwner: from('owner-url', 'ameen-database-owner'), signingKey: from('signing-key'), wrappingKey: from('wrapping-key'), apiKeyPepper: from('api-key-pepper'), more: [{ ...from('model-key', 'ameen-model'), as: 'model-key' }] },
    authority: { configMap: 'authority' }, trustedProxies: [nodes], expose: { kind: 'tls-elsewhere' },
    network: {
      ingressFrom: [{ ipBlock: { cidr: nodes } }],
      database: { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': DATA } } }] },
      internet: false, alsoTo: [{ to: [{ ipBlock: { cidr: `${here}/32` } }], ports: ports.map((port) => ({ protocol: 'TCP', port })) }],
    },
    backup: { enabled: true, claim: 'ameen-backups', database: from('backup-url', 'ameen-database-backup'), encryptionKey: from('backup-key', 'ameen-backup') },
    // Every customer of the test comes from one address, and writes faster than a person.
    environment: { LIMIT_TENANT_REQUESTS_PER_MINUTE: '1000000', LIMIT_CUSTOMER_REQUESTS_PER_MINUTE: '10000' },
  };
}
