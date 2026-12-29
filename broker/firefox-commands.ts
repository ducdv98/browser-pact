import { setTimeout as delay } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { declaration, fieldDeps, findElements } from '../mcp/page-scripts.ts';
import { hit, labelFor, semanticTarget } from '../extension/src/background/element-pointer.ts';
import { toFramePoint } from '../extension/src/background/frame-input-routing.ts';
import { frameContentBox, transformOf } from '../extension/src/frame-box.ts';
import type { Box } from '../extension/src/overlay-messages.ts';
import { isLocalUrl } from '../shared/local-url.ts';
import { firefoxNavigationUrl } from '../shared/firefox-commands.ts';
import type { FirefoxFrame, FirefoxPick, FirefoxStep, WalkedDocument } from '../shared/firefox-commands.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import { MAX_BUFFER_BYTES } from './client-io.ts';
import { performInput, runPageScript, setFiles } from './firefox-input.ts';
import { CHUNK_LENGTH, matchRoot, nodeId, pickAt, readChunk, sandboxState, walkDocument } from './firefox-walker.ts';

/** How long a navigation that does not wait for the load may take to be refused. */
const UNANSWERED_MS = 1_000;

type Command = <Result = unknown>(method: string, params: object) => Promise<Result>;
type Context = { context: string; url: string; children?: Context[] | null };
type Remote = { type: string; value?: unknown };
type Evaluation = { type: string; result?: Remote };

const SANDBOX = 'browser-pact';
const SPEC_KINDS = new Set(['text', 'exact', 'xpath', 'css']);

async function call(command: Command, context: string, functionDeclaration: string, args: object[] = []) {
  const reply = await command<Evaluation>('script.callFunction', {
    functionDeclaration, arguments: args, awaitPromise: false, target: { context, sandbox: SANDBOX },
    // Iframe windows come back as their browsing contexts.
    serializationOptions: { maxDomDepth: 0 },
  });
  if (reply.type !== 'success' || !reply.result) {
    throw new ProtocolFailure({ code: 'INTERNAL', message: 'Firefox could not read the page.' });
  }
  return reply.result;
}

/** One frame's document and the contexts of its iframes, in the order of `document.owners`. */
async function readDocument(command: Command, context: string, withNodes: boolean) {
  const reply = await call(command, context, declaration(walkDocument, { sandboxState, nodeId }),
    [{ type: 'boolean', value: withNodes }, { type: 'number', value: CHUNK_LENGTH }]);
  const [count, first, ...windows] = reply.value as Remote[];
  let json = first.value as string;
  for (let index = 1; index < (count.value as number); index += 1) {
    json += (await call(command, context, readChunk.toString(), [{ type: 'number', value: index }])).value as string;
  }
  return {
    document: JSON.parse(json) as WalkedDocument,
    windows: windows.map((window) => (window.value as { context?: string } | undefined)?.context),
  };
}

/** The frames of an approved tab, the top one first. A frame that goes away while it is read is left out. */
async function readFrames(command: Command, step: Extract<FirefoxStep, { kind: 'snapshot' | 'frames' }>) {
  const spec = step.kind === 'snapshot' ? step.root : undefined;
  if (spec !== undefined && (!SPEC_KINDS.has(spec?.kind) || typeof spec.value !== 'string')) {
    throw new ProtocolFailure({ code: 'BAD_REQUEST', message: 'Invalid Firefox root selector.' });
  }
  const { contexts: [top] } = await command<{ contexts: Context[] }>('browsingContext.getTree', { root: step.context });
  const frames: FirefoxFrame[] = [];
  const visit = async (node: Context, parentFrameId?: string, owner?: FirefoxFrame['owner']) => {
    const { document, windows } = await readDocument(command, node.context, step.kind === 'snapshot');
    const frame: FirefoxFrame = { frameId: node.context, parentFrameId, owner, document };
    if (spec) {
      const match = await call(command, node.context, declaration(
        function (value: typeof spec) { return matchRoot(findElements, value); }, { matchRoot, findElements, nodeId, ...fieldDeps }),
      [{ type: 'object', value: [['kind', { type: 'string', value: spec.kind }], ['value', { type: 'string', value: spec.value }]] }]);
      frame.match = JSON.parse(match.value as string);
    }
    frames.push(frame);
    for (const child of node.children ?? []) {
      const at = windows.indexOf(child.context);
      // Only the frames listing shows a frame whose iframe the walk did not report.
      if (at < 0 && step.kind === 'snapshot') continue;
      const held = at < 0 ? undefined : { ...document.owners[at], token: document.token };
      try {
        await visit(child, node.context, held);
      } catch (error) {
        // A deadline or a lost session is not a frame that went away.
        if (!(error instanceof ProtocolFailure) || error.code !== 'INTERNAL') throw error;
        if (held) frame.unread = (frame.unread ?? 0) + 1;
      }
    }
  };
  await visit(top);
  return frames;
}

