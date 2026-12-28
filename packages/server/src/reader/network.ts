/**
 * Whether the place where documents are read has a way out. Node 24 cannot close the network to a
 * process, so the container or the service manager does. That is not taken on trust: it is tried.
 */
import { createSocket } from 'node:dgram';
import { connect } from 'node:net';
import { constants, networkInterfaces, totalmem } from 'node:os';

type Family = 'udp4' | 'udp6' | 'tcp4' | 'tcp6';

export interface Surroundings {
  /** The network cards that are up, as the system names them. */
  readonly interfaces: () => ReturnType<typeof networkInterfaces>;
  /** Asks the system for a way to an address. Settles with the code of the refusal, or with `undefined` where there is a way or nobody refused in time. */
  readonly wayTo: (family: Family, address: string) => Promise<string | undefined>;
  /** Bytes this process and those it starts may hold together, as the system limits them; 0 where it does not. */
  readonly memory: () => number;
}

/**
 * Addresses kept for documentation (RFC 5737 and RFC 3849), which nobody has. Datagrams first: asking for
 * their way sends nothing. Then connections, because a place may refuse the one and let the other pass.
 */
const NOBODY = [['udp4', '192.0.2.1'], ['udp6', '2001:db8::1'], ['tcp4', '192.0.2.1'], ['tcp6', '2001:db8::1']] as const;
/** Its own loopback. Only where no socket can be made at all is there no way to that. */
const ITSELF = [['udp4', '127.0.0.1'], ['udp6', '::1'], ['tcp4', '127.0.0.1'], ['tcp6', '::1']] as const;
/** What a system says that lets a process make no such socket. */
const NO_SOCKET: ReadonlySet<unknown> = new Set(['EAFNOSUPPORT', 'EACCES', 'EPERM']);
/** A system without a way says so at once. Where nothing is heard for so long, something was sent. */
const TCP_WAIT_MS = 1000;
/** What a system says where there is no way. Any other fault proves nothing. */
const NO_WAY: ReadonlySet<unknown> = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EACCES', 'EPERM']);
/** A process that may open no socket but those of files cannot list the network cards either. */
const MAY_NOT_LOOK: ReadonlySet<unknown> = new Set([...NO_SOCKET].map((name) => (constants.errno as Readonly<Record<string, number>>)[String(name)]));

function connection(address: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const socket = connect({ host: address, port: 9 });
    const end = (code: string | undefined): void => {
      socket.removeAllListeners().on('error', () => undefined).destroy();
      resolve(code);
    };
    socket.setTimeout(TCP_WAIT_MS, () => end(undefined));
    socket.once('error', (error: NodeJS.ErrnoException) => end(error.code ?? 'unknown')).once('connect', () => end(undefined));
  });
}

/** Connecting a datagram socket looks for a way and sends nothing. */
function datagram(family: 'udp4' | 'udp6', address: string): Promise<string | undefined> {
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

const wayTo: Surroundings['wayTo'] = (family, address) => (family === 'udp4' || family === 'udp6' ? datagram(family, address) : connection(address));

const memory = (): number => {
  const most = process.constrainedMemory();
  return most > 0 && most < totalmem() ? most : 0;
};

export const SURROUNDINGS: Surroundings = Object.freeze({ interfaces: networkInterfaces, wayTo, memory });

/** The cards beside the loopback, or `undefined` where the system does not let this process look. */
function cards({ interfaces }: Surroundings): readonly string[] | undefined {
  try {
    return Object.entries(interfaces()).filter(([, addresses = []]) => addresses.some(({ internal }) => !internal)).map(([name]) => name);
  } catch (error) {
    // By its number: Node has no name for what it is told here.
    const number = (error as { readonly info?: { readonly errno?: unknown } }).info?.errno;
    return typeof number === 'number' && MAY_NOT_LOOK.has(Math.abs(number)) ? undefined : ['unknown'];
  }
}

/** Why the network counts as open, or `undefined` where it was tried and is closed. */
export async function openNetwork(around: Surroundings = SURROUNDINGS): Promise<string | undefined> {
  const seen = cards(around);
  if (seen !== undefined && seen.length > 0) return 'there is a network card beside the loopback';
  // Cards that are hidden prove nothing by themselves: containers of one pod share a network, and with it the loopback.
  if (seen === undefined) for (const [family, address] of ITSELF) if (!NO_SOCKET.has(await around.wayTo(family, address))) return 'the network cards cannot be looked at, and yet sockets can be made';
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
