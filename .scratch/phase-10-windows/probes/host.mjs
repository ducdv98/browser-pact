// PROTOTYPE (throwaway): native messaging host that echoes, and says which processes started it.
import { execFileSync } from 'node:child_process';

function parents() {
  try {
    const script = `$id=${process.pid}; 1..4 | % { $p=Get-CimInstance Win32_Process -Filter "ProcessId=$id"; if($p){$p.Name; $id=$p.ParentProcessId} }`;
    return execFileSync('powershell', ['-NoProfile', '-Command', script]).toString().trim().split(/\r?\n/).join(' <- ');
  } catch (error) { return `unknown (${error.message})`; }
}
function send(message) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([header, body]));
}
let buffer = Buffer.alloc(0);
process.stdin.on('data', (data) => {
  buffer = Buffer.concat([buffer, data]);
  while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
    const length = buffer.readUInt32LE(0);
    const message = JSON.parse(buffer.subarray(4, 4 + length));
    buffer = buffer.subarray(4 + length);
    send(message.parents ? { parents: parents(), args: process.argv.slice(2) } : message);
  }
});
