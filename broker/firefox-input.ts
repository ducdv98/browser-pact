import { setTimeout as delay } from 'node:timers/promises';
import { AGENT_SANDBOX } from '../shared/firefox-commands.ts';
import type { FirefoxInput, FirefoxStep, PageScript } from '../shared/firefox-commands.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import { holdScripts } from './firefox-agent-script.ts';

type Command = <Result = unknown>(method: string, params: object) => Promise<Result>;
type Context = { context: string; children?: Context[] | null };
type Evaluation = { type: string; result?: { type: string; value?: unknown; handle?: string }; exceptionDetails?: { text?: string } };

const SANDBOX = 'browser-pact';
/** How Firefox says that the document or the object that a command was meant for is not there any more. */
const GONE = /destroyed|discarded|no such (frame|handle|node|realm)|navigat/i;

const bad = (message: string) => new ProtocolFailure({ code: 'BAD_REQUEST', message });
const gone = () => new ProtocolFailure({ code: 'PAGE_NAVIGATED', message: 'The page or frame of the target navigated.' });

async function inDocument<T>(run: Promise<T>): Promise<T> {
  try {
    return await run;
  } catch (error) {
    if (error instanceof ProtocolFailure && error.code === 'INTERNAL' && GONE.test(error.message)) throw gone();
    throw error;
  }
}

/** Only the approved tab and its own frames. */
async function requireFrame(command: Command, top: string, frame: string) {
  if (frame === top) return;
  const { contexts } = await inDocument(command<{ contexts: Context[] }>('browsingContext.getTree', { root: top }));
  const holds = (nodes: Context[]): boolean => nodes.some(({ context, children }) => context === frame || !!children && holds(children));
  if (!holds(contexts)) throw gone();
}

async function call(command: Command, context: string, functionDeclaration: string, rest: object = {}) {
  const reply = await inDocument(command<Evaluation>('script.callFunction', {
    functionDeclaration, awaitPromise: true, target: { context, sandbox: SANDBOX },
    serializationOptions: { maxDomDepth: 0, maxObjectDepth: 0 }, ...rest,
  }));
  if (reply.type !== 'success' || !reply.result) {
    throw bad(String(reply.exceptionDetails?.text ?? 'The page script failed.').split('\n')[0]);
  }
  return reply.result;
}

export async function runPageScript(command: Command, step: Extract<FirefoxStep, { kind: 'script' }>) {
  const script = step.script as PageScript | undefined;
  if (typeof script?.function !== 'string' || script.args !== undefined && !Array.isArray(script.args)) {
    throw bad('Invalid Firefox page script.');
  }
  const context = step.frame ?? step.context;
  await requireFrame(command, step.context, context);
  const realm = script.realm === 'page' ? { context } : { context, sandbox: script.realm === 'agent' ? AGENT_SANDBOX : SANDBOX };
  if (script.disown) {
    await inDocument(command('script.disown', { handles: script.disown, target: realm }));
    return {};
  }
  const args = script.args ?? [];
  const values = args.map((arg) => 'value' in arg ? arg.value ?? null : null);
  const handles = args.flatMap((arg, index) => 'handle' in arg ? [{ index, handle: arg.handle }] : []);
  // The values go in as one string, so that none of them has to be written as a BiDi value.
  const invoke = `const values = JSON.parse(json); [${handles.map(({ index }) => index).join()}]`
    + `.forEach((at, i) => { values[at] = handles[i]; }); ${script.realm === 'agent' ? `(${holdScripts})(); ` : ''}`
    + `const run = (${script.function});`;
  const declaration = script.byHandle
    ? `function(json, ...handles) { ${invoke} return run.apply(this, values); }`
    : `async function(json, ...handles) { ${invoke} return JSON.stringify(await run.apply(this, values)); }`;
  const running = call(command, context, declaration, {
    arguments: [{ type: 'string', value: JSON.stringify(values) }, ...handles.map(({ handle }) => ({ handle }))],
    ...(script.this === undefined ? {} : { this: { handle: script.this } }),
    ...(script.byHandle ? { resultOwnership: 'root' } : {}),
    target: realm,
  });
  const timer = new AbortController();
  try {
    const result = await (script.deadlineMs === undefined ? running : Promise.race([running,
      delay(script.deadlineMs, undefined, { signal: timer.signal }).then(() => {
        throw new ProtocolFailure({ code: 'TIMEOUT', message: 'The page did not answer before the deadline.' });
      })]));
    return script.byHandle ? { handle: result.handle } : { value: result.type === 'string' ? result.value : undefined };
  } finally {
    timer.abort();
  }
}

