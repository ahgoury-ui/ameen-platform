/**
 * Whether the place where documents are read has a way out. Node 24 cannot close the network to a
 * process, so the container or the service manager does. That is not taken on trust: it is tried.
 */
import { createSocket } from 'node:dgram';
import { constants, networkInterfaces, totalmem } from 'node:os';

export interface Surroundings {
  /** The network cards that are up, as the system names them. */
  readonly interfaces: () => ReturnType<typeof networkInterfaces>;
  /** Asks the system for a way to an address. Settles with the code of the refusal, or with `undefined` where there is a way. */
  readonly wayTo: (family: 'udp4' | 'udp6', address: string) => Promise<string | undefined>;
  /** Bytes this process and those it starts may hold together, as the system limits them; 0 where it does not. */
  readonly memory: () => number;
}

/** Addresses kept for documentation (RFC 5737 and RFC 3849). Nobody has them, and nothing is sent to them. */
const NOBODY = [['udp4', '192.0.2.1'], ['udp6', '2001:db8::1']] as const;
/** What a system says where there is no way. Any other fault proves nothing. */
const NO_WAY: ReadonlySet<unknown> = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EACCES', 'EPERM']);
/** A process that may open no socket but those of files cannot list the network cards either. */
const MAY_NOT_LOOK: ReadonlySet<unknown> = new Set(['EAFNOSUPPORT', 'EACCES', 'EPERM'].map((name) => (constants.errno as Readonly<Record<string, number>>)[name]));

/** Connecting a datagram socket looks for a way and sends nothing. */
function wayTo(family: 'udp4' | 'udp6', address: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const socket = createSocket(family);
    const end = (code: string | undefined): void => {
      socket.removeAllListeners().on('error', () => undefined);
      try {
        socket.close();
      } catch {
        // It never opened.
      }
      resolve(code);
    };
    socket.once('error', (error: NodeJS.ErrnoException) => end(error.code ?? 'unknown'));
    socket.once('connect', () => end(undefined));
    socket.connect(9, address);
  });
}

const memory = (): number => {
  const most = process.constrainedMemory();
  return most > 0 && most < totalmem() ? most : 0;
};

export const SURROUNDINGS: Surroundings = Object.freeze({ interfaces: networkInterfaces, wayTo, memory });

function cards({ interfaces }: Surroundings): readonly string[] {
  try {
    return Object.entries(interfaces()).filter(([, addresses = []]) => addresses.some(({ internal }) => !internal)).map(([name]) => name);
  } catch (error) {
    // By its number: Node has no name for what it is told here.
    const number = (error as { readonly info?: { readonly errno?: unknown } }).info?.errno;
    return typeof number === 'number' && MAY_NOT_LOOK.has(Math.abs(number)) ? [] : ['unknown'];
  }
}

/** Why the network counts as open, or `undefined` where it was tried and is closed. */
export async function openNetwork(around: Surroundings = SURROUNDINGS): Promise<string | undefined> {
  if (cards(around).length > 0) return 'there is a network card beside the loopback';
  for (const [family, address] of NOBODY) {
    const code = await around.wayTo(family, address);
    if (!NO_WAY.has(code)) return `the system ${code === undefined ? 'has a way' : 'does not say that there is no way'} to other machines`;
  }
  return undefined;
}

/** Everything that is missing for reading what strangers wrote. */
export async function missingWalls(around: Surroundings = SURROUNDINGS): Promise<readonly string[]> {
  const network = await openNetwork(around);
  return [...(network === undefined ? [] : [`the network is open: ${network}`]), ...(around.memory() > 0 ? [] : ['the system sets no limit on memory'])];
}
