/**
 * Renders the chart with Helm and checks it with kubeconform, as programs that are named, or as
 * container images. Neither belongs to this repository, and nothing here fetches one by itself.
 *   HELM, KUBECONFORM      the programs
 *   CHART_TOOLS=container  their images instead, with podman or docker
 *   CHART_SCHEMAS          a directory with a copy of SCHEMAS, for the program: one download in place of forty
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { findEngine, run } from './engine.mjs';
import { repoRoot } from './files.mjs';

/** The versions this is tried with; .github/workflows/verify.yml has the same as programs, with their checksums. */
export const IMAGES = Object.freeze({
  helm: 'docker.io/alpine/helm:4.3.2@sha256:a3b9d617c0c30a6c488cebb429c4ba83995a26dc2184599af5fd408a361b2e67',
  kubeconform: 'ghcr.io/yannh/kubeconform:v0.8.0@sha256:5103f6f5e89061728aad4ad5a250627dd0fc9b2a92eb876f3762677a4222f9e0',
});
/** The oldest release of Kubernetes the chart takes, and the one it is tried on. */
export const KUBERNETES = Object.freeze({ oldest: '1.30.0', tried: '1.37.0' });
/** What each kind of object may hold. The site of the single files refuses whoever asks for many, so the workflow takes a copy with git. */
export const SCHEMAS = Object.freeze({ repository: 'yannh/kubernetes-json-schema', commit: 'd1c4696e4196b30341bd6831f1eaead0585ce936' });
const SCHEMA = '{{.NormalizedKubernetesVersion}}-standalone{{.StrictSuffix}}/{{.ResourceKind}}{{.KindSuffix}}.json';

export const CHART = join(repoRoot, 'deploy/helm/ameen');
export const EXAMPLES = join(repoRoot, 'deploy/helm/examples');

/** Whether there is something to render with. */
export const hasChartTools = () => process.env['CHART_TOOLS'] === 'container' || (Boolean(process.env['HELM']) && Boolean(process.env['KUBECONFORM']));

/** Says of each object what it is, as JSON, a line for each. Helm reads YAML, so nothing else has to. */
const TO_JSON = '{{ range $at, $text := splitList "\\n---\\n" (printf "\\n%s\\n" (.Files.Get "rendered.yaml")) }}{{ $object := fromYaml $text }}{{ if $object }}\n---\n{{ toJson $object }}{{ end }}{{ end }}\n';

/** A place to render in, with a copy of the chart. `close` removes it. */
export function openChart() {
  const base = mkdtempSync(join(tmpdir(), 'ameen-chart-'));
  const engine = process.env['CHART_TOOLS'] === 'container' ? findEngine() : undefined;
  cpSync(CHART, join(base, 'ameen'), { recursive: true });
  cpSync(EXAMPLES, join(base, 'examples'), { recursive: true });
  mkdirSync(join(base, 'json/templates'), { recursive: true });
  writeFileSync(join(base, 'json/Chart.yaml'), 'apiVersion: v2\nname: json\nversion: 0.0.0\n');
  writeFileSync(join(base, 'json/templates/all.yaml'), TO_JSON);
  // One container for all calls: to start one takes longer than to render.
  const name = basename(base);
  if (engine !== undefined) {
    const { status, stderr } = run(engine, ['run', '--detach', '--name', name, '--network', 'none', '--volume', `${base}:/work:ro`, '--workdir', '/work', '--env', 'HOME=/tmp', '--entrypoint', 'sleep', IMAGES.helm, '3600']);
    if (status !== 0) throw new Error(stderr);
  }
  /** @param {string[]} args */
  const helm = (...args) => (engine === undefined ? run(process.env['HELM'] ?? 'helm', args, /** @type {any} */ ({ cwd: base })) : run(engine, ['exec', name, 'helm', ...args]));
  /** @param {string} yaml @param {string} version */
  const kubeconform = (yaml, version) => {
    // OpenShift's own kinds have no schema there; the tests look at them by hand.
    const copy = engine === undefined ? process.env['CHART_SCHEMAS'] : undefined;
    const from = copy ? copy : `https://raw.githubusercontent.com/${SCHEMAS.repository}/${SCHEMAS.commit}`;
    const args = ['-strict', '-summary', '-kubernetes-version', version, '-schema-location', `${from}/${SCHEMA}`, '-skip', 'route.openshift.io/v1/Route', '-'];
    const [command, before] = engine === undefined ? [process.env['KUBECONFORM'] ?? 'kubeconform', []] : [engine, ['run', '--rm', '--interactive', IMAGES.kubeconform]];
    return run(command, [...before, ...args], { input: yaml });
  };
  return Object.freeze({
    base, helm, kubeconform,
    /**
     * What `helm template` makes of the chart, as text. Throws what it says when it refuses.
     * @param {{ files?: readonly string[], set?: readonly string[], apis?: readonly string[], packKeys?: string }} [options] `files` below the place
     */
    render({ files = ['examples/kubernetes.yaml'], set = [], apis = [], packKeys = '{"keys":[]}' } = {}) {
      writeFileSync(join(base, 'pack-keys.json'), packKeys);
      const done = helm('template', 'shop', 'ameen', '--namespace', 'ameen', '--kube-version', KUBERNETES.tried, ...files.flatMap((file) => ['--values', file]), ...(packKeys === '' ? [] : ['--set-file', 'packKeys=pack-keys.json']), ...set.flatMap((one) => ['--set-json', one]), ...apis.flatMap((one) => ['--api-versions', one]));
      if (done.status !== 0) throw new Error(`${done.stderr}${done.error ?? ''}`);
      return done.stdout;
    },
    /** The objects of a rendered chart. @param {string} yaml @returns {Record<string, any>[]} */
    objects(yaml) {
      writeFileSync(join(base, 'json/rendered.yaml'), yaml.replaceAll('\r\n', '\n'));
      const done = helm('template', 'json', 'json');
      if (done.status !== 0) throw new Error(done.stderr);
      const found = done.stdout.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));
      const wrong = found.find((one) => one['Error'] !== undefined || typeof one.kind !== 'string');
      if (wrong) throw new Error(`not an object: ${JSON.stringify(wrong).slice(0, 300)}`);
      return found;
    },
    close() {
      if (engine !== undefined) run(engine, ['rm', '--force', '--time', '0', name]);
      rmSync(base, { recursive: true, force: true, maxRetries: 5 });
    },
  });
}
