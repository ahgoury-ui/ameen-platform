/** What examining a real model costs: exact amounts, and the book of what was spent, which lies outside the repository. */
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, truncateSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

/** An amount is a whole number of these parts of one US dollar. */
const PLACES = 12;
const AMOUNT = /^(\d{1,9})(?:\.(\d{1,12}))?$/;

/** @param {string} text @returns {bigint} */
export function amountOf(text) {
  const [, whole, part = ''] = AMOUNT.exec(text) ?? [];
  if (whole === undefined) throw new Error('an amount of money is written like 0.25');
  return BigInt(whole + part.padEnd(PLACES, '0'));
}

/** @param {bigint} amount */
export function textOf(amount) {
  const digits = amount.toString().padStart(PLACES + 1, '0');
  return `${digits.slice(0, -PLACES)}.${digits.slice(-PLACES)}`.replace(/\.?0+$/, '');
}

/** For people: rounded up to a hundredth of a cent. @param {bigint} amount */
export const shortOf = (amount) => `${(Number((amount + 99_999_999n) / 100_000_000n) / 10_000).toFixed(4)} USD`;

/** What tokens cost at a price per million. @param {{ readonly input: string, readonly output: string }} price @param {number} input @param {number} output */
export const costOf = (price, input, output) => (amountOf(price.input) * BigInt(input) + amountOf(price.output) * BigInt(output) + 999_999n) / 1_000_000n;

/** @param {number} pid */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}

/** Makes a file that says who made it. @param {string} path @returns {boolean} whether there was none */
function claim(path) {
  try {
    const file = openSync(path, 'wx');
    writeSync(file, String(process.pid));
    closeSync(file);
    return true;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'EEXIST') return false;
    throw new Error('the book of what was spent cannot be written', { cause: error });
  }
}

/** Whether the run that made the lock is gone. One that cannot be read is being made. @param {string} path */
function isLeft(path) {
  try {
    const pid = Number(readFileSync(path, 'utf8'));
    return pid > 0 && !isRunning(pid);
  } catch {
    return false;
  }
}

/**
 * One run at a time writes into a book: two would each believe that the rest is theirs. The lock of
 * a run that is gone is taken away only by whoever holds a second one, who looks again first:
 * otherwise a run could take away the lock another has just made in its place.
 * @param {string} path
 */
function lock(path) {
  if (claim(path)) return;
  const second = `${path}.taking`;
  if (isLeft(path) && claim(second)) {
    try {
      if (isLeft(path)) rmSync(path, { force: true });
      if (claim(path)) return;
    } finally {
      rmSync(second, { force: true });
    }
  }
  throw new Error(`another run is writing into the book of what was spent; if there is none, delete ${path}${existsSync(second) ? ` and ${second}` : ''}`);
}

/**
 * The book holds two lines for each call: the most it can cost, written before it is sent, and what
 * it cost. Where the second is missing, because the machine went off, the first one counts.
 * @param {string} path
 * @param {boolean} repair whether half a last line may be taken away
 */
function read(path, repair) {
  /** @type {Map<string, bigint>} */
  const calls = new Map();
  if (!existsSync(path)) return calls;
  const text = readFileSync(path, 'utf8');
  // Half a last line is a call that was not sent yet, or one whose first line stands.
  const whole = text.slice(0, text.lastIndexOf('\n') + 1);
  if (repair && whole.length < text.length) truncateSync(path, Buffer.byteLength(whole));
  for (const [index, line] of whole.split('\n').entries()) {
    if (line === '') continue;
    try {
      const { run, call, most, spent } = JSON.parse(line);
      if (typeof run !== 'string' || typeof call !== 'number') throw new Error('no call');
      calls.set(`${run}/${call}`, amountOf(spent ?? most));
    } catch (error) {
      throw new Error(`line ${index + 1} of the book of what was spent cannot be read, so what is left is not known: ${path}`, { cause: error });
    }
  }
  return calls;
}

/** What the book says was spent so far, without opening it for writing. @param {string} path */
export const spentIn = (path) => [...read(path, false).values()].reduce((sum, one) => sum + one, 0n);

/**
 * @param {string} path
 * @param {string} run a name no other run has
 */
export function openBook(path, run) {
  mkdirSync(dirname(path), { recursive: true });
  const locked = `${path}.lock`;
  lock(locked);
  /** @type {Map<string, bigint>} */
  let calls;
  try {
    calls = read(path, true);
  } catch (error) {
    rmSync(locked, { force: true });
    throw error;
  }
  let spent = [...calls.values()].reduce((sum, one) => sum + one, 0n);
  const before = spent;
  let next = 0;
  return {
    path,
    /** Before this run. */
    before,
    /** By all runs, with the most that calls under way can cost. */
    get spent() {
      return spent;
    },
    /** @param {bigint} most @returns {number} the call; nothing may be sent when this throws */
    begin(most) {
      const call = (next += 1);
      appendFileSync(path, `${JSON.stringify({ run, call, at: new Date().toISOString(), most: textOf(most) })}\n`);
      calls.set(`${run}/${call}`, most);
      spent += most;
      return call;
    },
    /** @param {number} call @param {bigint} cost */
    end(call, cost) {
      appendFileSync(path, `${JSON.stringify({ run, call, spent: textOf(cost) })}\n`);
      spent += cost - (calls.get(`${run}/${call}`) ?? 0n);
      calls.set(`${run}/${call}`, cost);
    },
    close: () => rmSync(locked, { force: true }),
  };
}

/** @typedef {ReturnType<typeof openBook>} Book */
