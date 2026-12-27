/** Podman or docker, whichever answers. */
import { spawnSync } from 'node:child_process';

/** @param {string} engine @param {readonly string[]} args @param {{ input?: string, timeout?: number }} [options] */
export const run = (engine, args, options = {}) => spawnSync(engine, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });

export function findEngine() {
  const engine = ['podman', 'docker'].find((name) => run(name, ['info']).status === 0);
  if (!engine) throw new Error('neither podman nor docker answers. Start one (for podman on Windows: podman machine start)');
  return engine;
}