/** What is at a point of a tab's view, looked for frame by frame. */
async function pick(command: Command, top: string, point: { x: number; y: number }): Promise<FirefoxPick | null> {
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) {
    throw new ProtocolFailure({ code: 'BAD_REQUEST', message: 'Invalid Firefox point.' });
  }
  const source = declaration(pickAt, { hit, semanticTarget, labelFor, frameContentBox, transformOf, sandboxState, nodeId });
  let context = top;
  let { x, y } = point;
  for (let depth = 0; depth < 50; depth++) {
    const reply = await call(command, context, source, [{ type: 'number', value: x }, { type: 'number', value: y }]);
    if (reply.type !== 'array') return null;
    const [window, found] = reply.value as Remote[];
    const value = JSON.parse(found.value as string);
    if (window.type !== 'window') {
      if (isLocalUrl(value.address)) return null;
      const { token, id, kind, label, address } = value;
      return { frameId: context, token, id, kind, label, address };
    }
    const next = (window.value as { context?: string }).context;
    const inside = value.box ? toFramePoint({ x, y }, value.box as Box) : null;
    if (!next || !inside) return null;
    context = next;
    ({ x, y } = inside);
  }
  return null;
}

export async function executeFirefoxStep(command: Command, step: FirefoxStep, release: Command = command): Promise<unknown> {
  if (step.kind === 'context') {
    if (!Array.isArray(step.frameIds) || !step.frameIds.length
      || !step.frameIds.every((id) => Number.isSafeInteger(id) && id > 0)) {
      throw new ProtocolFailure({ code: 'BAD_REQUEST', message: 'Invalid Firefox frame IDs.' });
    }
    const frameIds = new Set(step.frameIds.map(String));
    const hasFrame = (nodes: Context[]): boolean => nodes.some(({ context, children }) =>
      frameIds.has(context) || !!children && hasFrame(children));
    const { contexts } = await command<{ contexts: Context[] }>('browsingContext.getTree', {});
    const matching = contexts.filter(({ children }) => !!children && hasFrame(children));
    return matching.length === 1 ? matching[0].context : null;
  }
  if (typeof step.context !== 'string' || !step.context) {
    throw new ProtocolFailure({ code: 'BAD_REQUEST', message: 'Invalid Firefox browsing context.' });
  }
  switch (step.kind) {
    case 'pick': return pick(command, step.context, step.point);
    case 'script': return runPageScript(command, step);
    case 'input': return performInput(command, step, release);
    case 'upload': return setFiles(command, step);
    case 'dialog': {
      const { context, accept, promptText } = step;
      try {
        await command('browsingContext.handleUserPrompt',
          { context, accept: accept === true, ...(typeof promptText === 'string' ? { userText: promptText } : {}) });
      } catch (error) {
        if (!(error instanceof ProtocolFailure) || !/no such alert/i.test(error.message)) throw error;
        throw new ProtocolFailure({ code: 'BAD_REQUEST', message: 'No JavaScript dialog is open on this tab.' });
      }
      return null;
    }
    case 'snapshot':
    case 'frames': {
      const frames = await readFrames(command, step);
      // Compressed, since a large page is more than one reply to the Agent may hold.
      const packed = gzipSync(JSON.stringify(frames)).toString('base64');
      // Room is left for the rest of the reply around it.
      if (packed.length > MAX_BUFFER_BYTES - 1024) {
        throw new ProtocolFailure({
          code: 'UNSUPPORTED',
          message: 'The page is too large to read in Firefox. root, scope and maxLines do not reduce what is read. '
            + 'Navigate to a narrower view of it, such as a filtered or paginated one.',
        });
      }
      return { packed };
    }
    case 'navigate':
    case 'reload': {
      const { context, wait } = step;
      if (wait !== 'none' && wait !== 'complete') break;
      let sent: Promise<unknown>;
      if (step.kind === 'reload') {
        sent = command('browsingContext.reload', { context, wait });
      } else if (typeof step.url === 'string' && firefoxNavigationUrl(step.url)) {
        sent = command('browsingContext.navigate', { context, wait, url: step.url });
      } else break;
      if (wait === 'complete') return sent;
      // Firefox can leave a navigation unanswered when the tab was still loading another page, although it
      // navigates. A refusal comes at once, and the extension watches the tab for the rest.
      return Promise.race([sent, delay(UNANSWERED_MS, undefined, { ref: false })]);
    }
    case 'page': {
      if (step.selector !== undefined && typeof step.selector !== 'string') break;
      const evaluation = await command<{ type: string; result?: { value?: string } }>('script.evaluate', {
        target: { context: step.context, sandbox: 'browser-pact' },
        awaitPromise: false,
        expression: `(() => {
          const selector = ${JSON.stringify(step.selector ?? null)};
          let matched = false;
          let invalid = false;
          if (selector !== null) {
            try {
              matched = Array.from(document.querySelectorAll(selector)).some(node =>
                node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
            } catch { invalid = true; }
          }
          return JSON.stringify({ url: location.href, title: document.title,
            loaded: document.readyState === 'complete', matched, invalid });
        })()`,
      });
      if (evaluation.type !== 'success' || typeof evaluation.result?.value !== 'string') {
        throw new ProtocolFailure({ code: 'INTERNAL', message: 'Firefox could not read the page state.' });
      }
      return JSON.parse(evaluation.result.value);
    }
  }
  throw new ProtocolFailure({ code: 'BAD_REQUEST', message: 'Invalid Firefox navigation step.' });
}
