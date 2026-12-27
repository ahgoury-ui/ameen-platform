/**
 * Costs that mean the same on every machine. What is counted is the processor time of this thread,
 * so that other programs that run meanwhile add nothing. A limit is meant for a machine that does
 * a fixed piece of work in `USUAL_MS`; only when a cost is over it is the same piece timed here,
 * and one that takes longer for it, because it is slow or saves its battery, is given as much more.
 */
const USUAL_MS = 170;
const TEXT = 'The quick brown fox, 123; <b>jumps</b> '.repeat(20_000);

/** Processor time of this thread since it began, in milliseconds. */
export function spent(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}

function fixedWork(): number {
  const start = spent();
  let sum = 0;
  for (let round = 0; round < 6; round += 1) {
    for (let index = 0; index < TEXT.length; index += 1) sum = (sum * 31 + TEXT.charCodeAt(index)) | 0;
    sum += TEXT.split(' ').map((word) => word.toUpperCase()).join('-').length;
  }
  return sum === 0.5 ? 0 : spent() - start;
}

/** How many times longer than usual this machine takes now. Never less than once: a fast machine keeps the limits as they are. */
export function slowness(): number {
  const times = [fixedWork(), fixedWork(), fixedWork()].sort((a, b) => a - b);
  return Math.max(1, (times[1] as number) / USUAL_MS);
}

/** Whether a cost is within a limit for a usual machine. */
export const within = (cost: number, limit: number): boolean => cost <= limit || cost <= limit * slowness();
