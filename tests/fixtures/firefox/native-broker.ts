import { createConnection } from 'node:net';
import { startBroker } from '../../../broker/broker.ts';
import { readClientLines } from '../../../broker/client-io.ts';

const broker = await startBroker();
const control = createConnection(process.env.TEST_FIREFOX_BROKER_SOCKET!);
const stop = () => {
  control.destroy();
  void broker.close();
};
process.stdin.once('end', stop);
process.once('SIGTERM', stop);
control.once('error', stop);
control.once('connect', () => control.write(JSON.stringify({ t: 'started', pid: process.pid }) + '\n'));
readClientLines(control, (line) => {
  const { id, method, params } = JSON.parse(line.toString());
  void broker.firefoxCommand(method, params).then(
    (result) => control.write(JSON.stringify({ t: 'result', id, ok: true, result }) + '\n'),
    (error: Error) => control.write(JSON.stringify({ t: 'result', id, ok: false, error: error.message }) + '\n'),
  );
});
