/**
 * Small programs that run inside a container of the image and say what they could do there. Each is
 * text that is given to its Node, because the image has no shell and no tool of its own.
 */

/** Starts Node under the filter that closes the network, as the chart starts the reader (decision 0103). */
export const FILTERED = Object.freeze(['/usr/bin/setpriv', '--no-new-privs', '--seccomp-filter', '/usr/lib/ameen/no-network.bpf', '/nodejs/bin/node']);

/** Tries to get out by every door there is, with no wall of our own code in the way: `[name, host, port]`. @param {readonly (readonly [string, string, number])[]} targets */
export const reachOut = (targets) => `
  const net = require('node:net'), dns = require('node:dns').promises, dgram = require('node:dgram');
  const tcp = (host, port) => new Promise((done) => {
    const socket = net.connect({ host, port, timeout: 3000 }, () => { done('OPEN'); socket.destroy(); });
    socket.on('error', ({ code }) => done(code)).on('timeout', () => { done('SENT'); socket.destroy(); });
  });
  const udp = (host) => new Promise((done) => {
    const socket = dgram.createSocket('udp4').on('error', ({ code }) => done(code));
    socket.send('x', 53, host, (error) => done(error ? error.code : 'SENT'));
  });
  (async () => {
    const found = {};
    for (const [name, host, port] of ${JSON.stringify(targets)}) found[name] = await tcp(host, port);
    found.udp = await udp('192.0.2.1');
    found.names = await dns.lookup('example.com').then(() => 'OPEN', ({ code }) => code);
    console.log(JSON.stringify(found));
    process.exit(0);
  })();`;

/** Has the reader read a small document, as a server does: over its socket. @param {string} text @param {'markdown' | 'pdf'} [format] */
export const askReader = (text, format = 'markdown') => `
  const { connect } = require('node:net');
  const bytes = Buffer.from(${JSON.stringify(text)});
  const wanted = { kind: 'document', size: bytes.length, limits: { timeoutMs: 20000, memoryMb: 256, maxAnswerBytes: 100000 }, told: { format: '${format}', limits: { maxDocumentCharacters: 1000, maxSourceCharacters: 1000, maxSourcePassages: 10 }, size: bytes.length, maxMemory: 256 * 1024 * 1024 } };
  let all = '', asked = false;
  const socket = connect(process.env.READER_SOCKET).on('data', (part) => {
    all += part;
    if (asked || !all.includes('\\n')) return;
    asked = true;
    socket.write(JSON.stringify(wanted) + '\\n');
    socket.write(bytes);
  }).on('close', () => console.log(all)).on('error', ({ code }) => console.log(code));`;

/** What this user may write, and what lies about that should not. */
export const lookAround = `
  const { accessSync, constants, readdirSync, readFileSync, statSync } = require('node:fs');
  const found = { user: process.getuid(), group: process.getgid(), writable: [], private: [], files: 0 };
  const walk = (at) => { for (const entry of readdirSync(at, { withFileTypes: true })) {
    const path = at + '/' + entry.name;
    if (entry.isSymbolicLink()) continue;
    try { accessSync(path, constants.W_OK); found.writable.push(path); } catch {}
    if (entry.isDirectory()) { walk(path); continue; }
    found.files += 1;
    if (statSync(path).size < 1e6 && /"pkcs8"\\s*:\\s*"[\\w-]{40}/.test(readFileSync(path, 'latin1'))) found.private.push(path);
  } };
  walk('/app');
  console.log(JSON.stringify(found));`;

/** Holds more and more until somebody ends it. */
export const holdMemory = `const all = []; setInterval(() => all.push(Buffer.alloc(32 * 1024 * 1024, 1)), 5);`;

/** One page with one line, as small as a PDF can be. */
export const SMALL_PDF = (() => {
  const line = 'BT /F1 18 Tf 72 700 Td (A copy costs seven.) Tj ET';
  const parts = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${line.length}>>\nstream\n${line}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let text = '%PDF-1.4\n';
  const places = parts.map((part, at) => ((from) => ((text += `${at + 1} 0 obj\n${part}\nendobj\n`), from))(text.length));
  const table = text.length;
  return `${text}xref\n0 6\n0000000000 65535 f \n${places.map((place) => `${String(place).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${table}\n%%EOF`;
})();
