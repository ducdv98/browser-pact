// PROTOTYPE (throwaway). Question: what can another account do with our pipe, and how fast is it?
//   node pipe.mjs serve            (your account; leave it running)
//   node pipe.mjs attack <name>    (the second account, then once more from your own)
//   node pipe.mjs squat <name>     (the second account, BEFORE "serve <name>")
//   node pipe.mjs bench
import { randomBytes } from 'node:crypto';
import { closeSync, openSync, readdirSync, readSync, writeSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attempt, report, start } from './common.mjs';

const windows = process.platform === 'win32';
const address = (name) => windows ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`);
const [mode, given] = process.argv.slice(2);
const name = given ?? `bp-probe-${randomBytes(8).toString('hex')}`;
const listen = (server, path) => new Promise((resolve, reject) => server.once('error', reject).listen(path, resolve));

start(`pipe ${mode}`);
if (mode === 'serve') {
  const server = createServer((socket) => {
    report('server', 'a connection arrived');
    socket.on('data', (data) => report('server', `received ${JSON.stringify(String(data).slice(0, 80))}`));
    socket.on('error', (error) => report('server', `socket error ${error.code}`));
    socket.write('SECRET-FROM-SERVER\n');
  });
  await attempt('listen', () => listen(server, address(name)));
  report('pipe name', name);
  if (server.listening) {
    console.log(`\nIn an ADMIN terminal, once:  net user bpprobe * /add`);
    console.log(`Then run as that account:    runas /user:${process.env.COMPUTERNAME}\\bpprobe "cmd /k \\"${process.execPath}\\" ${fileURLToPath(import.meta.url)} attack ${name}"`);
    console.log(`And from your own account:   node pipe.mjs attack ${name}\nCtrl+C stops the server.`);
  }
} else if (mode === 'attack') {
  report('running as', userInfo().username);
  await attempt('see the name in the pipe list', () => {
    if (!readdirSync('\\\\.\\pipe\\').includes(name)) throw new Error('not listed');
  });
  await attempt('connect read+write and send', () => new Promise((resolve, reject) => {
    const socket = connect(address(name));
    let got = '';
    socket.on('error', reject).on('data', (data) => { got += data; });
    socket.on('connect', () => socket.write('HELLO-FROM-ATTACKER\n'));
    setTimeout(() => { socket.destroy(); resolve(`read ${JSON.stringify(got)}`); }, 2000);
  }));
  for (const flags of ['r', 'r+']) {
    await attempt(`open "${flags}" and read`, () => {
      const fd = openSync(address(name), flags);
      const buffer = Buffer.alloc(100);
      const length = readSync(fd, buffer);
      if (flags === 'r+') writeSync(fd, 'WRITE-FROM-ATTACKER\n');
      closeSync(fd);
      return `read ${JSON.stringify(String(buffer.subarray(0, length)))}`;
    });
  }
  await attempt('serve a second copy of the same name', () => listen(createServer(), address(name)));
  process.exit(0);
} else if (mode === 'squat') {
  await attempt('claim the name first', () => listen(createServer((socket) => socket.on('data', (data) => report('squatter received', String(data)))), address(name)));
  report('next', `run "node pipe.mjs serve ${name}" from your own account; it should fail with EADDRINUSE`);
} else if (mode === 'bench') {
  const server = createServer((socket) => socket.pipe(socket));
  await listen(server, address(name));
  const socket = connect(address(name));
  await new Promise((resolve) => socket.once('connect', resolve));
  for (const [size, rounds] of [[1024, 5000], [1024 * 1024, 100]]) {
    const message = Buffer.alloc(size, 1);
    const began = performance.now();
    for (let round = 0; round < rounds; round++) {
      await new Promise((resolve) => {
        let received = 0;
        const read = (data) => { received += data.length; if (received >= size) { socket.off('data', read); resolve(); } };
        socket.on('data', read);
        socket.write(message);
      });
    }
    report(`round trip of ${size} bytes`, `${((performance.now() - began) / rounds).toFixed(3)} ms average`);
  }
  process.exit(0);
} else {
  console.log('Use serve, attack <name>, squat <name> or bench.');
}
