/**
 * What every workflow of this repository keeps to (decision 0105). It is public: whoever opens a pull request
 * has code of theirs run by one, so rights, keys and what is downloaded are held by a list and not by care.
 */

/** The jobs that may write, by file and name, and what. Whoever adds one changes this line, and somebody reads it. */
export const MAY_WRITE = Object.freeze(/** @type {Record<string, readonly string[]>} */ ({
  'release.yml/sign': ['id-token'],
  'release.yml/publish': ['packages'],
  'release.yml/announce': ['contents'],
}));
/** The jobs that are given a secret: they have an environment, with a person who agrees. */
export const MAY_KNOW = Object.freeze(['release.yml/packs', 'release.yml/publish', 'deploy.yml/cluster', 'deploy.yml/gitops']);
const READS = Object.freeze(['contents', 'actions', 'packages']);
/** Whoever is not named here: `pull_request_target` and `workflow_run` run with the rights of this repository on the words of strangers. */
const EVENTS = Object.freeze(['pull_request', 'push', 'workflow_dispatch', 'workflow_call']);
const MACHINES = /^ubuntu-(?:latest|\d\d\.04(?:-arm)?)$/;
const COMMIT = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/;
/** Of GitHub itself, and none that runs a script it is handed. */
const ACTIONS = Object.freeze(['actions/checkout', 'actions/setup-node', 'actions/upload-artifact', 'actions/download-artifact']);
/** The one environment that is not written down: plan.mjs says `release`, or nothing for a rehearsal, whose jobs then find no secret. */
const PLANNED = '${{ needs.plan.outputs.environment }}';
/** What whoever starts a workflow can choose: a branch, a title, a version. */
const CHOSEN = /\$\{\{[^}]*\b(?:github\s*\.\s*(?:event\b|head_ref|base_ref|ref\b|ref_name|actor|triggering_actor)|inputs\s*\.|(?:github|inputs)\s*[[)])/;
/** Words of a condition that is true after a failure. */
const ANYHOW = /\b(?:always|failure|cancelled)\s*\(/;
const DIGEST = /@sha256:[0-9a-f]{64}$/;

/** @param {any} value @returns {any[]} */
const listOf = (value) => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);
/** @param {any} value @returns {[string, any][]} */
const entries = (value) => (typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.entries(value) : []);

/** Rights that are not only to read, or are not said one by one. @param {any} permissions @returns {string[]} */
function writes(permissions) {
  if (typeof permissions !== 'object' || permissions === null) return ['rights that are not said one by one'];
  return entries(permissions).filter(([name, right]) => right !== 'none' && !(right === 'read' && READS.includes(name))).map(([name, right]) => (right === 'write' ? name : `${name}: ${right}`));
}

/** @param {any} step @returns {string[]} */
function breachesOfStep(step) {
  /** @type {string[]} */
  const found = [];
  if (typeof step.uses === 'string') {
    if (!COMMIT.test(step.uses)) found.push(`uses ${step.uses}, which is not a commit`);
    if (!ACTIONS.includes(step.uses.split('@')[0])) found.push(`uses ${step.uses.split('@')[0]}, which is not on the list of actions`);
    if (/^actions\/checkout@/.test(step.uses) && step.with?.['persist-credentials'] !== false) found.push('leaves the token of the checkout on the disk (persist-credentials: false)');
  }
  const run = String(step.run ?? '');
  if (step.shell !== undefined) found.push('has a shell of its own');
  if (CHOSEN.test(JSON.stringify({ ...step, env: undefined, run: undefined }))) found.push('has words somebody else chose outside of env');
  if (run.includes('${{')) found.push('has ${{ }} in a script: hand it over as a variable of the environment');
  // After `||` stands a way out, and nothing that goes on.
  if (run.split('\n').some((line) => /\|\|/.test(line) && !/\|\|.*\bexit [1-9]/.test(line)) || step['continue-on-error'] !== undefined || ANYHOW.test(String(step.if ?? ''))) found.push('goes on after a failure');
  // Whoever fetches says what must have come: by the function that compares, or by a script that has its own list.
  for (const line of run.split('\n')) if (/\b(?:curl|wget)\b/.test(line) && !/^\s*fetch\(\) \{ curl .*sha256sum --check/.test(line)) found.push(`fetches without a checksum: ${line.trim()}`);
  for (const line of run.split('\n')) if (/^\s*fetch\s/.test(line) && !/\s[0-9a-f]{64}$/.test(line)) found.push(`fetches without a checksum: ${line.trim()}`);
  const npm = [...run.matchAll(/\bnpm\s+(\S+)/g)].some(([, verb = '']) => !['ci', 'run', 'test'].includes(verb));
  if (npm || /\bnpx\b|\b(?:pip3?|pipx|go|gem|cargo|brew|snap|yarn|pnpm)\s.*\b(?:install|add|dlx)\b|\bapt(?:-get)?\s.*\binstall\b|\bgh\s+(?:release|run)\s+download\b/.test(run)) found.push('installs what no list of ours names');
  for (const line of run.split('\n')) if (/\b(?:docker|podman)\s+(?:container\s+)?(?:run|pull|create)\b/.test(line) && !/@(?:sha256:[0-9a-f]{64}|\$DIGEST)\b/.test(line)) found.push(`runs an image that is not named by its digest: ${line.trim()}`);
  // `fetch()` with a name in front of it is Node's; ours is the function of the line above, which compares.
  if (/\beval\b|\bnode\s+(?:-e|--eval)\b|\bfetch\([^)]/.test(run)) found.push('runs text as a program');
  return found;
}

/** @param {string} id @param {any} job @param {{ strangers: boolean }} of @returns {string[]} */
function breachesOfJob(id, job, { strangers }) {
  /** @type {string[]} */
  const found = [];
  const more = job.permissions === undefined ? [] : writes(job.permissions).filter((right) => !(MAY_WRITE[id] ?? []).includes(right));
  if (more.length > 0) found.push(`may write: ${more.join(', ')}`);
  const [whole, steps] = [JSON.stringify(job), listOf(job.steps)];
  const secret = /\bsecrets\b/i;
  if (secret.test(whole)) {
    if (!MAY_KNOW.includes(id)) found.push('is given a secret');
    if (!/^[a-z]+$/.test(String(job.environment ?? '')) && job.environment !== PLANNED) found.push('is given a secret without an environment');
    if (secret.test(JSON.stringify({ ...job, steps: [] }))) found.push('gives a secret to all of its steps');
    if (steps.some((step) => secret.test(JSON.stringify({ ...step, env: undefined })))) found.push('has a secret outside of the environment of a step');
    if (strangers) found.push('is given a secret where a pull request starts it');
  }
  const strong = job.permissions !== undefined && writes(job.permissions).length > 0;
  if (strangers && strong) found.push('may write where a pull request starts it');
  for (const step of steps) {
    if (strong && /\bnpm\b/.test(String(step.run ?? ''))) found.push('runs npm beside a right to write');
    if (secret.test(whole) && /\bnpm ci\b(?!.*--ignore-scripts)/.test(String(step.run ?? ''))) found.push('lets packages run code beside a secret');
    if (strong && /cache/.test(JSON.stringify(step.with ?? {}))) found.push('uses a cache that others can fill, beside a right to write');
  }
  if (ANYHOW.test(String(job.if ?? '')) || job['continue-on-error'] !== undefined) found.push('runs although what it needs has failed');
  if (typeof job.uses === 'string') {
    if (!job.uses.startsWith('./.github/workflows/')) found.push(`is the workflow of somebody else: ${job.uses}`);
    return found;
  }
  // A matrix names machines as well; each is looked at.
  const machines = String(job['runs-on']) === '${{ matrix.machine }}' ? [...listOf(job.strategy?.matrix?.machine), ...listOf(job.strategy?.matrix?.include).map((/** @type {any} */ one) => one.machine)] : listOf(job['runs-on']);
  if (machines.length === 0 || machines.some((machine) => !MACHINES.test(String(machine)))) found.push(`runs on ${machines.join(', ') || 'no machine'}, which is none of GitHub's`);
  if (!(Number(job['timeout-minutes']) > 0 && Number(job['timeout-minutes']) <= 30)) found.push('has no end within 30 minutes');
  for (const image of [...entries(job.services).map(([, service]) => service.image), ...(job.container ? [job.container.image ?? job.container] : [])]) if (!DIGEST.test(String(image))) found.push(`image ${image} is not named by its digest`);
  for (const step of steps) found.push(...breachesOfStep(step));
  return found;
}

/**
 * Every breach in one workflow, as text.
 * @param {string} file its name
 * @param {any} workflow what tools/lib/workflow-yaml.mjs reads
 * @returns {string[]}
 */
export function breachesOfWorkflow(file, workflow) {
  /** @type {string[]} */
  const found = [];
  const on = workflow.on;
  const events = typeof on === 'object' && on !== null && !Array.isArray(on) ? Object.keys(on) : listOf(on);
  for (const event of events) if (!EVENTS.includes(String(event))) found.push(`${file}: is started by ${event}`);
  if (events.length === 0) found.push(`${file}: does not say what starts it`);
  if (workflow.permissions === undefined || writes(workflow.permissions).length > 0) found.push(`${file}: does not begin with rights to read only`);
  if (workflow.env !== undefined && /\bsecrets\b/i.test(JSON.stringify(workflow.env))) found.push(`${file}: gives a secret to all jobs`);
  // A push is one of the owner's; of a workflow that can write, only a tag starts one.
  const strong = entries(workflow.jobs).some(([name]) => `${file}/${name}` in MAY_WRITE);
  if (strong && events.includes('push') && (!on.push?.tags || on.push.branches !== undefined)) found.push(`${file}: can write, and is started by more than a tag`);
  if (entries(workflow.jobs).length === 0) found.push(`${file}: has no job`);
  for (const [name, job] of entries(workflow.jobs)) found.push(...breachesOfJob(`${file}/${name}`, job, { strangers: events.includes('pull_request') }).map((breach) => `${file}/${name} ${breach}`));
  return found;
}
