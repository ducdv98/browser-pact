import { firefoxNavigationUrl } from '../shared/firefox-commands.ts';
import type { FirefoxStep } from '../shared/firefox-commands.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';

type Command = <Result = unknown>(method: string, params: object) => Promise<Result>;
type Context = { context: string; children?: Context[] | null };

export async function executeFirefoxStep(command: Command, step: FirefoxStep): Promise<unknown> {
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
    case 'navigate':
    case 'reload': {
      const { context, wait } = step;
      if (wait !== 'none' && wait !== 'complete') break;
      if (step.kind === 'reload') {
        return command('browsingContext.reload', { context, wait });
      }
      if (step.kind === 'navigate' && typeof step.url === 'string' && firefoxNavigationUrl(step.url)) {
        return command('browsingContext.navigate', { context, wait, url: step.url });
      }
      break;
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