/** Gives a file input its files. The MCP server has checked them against the rules for this computer's files. */
export async function setFiles(command: Command, step: Extract<FirefoxStep, { kind: 'upload' }>) {
  const { element, files } = step;
  if (!Array.isArray(files) || !files.every((file) => typeof file === 'string')) throw bad('Invalid Firefox files.');
  const context = step.frame ?? step.context;
  await requireFrame(command, step.context, context);
  let sharedId = 'sharedId' in element ? element.sharedId : undefined;
  if ('handle' in element) {
    const found = await call(command, context, '(element) => element', {
      arguments: [{ handle: element.handle }],
      ...(element.realm === 'page' ? { target: { context } } : {}),
    }) as { sharedId?: string };
    sharedId = found.sharedId;
  }
  if (typeof sharedId !== 'string') throw gone();
  try {
    await inDocument(command('input.setFiles', { context, element: { sharedId }, files }));
  } catch (error) {
    if (!(error instanceof ProtocolFailure) || error.code !== 'INTERNAL') throw error;
    throw bad(`Firefox did not take the files. ${error.message}`);
  }
  return null;
}

const KEYS: Record<string, string> = {
  Backspace: '\uE003', Tab: '\uE004', Enter: '\uE006', Shift: '\uE008', Control: '\uE009', Alt: '\uE00A', Escape: '\uE00C',
  PageUp: '\uE00E', PageDown: '\uE00F', End: '\uE010', Home: '\uE011', ArrowLeft: '\uE012', ArrowUp: '\uE013',
  ArrowRight: '\uE014', ArrowDown: '\uE015', Insert: '\uE016', Delete: '\uE017', Meta: '\uE03D',
  ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, String.fromCodePoint(0xE031 + index)])),
};

function sources(input: FirefoxInput) {
  const finite = (...values: number[]) => values.every(Number.isFinite);
  if (input?.type === 'key') {
    if (!Array.isArray(input.events) || input.events.length > 20) throw bad('Invalid Firefox key step.');
    return [{ type: 'key', id: 'agent-keys', actions: input.events.map(({ down, key }) => {
      const value = KEYS[key] ?? (Array.from(key).length === 1 ? key : undefined);
      if (value === undefined) throw bad(`Unknown key ${key}`);
      return { type: down ? 'keyDown' : 'keyUp', value };
    }) }];
  }
  if (input?.type === 'wheel' && finite(input.x, input.y, input.dx, input.dy)) {
    const [x, y, deltaX, deltaY] = [input.x, input.y, input.dx, input.dy].map(Math.round);
    return [{ type: 'wheel', id: 'agent-wheel', actions: [{ type: 'scroll', x, y, deltaX, deltaY, duration: 0 }] }];
  }
  if ((input?.type === 'press' || input?.type === 'release') && finite(input.x, input.y) && [0, 1, 2].includes(input.button)) {
    return [{ type: 'pointer', id: 'agent-mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', x: input.x, y: input.y, duration: 0 },
      { type: input.type === 'press' ? 'pointerDown' : 'pointerUp', button: input.button },
    ] }];
  }
  if (input?.type === 'move' && finite(input.x, input.y) || input?.type === 'click' && finite(input.x, input.y)) {
    const actions: object[] = [{ type: 'pointerMove', x: input.x, y: input.y, duration: 0 }];
    if (input.type === 'click') {
      if (![0, 1, 2].includes(input.button) || !Number.isSafeInteger(input.count) || input.count < 1 || input.count > 3) {
        throw bad('Invalid Firefox click step.');
      }
      for (let count = 0; count < input.count; count += 1) {
        actions.push({ type: 'pointerDown', button: input.button }, { type: 'pointerUp', button: input.button });
      }
    }
    return [{ type: 'pointer', id: 'agent-mouse', parameters: { pointerType: 'mouse' }, actions }];
  }
  throw bad('Invalid Firefox input step.');
}

/** `release` sends also when the request that `command` sends for is gone. */
export async function performInput(command: Command, step: Extract<FirefoxStep, { kind: 'input' }>, release: Command) {
  const actions = sources(step.input);
  if (step.frame !== undefined) await requireFrame(command, step.context, step.frame);
  const context = step.frame ?? step.context;
  for (const { frameId, loaderId } of step.documents ?? []) {
    await requireFrame(command, step.context, frameId);
    const same = await call(command, frameId,
      "(token) => globalThis[Symbol.for('browser-pact')]?.token === token", { arguments: [{ type: 'string', value: loaderId }] });
    if (same.value !== true) throw gone();
  }
  try {
    await command('input.performActions', { context, actions });
  } catch (error) {
    // Nothing may stay held, also when Take over or Stop has ended the request.
    await release('input.releaseActions', { context }).catch(() => undefined);
    throw error;
  }
  return null;
}
