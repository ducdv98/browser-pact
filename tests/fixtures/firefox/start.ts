import { appendFileSync } from 'node:fs';
import { ensureFirefox } from '../../../mcp/start-firefox.ts';
import { protocolError } from '../../../shared/protocol-error.ts';

try {
  const startup = ensureFirefox();
  if (process.env.TEST_FIREFOX_CALLERS) appendFileSync(process.env.TEST_FIREFOX_CALLERS, 'caller\n');
  await startup;
  process.stdout.write('ready\n');
} catch (error) {
  const { code, message } = protocolError(error);
  process.stderr.write(code + ': ' + message + '\n');
  process.exitCode = 1;
}
