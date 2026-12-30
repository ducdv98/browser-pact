import { HALT_SCRIPTS } from '../broker/firefox-agent-script.ts';
import { AGENT_SANDBOX } from '../shared/firefox-commands.ts';

/**
 * What the Broker has changed in Firefox that outlives its connection: Firefox keeps a paused request paused and an
 * override in force when the one who asked for it is gone. The holder remembers these, and undoes them without it.
 */
export function createLeases(command: (method: string, params: object) => Promise<unknown>) {
  /** Each entry undoes one change. */
  const undo = new Map<string, () => Promise<unknown>>();
  /** Paused requests, with the intercepts that paused them. */
  const paused = new Map<string, string[]>();
  let released = 0;

  const resets: Record<string, object> = {
    'emulation.setUserAgentOverride': { userAgent: null },
    'emulation.setMediaFeaturesOverride': { features: null },
    'emulation.setNetworkConditions': { networkConditions: null },
  };

  /** Returns the change that the command made, if that stays in force. */
  function remember(method: string, params: any, result: any): string | undefined {
    const keep = (key: string, change: () => Promise<unknown>) => {
      undo.set(key, change);
      return key;
    };
    if (method === 'network.addIntercept') {
      return keep(result.intercept, async () => {
        await command('network.removeIntercept', { intercept: result.intercept });
        for (const [request, intercepts] of paused) {
          if (!intercepts.includes(result.intercept)) continue;
          paused.delete(request);
          await command('network.continueRequest', { request }).catch(() => undefined);
        }
      });
    } else if (method === 'network.removeIntercept') undo.delete(params.intercept);
    else if (method === 'session.subscribe') {
      return keep(result.subscription, () => command('session.unsubscribe', { subscriptions: [result.subscription] }));
    } else if (method === 'session.unsubscribe') params.subscriptions?.forEach((id: string) => undo.delete(id));
    else if (method === 'network.addDataCollector') {
      return keep(result.collector, () => command('network.removeDataCollector', { collector: result.collector }));
    } else if (method === 'network.removeDataCollector') undo.delete(params.collector);
    else if (method === 'browsingContext.setViewport') {
      const key = `viewport ${params.context}`;
      if (!params.viewport && !params.devicePixelRatio) undo.delete(key);
      else return keep(key, () => command(method, { context: params.context, viewport: null, devicePixelRatio: null }));
    } else if (method in resets) {
      const reset = resets[method];
      const key = `${method} ${params.contexts}`;
      if (Object.keys(reset).every((name) => params[name] === null)) undo.delete(key);
      else return keep(key, () => command(method, { contexts: params.contexts, ...reset }));
    }
  }

  return {
    /** The number of releases so far. A change asked for before the last one has nobody left to undo it. */
    get released() { return released; },
    remember,
    /** Undoes one change. */
    async undo(key: string | undefined) {
      const change = key === undefined ? undefined : undo.get(key);
      if (!change) return;
      undo.delete(key!);
      await change().catch(() => undefined);
    },
    sent(method: string, params: any) {
      // Remembered when the script is sent, since one that goes on may never answer.
      if (method === 'script.callFunction' && params.target?.sandbox === AGENT_SANDBOX) {
        const { context } = params.target;
        // Not waited for: a page with a dialog answers only once the dialog is closed.
        undo.set(`scripts ${context}`, async () => {
          void command(method, { functionDeclaration: HALT_SCRIPTS, awaitPromise: false, target: { context, sandbox: AGENT_SANDBOX } })
            .catch(() => undefined);
        });
      }
      if (/^network\.(continueRequest|failRequest|provideResponse)$/.test(method)) paused.delete(params.request);
    },
    event(method: string, params: any) {
      if (method === 'network.beforeRequestSent' && params.isBlocked) paused.set(params.request.request, params.intercepts ?? []);
    },
    async release() {
      released += 1;
      const changes = [...undo.values()].reverse();
      undo.clear();
      // Newest first. Removing an intercept also lets what it has paused go.
      for (const change of changes) await change().catch(() => undefined);
    },
  };
}
