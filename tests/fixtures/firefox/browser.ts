import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { join } from 'node:path';

const state = process.env.BROWSER_PACT_HOME!;
const args = process.argv.slice(2);
const argument = (flag: string) => args[args.indexOf(flag) + 1];
assert.equal(argument('--profile'), join(state, 'firefox-profile'));
assert.equal(argument('--remote-debugging-port'), '0');
assert.ok(args.includes('--no-remote'));
assert.ok(process.env.BROWSER_PACT_FIREFOX_HOLDER_SECRET);

const record = (message: object) => appendFileSync(join(state, 'browser.jsonl'), JSON.stringify(message) + '\n');
const behavior = process.env.TEST_FIREFOX_BEHAVIOR;
if (behavior === 'debug-spawn') {
  const probe = spawnSync(process.execPath, ['-e', 'require("node:child_process").spawnSync("/bin/true")'], {
    encoding: 'utf8',
  });
  record({ descendantLoggedSecret: probe.stderr.includes(process.env.BROWSER_PACT_FIREFOX_HOLDER_SECRET!) });
}
if (behavior === 'profile-in-use') {
  record({ pid: process.pid });
  process.exit(1);
}

if (behavior === 'inherited-pipes') {
  const worker = spawn(process.execPath, ['-e', `
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1_000);
    process.send('ready');
    process.disconnect();
  `], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  await once(worker, 'message');
  record({ workerPid: worker.pid });
}

function send(socket: Duplex, message: object) {
  const data = Buffer.from(JSON.stringify(message));
  const header = data.length < 126 ? Buffer.from([129, data.length]) : Buffer.alloc(data.length < 65_536 ? 4 : 10);
  if (header.length === 4) {
    header[0] = 129;
    header[1] = 126;
    header.writeUInt16BE(data.length, 2);
  }
  if (header.length === 10) {
    header[0] = 129;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(data.length), 2);
  }
  socket.write(Buffer.concat([header, data]));
}

const server = createServer();
let hasSession = false;
server.on('upgrade', (request, socket, head) => {
  assert.equal(request.url, '/session');
  const key = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + key + '\r\n\r\n');
  socket.on('error', () => socket.destroy());
  let buffered: Buffer = head;
  socket.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 6) {
      if (buffered[0] === 136) {
        socket.end();
        return;
      }
      assert.equal(buffered[0], 129);
      const size = buffered[1] & 127;
      const offset = size === 126 ? 4 : 2;
      const length = size === 126 ? buffered.readUInt16BE(2) : size;
      if (buffered.length < offset + 4 + length) return;
      const payload = buffered.subarray(offset + 4, offset + 4 + length);
      for (let index = 0; index < payload.length; index++) {
        payload[index] ^= buffered[offset + index % 4];
      }
      buffered = buffered.subarray(offset + 4 + length);
      const { id, method, params } = JSON.parse(payload.toString());
      record({ method, params });
      if (method === 'script.callFunction' && behavior === 'command-timeout') continue;
      const success = (result: object) => send(socket, { id, type: 'success', result });
      if (method === 'session.new') {
        if (behavior === 'refuse' || hasSession) {
          send(socket, { id, type: 'error', error: 'session not created', message: 'A session is already started.' });
        } else {
          hasSession = true;
          success({ sessionId: 'firefox-session' });
        }
      } else if (method === 'webExtension.install') {
        success({ extension: 'browser-pact@browser-pact.dev' });
      } else if (method === 'browser.close') {
        success({});
        socket.end(() => process.exit(0));
      } else if (method === 'browsingContext.getTree') {
        success({ contexts: [{ context: 'first-tab', url: 'about:blank' }] });
      } else if (method === 'script.evaluate') {
        success({ result: { type: 'string', value: 'é'.repeat(2_200_000) } });
      } else {
        send(socket, { id, type: 'error', error: 'unknown command', message: 'Command unavailable.' });
      }
    }
  });
});
server.listen(0, '127.0.0.1', () => {
  const endpoint = 'ws://127.0.0.1:' + (server.address() as AddressInfo).port;
  record({ pid: process.pid, endpoint, args });
  process.stderr.write('WebDriver BiDi listening on ' + endpoint + '\n');
});
