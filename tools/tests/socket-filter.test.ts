/** The filter that closes the network to the reader in a cluster, run here as the kernel runs it. That a kernel takes it, and that nothing gets out, is tried by tools/test-image.mjs. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CALLS, socketFilter } from '../lib/socket-filter.mjs';

const [ALLOWED, ENDED] = ['allowed', 'ended'];
const [EPERM, ENOSYS, EAFNOSUPPORT] = [1, 38, 97];

/** What the kernel is told about one system call. Anything a filter must not contain throws. */
function judge(program: Buffer, { arch, call, first = 0n }: { arch: number; call: number; first?: bigint }): string | number {
  const asked = Buffer.alloc(64);
  asked.writeUInt32LE(call, 0);
  asked.writeUInt32LE(arch, 4);
  asked.writeBigUInt64LE(first, 16);
  let held = 0;
  for (let at = 0; ; at += 1) {
    const [code, yes, no, value] = [program.readUInt16LE(8 * at), program.readUInt8(8 * at + 2), program.readUInt8(8 * at + 3), program.readUInt32LE(8 * at + 4)];
    if (code === 0x20) held = asked.readUInt32LE(value);
    else if (code === 0x15) at += held === value ? yes : no;
    else if (code === 0x35) at += held >= value ? yes : no;
    else if (code === 0x06) return value === 0x7fff_0000 ? ALLOWED : value === 0x8000_0000 ? ENDED : value >>> 16 === 5 ? value & 0xffff : 'unknown';
    else throw new Error(`not an instruction: ${code}`);
  }
}

for (const name of ['x64', 'arm64'] as const) {
  test(`${name}: a socket is made for files and for nothing else, whichever call asks`, () => {
    const program = socketFilter(name);
    const { architecture: arch, socket, socketpair, apart } = CALLS[name];
    for (const call of [socket, socketpair]) {
      assert.equal(judge(program, { arch, call, first: 1n }), ALLOWED);
      // Every family there is, among them the internet (2, 10), netlink (16), raw packets (17) and machines beside this one (40).
      for (let family = 0n; family < 64n; family += 1n) if (family !== 1n) assert.equal(judge(program, { arch, call, first: family }), EAFNOSUPPORT, String(family));
      // The kernel takes the lower half: what stands above it changes nothing.
      assert.equal(judge(program, { arch, call, first: (1n << 32n) | 2n }), EAFNOSUPPORT);
    }
    for (const [way, call] of Object.entries(apart)) assert.equal(judge(program, { arch, call }), EPERM, way);
    assert.equal(judge(program, { arch, call: socket | 0x4000_0000, first: 2n }), ENOSYS, 'by the numbers of another interface');
    for (const other of [0x4000_0003, 0x4000_0028, 0]) assert.equal(judge(program, { arch: other, call: 102, first: 2n }), ENDED, 'the calls of 32 bits have other numbers');
    for (const call of [0, 1, 56, 57, 59, 220, 221]) assert.equal(judge(program, { arch, call, first: 2n }), ALLOWED, 'and everything else goes on');
  });
}

test('the calls it refuses are those of the kernel, and there is none for a machine nobody looked up', () => {
  // include/uapi/asm-generic/unistd.h (arm64) and arch/x86/entry/syscalls/syscall_64.tbl.
  assert.deepEqual([CALLS.x64.socket, CALLS.x64.socketpair, ...Object.values(CALLS.x64.apart)], [41, 53, 425, 426, 427, 101, 310, 311, 438]);
  assert.deepEqual([CALLS.arm64.socket, CALLS.arm64.socketpair, ...Object.values(CALLS.arm64.apart)], [198, 199, 425, 426, 427, 117, 270, 271, 438]);
  for (const other of ['s390x', 'ppc64', 'riscv64', 'arm', '']) assert.throws(() => socketFilter(other), /there is no filter/);
});
