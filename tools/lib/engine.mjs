/** Podman or docker: the one that CONTAINER_ENGINE names, or whichever answers. */
import { spawnSync } from 'node:child_process';

/** @param {string} engine @param {readonly string[]} args @param {{ input?: string, timeout?: number }} [options] */
export const run = (engine, args, options = {}) => spawnSync(engine, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });

export function findEngine() {
  const wanted = process.env['CONTAINER_ENGINE'];
  const engine = (wanted ? [wanted] : ['podman', 'docker']).find((name) => run(name, ['info']).status === 0);
  if (!engine) throw new Error(wanted ? `${wanted} does not answer` : 'neither podman nor docker answers. Start one (for podman on Windows: podman machine start), or set TEST_POSTGRES_URL where only a database is needed');
  return engine;
}
