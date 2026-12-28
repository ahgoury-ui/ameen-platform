/**
 * Signs what is published, in the registry of this job, and makes the files of the release. What comes out
 * holds the signatures, so that nothing can be published without them.
 * Usage: node tools/release/sign.mjs <directory with the lists of parts and pack-keys.json> <empty directory>
 *   DIGEST, VERSION, IMAGE_NAME, REVISION   what is released, and what it will be called
 *   SIGN_WITH=github   by the identity GitHub gives this job, which is written into a public log
 *   SIGN_WITH=key      by a key that is made here and gone afterwards: for a rehearsal
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ARCHITECTURES, STAGE, fresh, needed, root, run, sha256, whenStarted, wrong } from './common.mjs';
import { packChart, writeChart } from './chart.mjs';
import { checkLayout } from './join.mjs';
import { notesOf } from './notes.mjs';

/**
 * What cosign is told, so that it signs with a key and tells nobody.
 * @param {string} folder @param {string} name
 */
export function makeKey(folder, name) {
  run('cosign', ['generate-key-pair', '--output-key-prefix', name], { cwd: folder, env: { ...process.env, COSIGN_PASSWORD: '' } });
  run('cosign', ['signing-config', 'create', '--out', join(folder, 'nobody.json')]);
  return ['--key', join(folder, `${name}.key`), '--signing-config', join(folder, 'nobody.json')];
}

/** Where the release comes from, in the words of SLSA. The same workflow says it that signs it: it proves no more than the certificate. */
export function provenance(/** @type {NodeJS.ProcessEnv} */ env, dockerfile = readFileSync(join(root, 'deploy/docker/Dockerfile'), 'utf8')) {
  const [server, repository, ref, commit] = [env['GITHUB_SERVER_URL'], env['GITHUB_REPOSITORY'], env['GITHUB_REF'], env['REVISION']];
  const source = `${server}/${repository}`;
  const bases = [...dockerfile.matchAll(/^FROM (\S+)@sha256:([0-9a-f]{64})/gm)].map(([, name, digest]) => ({ uri: `docker://${name}`, digest: { sha256: digest } }));
  return {
    buildDefinition: {
      buildType: 'https://actions.github.io/buildtypes/workflow/v1',
      externalParameters: { workflow: { ref, repository: source, path: '.github/workflows/release.yml' } },
      internalParameters: { github: { event_name: env['GITHUB_EVENT_NAME'], repository_id: env['GITHUB_REPOSITORY_ID'], repository_owner_id: env['GITHUB_REPOSITORY_OWNER_ID'], runner_environment: 'github-hosted' } },
      resolvedDependencies: [{ uri: `git+${source}@${ref}`, digest: { gitCommit: commit } }, ...bases],
    },
    runDetails: {
      builder: { id: `${source}/.github/workflows/release.yml@${ref}` },
      metadata: { invocationId: `${source}/actions/runs/${env['GITHUB_RUN_ID']}/attempts/${env['GITHUB_RUN_ATTEMPT']}` },
    },
  };
}

/** Puts the chart into the registry of this job. @returns {string} its digest */
function pushChart(/** @type {string} */ work, /** @type {{ version: string, image: string, digest: string }} */ release) {
  writeChart(join(work, 'ameen'), release);
  mkdirSync(join(work, 'packed'));
  run('helm', ['push', packChart(join(work, 'ameen'), join(work, 'packed')), `oci://${STAGE}`, '--plain-http']);
  return run('oras', ['resolve', '--plain-http', `${STAGE}/ameen:${release.version}`]).trim();
}

await whenStarted(import.meta, () => {
  const [from = '', out = ''] = process.argv.slice(2);
  fresh(out);
  const [digest, version, image, how] = [needed('DIGEST'), needed('VERSION'), needed('IMAGE_NAME'), needed('SIGN_WITH')];
  if (!['github', 'key'].includes(how)) wrong(`SIGN_WITH is github or key, and not ${how}`);
  const work = mkdtempSync(join(tmpdir(), 'ameen-sign-'));
  try {
    const signer = how === 'key' ? makeKey(work, 'rehearsal') : [];
    if (how === 'key') copyFileSync(join(work, 'rehearsal.pub'), join(out, 'rehearsal.pub'));
    const cosign = (/** @type {string[]} */ ...args) => run('cosign', [args[0] ?? '', '--yes', ...signer, ...args.slice(1)], { env: { ...process.env, COSIGN_PASSWORD: '' } });
    const [staged, chart] = [`${STAGE}@${digest}`, pushChart(work, { version, image, digest })];
    cosign('sign', staged);
    for (const architecture of ARCHITECTURES) cosign('attest', '--type', 'cyclonedx', '--predicate', join(from, `sbom-linux-${architecture}.cdx.json`), staged);
    writeFileSync(join(work, 'provenance.json'), JSON.stringify(provenance(process.env)));
    cosign('attest', '--type', 'slsaprovenance1', '--predicate', join(work, 'provenance.json'), staged);
    cosign('sign', `${STAGE}/ameen@${chart}`);

    const files = join(out, 'files');
    mkdirSync(files);
    for (const name of ['pack-keys.json', ...ARCHITECTURES.map((one) => `sbom-linux-${one}.cdx.json`)]) copyFileSync(join(from, name), join(files, name));
    writeFileSync(join(files, 'IMAGE'), `${image}@${digest}\n`);
    writeFileSync(join(files, 'CHART'), `${image}/ameen@${chart}\n`);
    writeFileSync(join(files, 'NOTES.md'), notesOf({ version, image: `${image}@${digest}`, chart: `${image}/ameen@${chart}`, revision: needed('REVISION') }));
    writeFileSync(join(files, 'SHA256SUMS'), readdirSync(files).sort().map((name) => `${sha256(join(files, name))}  ${name}\n`).join(''));
    cosign('sign-blob', '--bundle', join(files, 'SHA256SUMS.sigstore.json'), join(files, 'SHA256SUMS'));

    for (const [name, what] of [['image', staged], ['chart', `${STAGE}/ameen@${chart}`]]) run('oras', ['cp', '--recursive', '--no-tty', '--from-plain-http', '--to-oci-layout', what ?? '', `${join(out, name ?? '')}:release`]);
    checkLayout(join(out, 'image'), digest);
    checkLayout(join(out, 'chart'), chart);
    console.log(`signed with ${how === 'key' ? 'a key of this run' : 'the identity of GitHub'}: ${image}@${digest}, ${image}/ameen@${chart}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
