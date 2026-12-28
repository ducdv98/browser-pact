import type { Socket } from 'node:net';
import { STATE_FOLDER_ENV } from '../shared/identity.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';

export const HOLDER_SOCKET = 'firefox-holder.sock';
export const HOLDER_SECRET = 'BROWSER_PACT_FIREFOX_HOLDER_SECRET';
export const STARTUP_TIMEOUT_MS = 30_000;
/** How long the holder waits for Firefox. A navigation may take as long as `browser_navigate` allows. */
export function commandDeadlineMs(method: string) {
  return method === 'browsingContext.navigate' || method === 'browsingContext.reload' ? 125_000 : 60_000;
}
export const COMMAND_TIMEOUT_MESSAGE = 'Firefox did not answer before the deadline.';

export function firefoxChildEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, [STATE_FOLDER_ENV]: home };
  delete env[HOLDER_SECRET];
  // Node reads NODE_DEBUG at startup, and wildcard selectors can enable spawn logging.
  delete env.NODE_DEBUG;
  return env;
}

export function firefoxUnavailable(message: string) {
  return new ProtocolFailure({ code: 'EXTENSION_NOT_CONNECTED', message });
}

export function writeHolder(socket: Socket, message: object) {
  socket.write(JSON.stringify(message) + '\n');
}
