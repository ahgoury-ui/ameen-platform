/** Server processes on one PostgreSQL database, the system of a demo shop behind them, and clients that ask the next node when one does not answer. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { send, type Answer } from '../lib/http-client.mjs';
import { ROOT } from './server-helpers.js';

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const HOST = '127.0.0.1';

/**
 * A port for a node, below those a system gives to whoever asks for any (from 32768 on Linux, from
 * 49152 on Windows). A killed node leaves its port free while its clients still try it: one of those
 * could go to the server of another test, whose demo shop has the same name and refuses their tokens.
 */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    const server = createServer();
    const free = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(port, HOST, () => resolve(true));
    });
    if (!free) continue;
    await new Promise((resolve) => server.close(resolve));
    return port;
  }
}

/** One node: the command an operator runs, with a port that stays the same when it is started again. */
export class Node {
  readonly port: number;
  readonly #environment: NodeJS.ProcessEnv;
  /** What every process of this node wrote to its log. */
  readonly log: string[] = [];
  #child: ChildProcess | undefined;
  constructor(port: number, environment: NodeJS.ProcessEnv) {
    this.port = port;
    this.#environment = { ...environment, PORT: String(port), HOST };
  }

  async start(): Promise<void> {
    const flags = process.execArgv.filter((flag) => !flag.startsWith('--test'));
    const child = spawn(process.execPath, [...flags, join(ROOT, 'tools/serve.mjs')], { cwd: ROOT, env: this.#environment, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    this.#child = child;
    child.stderr?.on('data', (part: Buffer) => this.log.push(part.toString('utf8')));
    for (const deadline = Date.now() + 90_000; Date.now() < deadline; await pause(100)) {
      if (child.exitCode !== null) throw new Error(`a node did not start: ${this.log.join('')}`);
      const ready = await send({ host: HOST, port: this.port }, 'localhost', '/readyz', { timeoutMs: 2000 }).catch(() => undefined);
      if (ready?.status === 200) return;
    }
    throw new Error(`a node was not ready in time: ${this.log.join('')}`);
  }

  /** The requests under way at each stop, as the node itself reported them. */
  underWayAtStops(): number[] {
    return this.log.join('').split('\n').filter((line) => line.includes('"event":"server.stopping"')).map((line) => Number((JSON.parse(line) as { inFlight: number }).inFlight));
  }

  /** Asks the process to stop, as a signal does, and returns its exit code. */
  async stop(): Promise<number | null> {
    const child = this.#child;
    if (!child || child.exitCode !== null) return child?.exitCode ?? null;
    const exited = new Promise<number | null>((resolve) => void child.once('exit', resolve));
    child.send('shutdown');
    return exited;
  }

  /** Ends the process where it stands: nothing is finished, nothing is given back. */
  async kill(): Promise<void> {
    const child = this.#child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => void child.once('exit', resolve));
    child.kill('SIGKILL');
    await exited;
  }
}

/** The shop's own system. It counts every cancellation it is asked for: twice for one order would be a customer's order cancelled twice. */
export interface Shop {
  readonly url: string;
  readonly cancelled: Map<string, number>;
  /** From now on requests arrive and are not answered, until `release`: all of them, or those for one customer. */
  hold(customer?: string): void;
  release(): void;
  /** How many wait for an answer now. */
  held(): number;
  close(): void;
}

/** `outside`: where nodes on another machine find it, and its certificate. */
export async function startShop(outside?: { readonly host: string; readonly key: string; readonly cert: string }): Promise<Shop> {
  const cancelled = new Map<string, number>();
  let holding: string | boolean = false;
  const waiting: (() => void)[] = [];
  const listener: RequestListener = (request, response) => {
    const [, customer = '', order = ''] = /^\/customers\/([^/]+)\/orders(?:\/([^/]+)\/cancel)?$/.exec(request.url ?? '') ?? [];
    if (order !== '') cancelled.set(order, (cancelled.get(order) ?? 0) + 1);
    const body = order === '' ? { orders: [{ order: orderOf(customer), state: 'packed' }] } : { status: 'cancelled', refund: 'to the card used' };
    request.resume();
    const answer = (): void => void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (holding === true || holding === customer) waiting.push(answer);
    else setTimeout(answer, 20 + Math.random() * 80);
  };
  const server: Server = outside ? createSecureServer({ key: outside.key, cert: outside.cert }, listener) : createServer(listener);
  await new Promise<void>((resolve) => void server.listen(0, outside ? '0.0.0.0' : HOST, resolve));
  return { url: `${outside ? `https://${outside.host}` : `http://${HOST}`}:${(server.address() as AddressInfo).port}`, cancelled,
    hold: (customer) => void (holding = customer ?? true),
    release: () => {
      holding = false;
      for (const answer of waiting.splice(0)) answer();
    },
    held: () => waiting.length,
    close: () => (server.closeAllConnections(), server.close()),
  };
}

/** The one order of each customer: `cust-7` has `DS-10007`. */
export const orderOf = (customer: string): string => `DS-${10_000 + Number(customer.slice('cust-'.length))}`;

export class Client {
  readonly customer: string;
  readonly #ports: readonly number[];
  readonly #token: string;
  readonly #tenant: string;
  #next: number;
  #count = 0;
  #session = '';
  /** Every message that was sent, by its key, with the answer that came in the end. */
  readonly turns = new Map<string, Answer['json']>();
  retries = 0;
  /** How long the customer waited for an answer at most, with every try, in milliseconds. */
  longest = 0;

  constructor(options: { readonly at: number; readonly ports: readonly number[]; readonly tenant: string; readonly token: string }) {
    this.customer = `cust-${options.at}`;
    this.#next = options.at;
    this.#ports = options.ports;
    this.#token = options.token;
    this.#tenant = options.tenant;
  }

  /** Sends one request until it is answered, and gives up after five minutes: a turn whose node died is held for two. Each try goes to the next node, as a load balancer and the widget do together. */
  async #ask(path: string, body: object): Promise<Answer['json']> {
    let last = '';
    const asked = performance.now();
    for (const deadline = Date.now() + 300_000; Date.now() < deadline; this.retries += 1) {
      const port = this.#ports[(this.#next += 1) % this.#ports.length] ?? 0;
      const answer = await send({ host: HOST, port }, `${this.#tenant}.localhost`, path, { token: this.#token, body, timeoutMs: 90_000 }).catch((error: Error) => error);
      const error = answer instanceof Error ? undefined : answer.json?.error;
      if (!(answer instanceof Error) && answer.status === 200 && !error?.retryable) {
        this.longest = Math.max(this.longest, performance.now() - asked);
        return answer.json;
      }
      last = answer instanceof Error ? answer.message : answer.text;
      if (!(answer instanceof Error) && !error?.retryable) break;
      await pause(50 + Math.random() * 100);
    }
    throw new Error(`${this.customer} got no answer to ${path}: ${last}`);
  }

  async open(): Promise<void> {
    this.#session = String((await this.#ask('/v1/disclosure', {})).sessionId);
  }

  async #turn(path: string, body: object): Promise<Answer['json']> {
    const idempotencyKey = `${this.customer}-message-${(this.#count += 1)}`;
    this.turns.set(idempotencyKey, undefined);
    const reply = await this.#ask(path, { sessionId: this.#session, idempotencyKey, ...body });
    this.turns.set(idempotencyKey, reply);
    return reply;
  }

  async look(): Promise<void> {
    const reply = await this.#turn('/v1/chat', { input: { kind: 'text', text: `where is my order ${orderOf(this.customer)}?` } });
    assert.match(reply.text, new RegExp(`${orderOf(this.customer)}.*packed`), `${this.customer}: ${JSON.stringify(reply)}`);
  }

  /** Asks to cancel the order. Returns the question that waits for an answer. */
  async askToCancel(): Promise<string> {
    const reply = await this.#turn('/v1/chat', { input: { kind: 'text', text: `cancel order ${orderOf(this.customer)}` } });
    assert.equal(reply.status, 'needs_confirmation', `${this.customer}: ${JSON.stringify(reply)}`);
    return String(reply.ui[0].actions[0].value.question);
  }

  /** Says yes and returns whatever came of it. */
  answer(question: string): Promise<Answer['json']> {
    return this.#turn('/v1/chat/confirm', { question, accepted: true });
  }

  async confirm(question: string): Promise<void> {
    const reply = await this.answer(question);
    assert.ok(reply.status === 'answered' && /cancelled/.test(reply.text), `${this.customer}: ${JSON.stringify(reply)}`);
  }
}
