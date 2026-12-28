/**
 * The filter that closes the network to the reader of documents in a cluster (decision 0103): a small
 * program for the kernel, which runs it at every system call of the process it was given to and of
 * everything that process starts. A socket can be made for `AF_UNIX` and for nothing else.
 */

const [LOAD, EQUALS, AT_LEAST, RETURN] = [0x20, 0x15, 0x35, 0x06];
/** Where the kernel puts what it asks about: the number of the call, the architecture, and the lower half of its first argument. */
const [CALL, ARCHITECTURE, FIRST] = [0, 4, 16];
const ALLOW = 0x7fff_0000;
const END_IT = 0x8000_0000;
/** @param {number} code */
const refuse = (code) => 0x0005_0000 | code;
const [EPERM, ENOSYS, EAFNOSUPPORT] = [1, 38, 97];
const AF_UNIX = 1;
/** On x86-64 the calls of the x32 interface have this bit, and other numbers for the same things. */
const X32 = 0x4000_0000;

/**
 * By the names Node has for them. `apart`: calls that reach a socket or its owner in another way:
 * io_uring makes sockets past a filter; the others take a socket or the memory of another process.
 */
export const CALLS = Object.freeze({
  x64: { architecture: 0xc000_003e, socket: 41, socketpair: 53, apart: { io_uring_setup: 425, io_uring_enter: 426, io_uring_register: 427, ptrace: 101, process_vm_readv: 310, process_vm_writev: 311, pidfd_getfd: 438 } },
  arm64: { architecture: 0xc000_00b7, socket: 198, socketpair: 199, apart: { io_uring_setup: 425, io_uring_enter: 426, io_uring_register: 427, ptrace: 117, process_vm_readv: 270, process_vm_writev: 271, pidfd_getfd: 438 } },
});

/**
 * The instructions as the kernel reads them, eight bytes each. A jump skips as many as it says.
 * @param {string} architecture as in `process.arch`
 */
export function socketFilter(architecture) {
  if (architecture !== 'x64' && architecture !== 'arm64') throw new Error(`there is no filter for ${architecture}: only for x64 and arm64`);
  const { architecture: own, socket, socketpair, apart } = CALLS[architecture];
  /** @type {[code: number, yes: number, no: number, value: number][]} */
  const program = [
    [LOAD, 0, 0, ARCHITECTURE], [EQUALS, 1, 0, own], [RETURN, 0, 0, END_IT],
    [LOAD, 0, 0, CALL], [AT_LEAST, 0, 1, X32], [RETURN, 0, 0, refuse(ENOSYS)],
    ...Object.values(apart).flatMap((call) => /** @type {[number, number, number, number][]} */ ([[EQUALS, 0, 1, call], [RETURN, 0, 0, refuse(EPERM)]])),
    [EQUALS, 2, 0, socket], [EQUALS, 1, 0, socketpair], [RETURN, 0, 0, ALLOW],
    // The kernel looks at the lower half as well and at nothing else.
    [LOAD, 0, 0, FIRST], [EQUALS, 0, 1, AF_UNIX], [RETURN, 0, 0, ALLOW], [RETURN, 0, 0, refuse(EAFNOSUPPORT)],
  ];
  const bytes = Buffer.alloc(8 * program.length);
  for (const [at, [code, yes, no, value]] of program.entries()) {
    bytes.writeUInt16LE(code, 8 * at);
    bytes.writeUInt8(yes, 8 * at + 2);
    bytes.writeUInt8(no, 8 * at + 3);
    bytes.writeUInt32LE(value >>> 0, 8 * at + 4);
  }
  return bytes;
}
