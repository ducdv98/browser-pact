// PROTOTYPE (throwaway). Question: does a browser_run child work and die with its server, without /bin/sh?
//   node supervisor.mjs
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { report, start } from './common.mjs';

const nothing = process.platform === 'win32' ? 'NUL' : '/dev/null';
const flags = ['--permission', '--no-experimental-sqlite', `--trace-event-file-pattern=${nothing}`,
  '--freeze-flags-after-init', '--max-old-space-size=256'];
const childCode = `
  let denied = [];
  try { require('fs').readFileSync(process.execPath); } catch (e) { denied.push('file:' + e.code); }
  try { require('child_process').spawn(process.execPath, ['-v']); } catch (e) { denied.push('process:' + e.code); }
  process.stdout.write(denied.join(' ') + '\\n', () => { for (;;) {} });`;

if (process.argv[2] === 'server') {
  const began = performance.now();
  const child = spawn(process.execPath, [...flags, '-e', childCode], { env: {}, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
  child.on('exit', (code) => process.send({ failed: `child exited with ${code}` }));
  child.stderr.on('data', (data) => process.send({ failed: String(data).slice(0, 500) }));
  child.stdout.once('data', (data) => process.send({ pid: child.pid, denied: String(data).trim(), ms: performance.now() - began }));
} else {
  start('supervisor');
  const server = spawn(process.execPath, [fileURLToPath(import.meta.url), 'server'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const message = await new Promise((resolve) => server.once('message', resolve));
  if (message.failed) { report('child with an empty environment', `failed: ${message.failed}`); server.kill('SIGKILL'); process.exit(1); }
  report('child with an empty environment', `started in ${message.ms.toFixed(0)} ms`);
  report('denied to the child (want file and process)', message.denied || 'NOTHING');
  server.kill('SIGKILL');
  await new Promise((resolve) => setTimeout(resolve, 2000));
  let alive = true;
  try { process.kill(message.pid, 0); } catch { alive = false; }
  report('busy child after the server was killed', alive ? 'STILL ALIVE (bad)' : 'dead (good)');
  if (alive) process.kill(message.pid, 'SIGKILL');
  process.exit(0);
}
