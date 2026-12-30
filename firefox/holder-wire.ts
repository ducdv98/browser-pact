import type { Socket } from 'node:net';
import { MAX_BUFFER_BYTES } from '../broker/client-io.ts';
import { AGENT_SANDBOX } from '../shared/firefox-commands.ts';
import { STATE_FOLDER_ENV } from '../shared/identity.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';

export const HOLDER_SOCKET = 'firefox-holder.sock';
export const HOLDER_SECRET = 'BROWSER_PACT_FIREFOX_HOLDER_SECRET';
export const STARTUP_TIMEOUT_MS = 30_000;
/** How long the holder waits for Firefox. A navigation may take as long as `browser_navigate` allows. */
export function commandDeadlineMs(method: string, params?: object) {
  // A script of the Agent may take as long as `browser_evaluate` allows.
  const long = method === 'browsingContext.navigate' || method === 'browsingContext.reload'
    || (params as { target?: { sandbox?: string } } | undefined)?.target?.sandbox === AGENT_SANDBOX;
  return long ? 125_000 : 60_000;
}
export const COMMAND_TIMEOUT_MESSAGE = 'Firefox did not answer before the deadline.';

export function firefoxChildEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, [STATE_FOLDER_ENV]: home };
  delete env[HOLDER_SECRET];
  // Node reads NODE_DEBUG at startup, and wildcard selectors can enable spawn logging.
  delete env.NODE_DEBUG;
  return env;
}

/**
 * The line that tells the Broker of an event, if it fits. A request that Firefox has paused and that the Broker cannot
 * be told of is to be failed.
 */
export function eventLine(method: string, params: any): { line?: string; fail?: string } {
  const fit = (value: unknown) => {
    const line = JSON.stringify({ t: 'event', method, params: value });
    return Buffer.byteLength(line) <= MAX_BUFFER_BYTES ? line : undefined;
  };
  let line = fit(params);
  // Only a log message can be that large by its arguments, which are not needed.
  if (!line && method === 'log.entryAdded') line = fit({ ...params, args: undefined, text: String(params.text).slice(0, 100_000) });
  if (!line && method === 'network.beforeRequestSent' && params.isBlocked) {
    // The rules need only the URL.
    line = fit({ ...params, request: { ...params.request, headers: [], cookies: undefined } });
    if (!line) return { fail: params.request.request };
  }
  return line ? { line } : {};
}

export function firefoxUnavailable(message: string) {
  return new ProtocolFailure({ code: 'EXTENSION_NOT_CONNECTED', message });
}

export function writeHolder(socket: Socket, message: object) {
  socket.write(JSON.stringify(message) + '\n');
}
