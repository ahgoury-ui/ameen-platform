/**
 * Asks the server of this container whether it is alive or ready, for a container engine that runs a
 * command to know. The image has no shell and no curl.
 * Usage: node tools/probe.mjs [/livez | /readyz]
 * Exit code: 0 yes, 1 no.
 */
const path = process.argv[2] ?? '/readyz';
try {
  if (path !== '/livez' && path !== '/readyz') throw new Error('unknown');
  const { ok } = await fetch(`http://127.0.0.1:${process.env['PORT'] ?? 8080}${path}`, { signal: AbortSignal.timeout(4000) });
  process.exitCode = ok ? 0 : 1;
} catch {
  process.exitCode = 1;
}
