import { remainingSteps } from '../../../shared/input-steps.ts';
import { debuggerAvailable, pendingTabUrl } from '#extension-platform';
import { firefoxNavigationUrl } from '../../../shared/firefox-commands.ts';
import type { FirefoxPick } from '../../../shared/firefox-commands.ts';
import type { ElementPointer } from '../../../shared/protocol.ts';
import { pointerDescription } from './element-pointer.ts';
import { isLocalUrl, LOCAL_URL_MESSAGE } from '../../../shared/local-url.ts';
import { CUT_SHORT, pausableTimer } from '../../../shared/executor.ts';
import { inputOutcome, inputPaused, isInputPaused, isPointerMove } from '../../../shared/input-deadline.ts';
import type { InputProgress } from '../../../shared/input-deadline.ts';
import { ProtocolFailure } from '../../../shared/protocol-error.ts';
import type { OperationArgs } from '../../../shared/protocol.ts';
import { DebuggerSessions, protectedPage } from './debugger-sessions.ts';
import { interruptible } from './space-queue.ts';
import { checkedFailure, errorCode, failure, integer, string } from './failure.ts';
import { localFailure } from './local-file-guard.ts';
import type { Agent, Space, SpaceRegistry, SpaceTab } from './spaces.ts';
import type { InputGate } from './input-gate.ts';
import type { FirefoxInputGate, SendInput } from './firefox-input.ts';
import type { FirefoxObservation } from './firefox-observation.ts';
import { dialogInTheWay } from './firefox-observation.ts';
import type { Capture } from './capture.ts';
import { captureBetweenPauses } from './firefox-capture.ts';
import { FirefoxNavigation } from './firefox-navigation.ts';
import type { SendFirefoxStep } from './firefox-navigation.ts';

function assertNavigationUrl(url: unknown) {
  string(url, 'URL');
  if (isLocalUrl(url)) throw failure('BAD_REQUEST', LOCAL_URL_MESSAGE);
}

function topNavigation(
  tab: SpaceTab, signal: AbortSignal, waitUntil: 'commit' | 'load',
  fromError: (error: string) => ProtocolFailure | undefined = navigationError,
) {
  const settled = Promise.withResolvers<void>();
  const { tabId } = tab;
  let committed = false;

  const commit = (details: chrome.webNavigation.WebNavigationFramedCallbackDetails) => {
    if (details.tabId !== tabId || details.frameId !== 0) return;
    committed = true;
    if (waitUntil === 'commit') settled.resolve();
  };
  const complete = (details: chrome.webNavigation.WebNavigationFramedCallbackDetails) => {
    if (details.tabId === tabId && details.frameId === 0 && committed) settled.resolve();
  };
  const sameDocument = (details: chrome.webNavigation.WebNavigationFramedCallbackDetails) => {
    if (details.tabId === tabId && details.frameId === 0) settled.resolve();
  };
  const error = (details: chrome.webNavigation.WebNavigationFramedErrorCallbackDetails) => {
    if (details.tabId !== tabId || details.frameId !== 0 || details.error === 'net::ERR_ABORTED') return;
    const failure = fromError(details.error);
    if (failure) settled.reject(failure);
  };
  chrome.webNavigation.onCommitted.addListener(commit);
  chrome.webNavigation.onCompleted.addListener(complete);
  chrome.webNavigation.onHistoryStateUpdated.addListener(sameDocument);
  chrome.webNavigation.onReferenceFragmentUpdated.addListener(sameDocument);
  chrome.webNavigation.onErrorOccurred.addListener(error);
  const ready = interruptible(settled.promise, signal);
  void ready.catch(() => undefined);
  return {
    ready,
    dispose() {
      chrome.webNavigation.onCommitted.removeListener(commit);
      chrome.webNavigation.onCompleted.removeListener(complete);
      chrome.webNavigation.onHistoryStateUpdated.removeListener(sameDocument);
      chrome.webNavigation.onReferenceFragmentUpdated.removeListener(sameDocument);
      chrome.webNavigation.onErrorOccurred.removeListener(error);
    },
  };
}

function navigationError(error: string) {
  return /ERR_CERT_|ERR_SSL_PINNED_KEY/.test(error)
    ? failure('CERT_ERROR', 'Chrome refused the certificate. Hand off so the Person can decide whether to proceed.')
    : failure('CDP_ERROR', `Chrome could not navigate the tab: ${error}.`);
}

export class TabOperations {
  private readonly firefox = debuggerAvailable ? undefined
    : new FirefoxNavigation((tab, context) => this.observation?.watch(tab, context));
  private readonly registry: SpaceRegistry;
  private readonly debuggerSessions: DebuggerSessions;

  private readonly gate: InputGate;
  private readonly capture: Capture;

  private readonly firefoxInput?: FirefoxInputGate;
  private readonly observation?: FirefoxObservation;

  constructor(registry: SpaceRegistry, debuggerSessions: DebuggerSessions, gate: InputGate, capture: Capture, firefoxInput?: FirefoxInputGate,
    observation?: FirefoxObservation) {
    this.firefoxInput = firefoxInput;
    this.observation = observation;
    this.gate = gate;
    this.capture = capture;
    this.registry = registry;
    this.debuggerSessions = debuggerSessions;
  }

  private async onTab<T>(agent: Agent, tabId: number, run: (tab: SpaceTab, signal: AbortSignal) => Promise<T | typeof CUT_SHORT>, options: {
    method?: string; deadlineMs?: number; allowUnmanaged?: boolean; recoverLocal?: boolean; queuedSignal?: AbortSignal;
    closesTab?: boolean;
    /** Fails if the Person pauses the Agent before the command starts. */
    notAfterPause?: boolean;
  } = {}) {
    const tab = await this.registry.getTab(tabId, agent);
    const { space } = tab;
    const { executor } = space.queue;
    const { paused, pauses } = executor;
    let started = false;
    return space.queue.run<T>(() => {
      const decision = this.registry.decision(space, agent);
      if (space.summary.owner === agent.agentKey && space.ownerProof === agent.reconnectProof) {
        tab.lifetime.signal.throwIfAborted();
        if (!options.recoverLocal && (tab.local || tab.blockedLocal)) {
          tab.blockedLocal = false;
          throw localFailure();
        }
      }
      if (options.notAfterPause && !started && decision.kind !== 'reject' && (paused || executor.pauses !== pauses)) throw inputPaused();
      return decision;
    }, async (deadline) => {
      started = true;
      const signals = [deadline, space.commands.signal];
      if (!options.recoverLocal || !tab.local) signals.push(tab.localDocument.signal);
      const signal = AbortSignal.any([...signals, tab.lifetime.signal]);
      await this.debuggerSessions.inspect(tab, options.recoverLocal);
      signal.throwIfAborted();
      this.registry.requireOwner(space, agent);
      if (!options.allowUnmanaged && !tab.managed) {
        throw failure('TAB_NOT_MANAGED', `Tab ${tabId} was opened by the user. Use browser_tabs adopt to manage it.`);
      }
      // Closing the tab ends its lifetime before Chrome acknowledges the close.
      return interruptible(run(tab, signal), options.closesTab ? AbortSignal.any(signals) : signal);
    }, options);
  }

  list(space: Space) {
    return { tabs: this.registry.snapshot(space).tabs };
  }

  async create(space: Space, url?: string, active = true) {
    if (typeof active !== 'boolean') throw failure('BAD_REQUEST', 'active must be a boolean.');
    if (url !== undefined) assertNavigationUrl(url);
    const tab = await chrome.tabs.create({ windowId: space.windowId, url: url ?? 'about:blank', active }).catch(() => {
      throw failure('BAD_REQUEST', 'Chrome did not open the tab. Check the URL and retry.');
    });
    const entry = this.registry.byTab(tab.id!) ?? this.registry.registerTab(space, tab, 'agent', true);
    entry.openedBy = 'agent';
    entry.managed = true;
    entry.info = tab;
    this.registry.changed(space);
    return { ...this.registry.snapshot(space).tabs.find(({ tabId }) => tabId === entry.tabId), tabId: entry.tabId };
  }

  close(agent: Agent, tabId: number) {
    return this.onTab(agent, tabId, async (tab, signal) => {
      if (tab.openedBy === 'user') throw failure('TAB_PROTECTED', `Tab ${tabId} was opened by the user and is protected.`);
      await this.debuggerSessions.inspect(tab);
      await this.registry.mutate(tab.space, agent, signal, () => this.registry.closeTab(tab));
      return { closed: true, spaceId: tab.space.summary.spaceId };
    }, { allowUnmanaged: true, recoverLocal: true, closesTab: true });
  }

  activate(agent: Agent, tabId: number) {
    return this.onTab(agent, tabId, async (tab, signal) => {
      await this.registry.mutate(tab.space, agent, signal, () => chrome.tabs.update(tabId, { active: true }));
      return { tabId, active: true };
    });
  }

  adopt(agent: Agent, tabId: number) {
    return this.onTab(agent, tabId, async (tab) => {
      tab.managed = true;
      this.registry.changed(tab.space);
      return this.registry.snapshot(tab.space).tabs.find((entry) => entry.tabId === tabId)!;
    }, { allowUnmanaged: true });
  }

  cdp(agent: Agent, args: OperationArgs['cdp'], queuedSignal?: AbortSignal) {
    if (args.sessionId !== undefined) string(args.sessionId, 'sessionId');
    if (args.deadlineMs !== undefined) integer(args.deadlineMs, 'deadlineMs');
    if (args.evaluate !== undefined && (args.evaluate !== true || args.method !== 'Runtime.evaluate')) {
      throw failure('BAD_REQUEST', 'The evaluation option requires Runtime.evaluate.');
    }
    if (args.frameId !== undefined) {
      string(args.frameId, 'frameId');
      if (args.method !== 'Runtime.evaluate' || args.sessionId !== undefined) {
        throw failure('BAD_REQUEST', 'frameId is only supported for Runtime.evaluate without sessionId.');
      }
    }
    if (args.method === 'Page.handleJavaScriptDialog') return this.answerDialog(agent, args, queuedSignal);
    return this.onTab(agent, args.tabId,
      (tab, signal) => this.debuggerSessions.command(tab, args.method, args.params, {
        sessionId: args.sessionId, frameId: args.frameId, evaluate: args.evaluate, signal,
      }),
      { method: args.method, deadlineMs: args.deadlineMs, queuedSignal });
  }

  screenshot(agent: Agent, args: OperationArgs['screenshot'], queuedSignal?: AbortSignal) {
    return this.onTab(agent, args.tabId, (tab, signal) => this.firefox ? this.firefoxScreenshot(agent, tab, args, signal)
      : this.capture.capture(tab, args, signal), { method: 'screenshot', deadlineMs: 30_000, queuedSignal });
  }

  /** As a read of the page: nothing of a page the Agent may not see, and nothing taken before a pause. */
  private async firefoxScreenshot(agent: Agent, tab: SpaceTab, args: OperationArgs['screenshot'], signal: AbortSignal) {
    const inspect = () => this.debuggerSessions.inspect(tab);
    const refuse = async () => {
      const url = (await inspect()).url ?? '';
      if (isLocalUrl(url)) throw localFailure();
      // A blank tab, and the extension's own page that a tab is prepared with, show nothing.
      if (url !== 'about:blank' && !url.startsWith(chrome.runtime.getURL('firefox-tab.html') + '#') && !firefoxNavigationUrl(url)) {
        throw failure('PROTECTED_PAGE', 'Firefox protects this page. Open a web page in a new tab.');
      }
    };
    return captureBetweenPauses(tab.space.queue.executor,
      // Waits while the Agent is paused.
      () => this.registry.mutate(tab.space, agent, signal, () => undefined), refuse, async () => {
        if (this.observation!.dialogs.has(tab.tabId)) throw dialogInTheWay();
        return this.capture.capture(tab, args, signal);
      });
  }

  /**
   * What the Person points at in a Firefox tab, while they have control. The Broker looks at the page in its own
   * sandbox, so the page has no part in the answer.
   */
  async pickElement(tab: SpaceTab, point: { x: number; y: number }, signal: AbortSignal, approve: SendFirefoxStep): Promise<ElementPointer | undefined> {
    const still = () => {
      signal.throwIfAborted();
      tab.lifetime.signal.throwIfAborted();
      if (tab.space.summary.control !== 'USER_CONTROL') throw failure('USER_IN_CONTROL', 'The Person no longer has control.');
    };
    const inspect = () => this.debuggerSessions.inspect(tab);
    const step: SendFirefoxStep = async (next) => {
      still();
      return approve(next, signal);
    };
    const context = await this.firefox!.context(tab, await inspect(), step, async (run) => { still(); return run(); }, signal);
    const found = await step<FirefoxPick | null>({ kind: 'pick', context, point }, signal);
    still();
    if (!found) return;
    return {
      id: crypto.randomUUID(), description: pointerDescription(found.kind, found.label, found.address),
      target: { tabId: tab.tabId, frameId: found.frameId, loaderId: found.token, backendNodeId: found.id },
    };
  }

  inputBatch(agent: Agent, args: OperationArgs['input.batch'], queuedSignal?: AbortSignal, approve?: SendFirefoxStep) {
    if (!Array.isArray(args.steps) || !args.steps.length || args.steps.length > 5_000) {
      throw failure('BAD_REQUEST', 'Pass between 1 and 5000 input steps.');
    }
    if (args.label !== undefined) string(args.label, 'input label', 60);
    if (args.deadlineMs !== undefined) integer(args.deadlineMs, 'deadlineMs');
    if (args.documents !== undefined) {
      if (!Array.isArray(args.documents) || args.documents.length > 3) throw failure('BAD_REQUEST', 'Pass up to 3 input documents.');
      for (const { frameId, loaderId, sessionId } of args.documents) {
        string(frameId, 'frameId');
        string(loaderId, 'loaderId');
        if (sessionId !== undefined) string(sessionId, 'sessionId');
      }
    }
    const deadlineMs = args.deadlineMs ?? 10_000;
    const progress: InputProgress = { dispatched: 0, confirmed: 0, total: args.steps.length };
    return this.onTab(agent, args.tabId, async (tab, signal) => {
      const { confirmed } = progress;
      const steps = remainingSteps(args.steps, confirmed, this.firefox !== undefined);
      try {
        const input = { ...args, steps, deadlineMs };
        const receipt = this.firefox
          ? await this.firefoxInput!.batch(agent, tab, input, signal, progress,
            await this.firefoxSender(this.firefox, agent, tab, signal, approve), () => this.debuggerSessions.inspect(tab),
            this.observation!.dialogs)
          : await this.gate.batch(agent, tab, input, signal, progress);
        this.registry.recordActivity(tab.space);
        return receipt;
      } catch (error) {
        if (!isInputPaused(error)) throw error;
        // The page never got a step that was to be sent again.
        progress.dispatched = progress.confirmed;
        // The page can change during the pause, so what has only moved the pointer is aimed again.
        if (args.aimed && args.steps.slice(0, progress.confirmed).every(isPointerMove)) throw error;
        return CUT_SHORT;
      }
    },
      { method: 'input.batch', deadlineMs: deadlineMs + 3_000, queuedSignal, notAfterPause: args.aimed === true }).catch((error: unknown) => {
      // The queue ends an action that waits for Chrome too long, and does not know what has gone out.
      if (errorCode(error) === 'TIMEOUT' && !(error instanceof ProtocolFailure)) {
        if (progress.receipt) return progress.receipt;
        const outcome = inputOutcome({ ...progress, error: { code: 'TIMEOUT', message: 'Chrome did not answer in time.' } });
        if (!outcome.ok) throw new ProtocolFailure(outcome.error);
      }
      // Many ends come from outside the gate, which alone would know how far the action came.
      const ended = checkedFailure(error);
      if (!(ended instanceof ProtocolFailure)) throw error;
      const { code, message, data } = ended;
      throw new ProtocolFailure({
        code, message, data: { ...data, dispatched: progress.dispatched, ...(progress.dragged ? { dragged: true } : {}) },
      });
    });
  }

  /** A JavaScript dialog blocks its page, so the command that answers it cannot wait behind the command that opened it. */
  private async answerDialog(agent: Agent, args: OperationArgs['cdp'], queuedSignal?: AbortSignal) {
    const tab = await this.registry.getTab(args.tabId, agent);
    queuedSignal?.throwIfAborted();
    const { space } = tab;
    const decision = this.registry.decision(space, agent);
    if (decision.kind === 'reject') throw failure(decision.code, decision.message);
    this.registry.requireOwner(space, agent);
    const signal = AbortSignal.any([space.commands.signal, tab.lifetime.signal, AbortSignal.timeout(15_000)]);
    return this.debuggerSessions.command(tab, args.method, args.params, { sessionId: args.sessionId, signal });
  }

  capabilities(agent: Agent, tabId: number, queuedSignal?: AbortSignal) {
    return this.onTab(agent, tabId, async (tab, signal) => {
      const [{ domains }, { input, inputGate }] = await Promise.all([
        this.debuggerSessions.capabilities(tab, signal), this.gate.probe(tab, signal),
      ]);
      return { domains: { ...domains, Input: input }, inputGate };
    }, { deadlineMs: 60_000, queuedSignal });
  }

  navigate(agent: Agent, args: OperationArgs['tabs.navigate'], queuedSignal?: AbortSignal, approve?: SendFirefoxStep) {
    const { url, reload, ignoreCache, tabId, waitUntil = 'load', timeoutMs = 30_000, waitFor } = args;
    if (url !== undefined) {
      assertNavigationUrl(url);
      if (!this.firefox && args.waitUntil === undefined && !/^https?:\/\//i.test(url)) {
        throw failure('BAD_REQUEST', 'The tab navigation fallback accepts only HTTP or HTTPS URLs.');
      }
    }
    if (reload !== undefined && typeof reload !== 'boolean' || (url !== undefined) === (reload === true)) {
      throw failure('BAD_REQUEST', 'Pass exactly one of url or reload.');
    }
    if (ignoreCache !== undefined && typeof ignoreCache !== 'boolean') throw failure('BAD_REQUEST', 'ignoreCache must be a boolean.');
    if (!['load', 'commit', 'none'].includes(waitUntil)) throw failure('BAD_REQUEST', 'Invalid waitUntil option.');
    integer(timeoutMs, 'timeoutMs');
    if (timeoutMs < 0 || timeoutMs > 120_000) throw failure('BAD_REQUEST', 'timeoutMs must be between 0 and 120000.');
    if (waitFor !== undefined) string(waitFor, 'waitFor');
    if (this.firefox) {
      if (!approve) throw failure('EXTENSION_NOT_CONNECTED', 'Firefox navigation needs the Broker.');
      if (url !== undefined && !firefoxNavigationUrl(url)) {
        throw failure('PROTECTED_PAGE', 'Firefox protects this URL. Navigate to a web page.');
      }
      return this.navigateFirefox(this.firefox, agent, args, timeoutMs, approve, queuedSignal);
    }
    if (url !== undefined && protectedPage(url)) throw failure('PROTECTED_PAGE', 'Chrome protects this page. Navigate to a web page.');

    return this.onTab(agent, tabId, async (tab, commandSignal) => {
      const deadline = new AbortController();
      const timeout = pausableTimer(timeoutMs, () => deadline.abort(failure('TIMEOUT', 'Navigation did not finish before the deadline. Check the tab before retrying.')));
      const { executor } = tab.space.queue;
      const followPause = () => { if (executor.paused) timeout.pause(); else timeout.resume(); };
      followPause();
      tab.space.controlChanges.addEventListener('change', followPause);
      const signal = AbortSignal.any([deadline.signal, commandSignal]);
      const events = waitUntil === 'none' && waitFor === undefined ? undefined
        : topNavigation(tab, signal, waitUntil === 'none' ? 'commit' : waitUntil);
      try {
        const info = await this.debuggerSessions.inspect(tab, true);
        const current = pendingTabUrl(info) ?? info.url ?? '';
        const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => undefined);
        signal.throwIfAborted();
        if ((url !== undefined && args.waitUntil === undefined) || protectedPage(current) || isLocalUrl(current)
            || tab.local || tab.blockedLocal || frame?.errorOccurred || current.startsWith('chrome-error:')) {
          if (url === undefined || !/^https?:\/\//i.test(url)) {
            if (isLocalUrl(current) || tab.local || tab.blockedLocal) throw localFailure();
            throw failure('PROTECTED_PAGE', 'Chrome protects this page. Navigate to an HTTP or HTTPS URL.');
          }
          await interruptible(this.registry.mutate(tab.space, agent, signal, () => chrome.tabs.update(tabId, { url })), signal);
          if (waitUntil === 'none' && waitFor === undefined) return { url, loaded: false };
        } else if (waitUntil === 'none') {
          const started = this.registry.mutate<unknown>(tab.space, agent, signal, () => (url === undefined
            ? chrome.tabs.reload(tabId, { bypassCache: ignoreCache ?? false })
            : chrome.tabs.update(tabId, { url }))
            .catch(() => { throw failure('CDP_ERROR', 'Chrome did not start navigation. Check the tab and URL.'); }));
          await interruptible(started, signal);
          if (waitFor === undefined) return { url: url ?? info.url, loaded: false };
        } else {
          const operation = url !== undefined
            ? this.debuggerSessions.command(tab, 'Page.navigate', { url }, { signal })
            : this.debuggerSessions.command(tab, 'Page.reload', { ignoreCache: ignoreCache ?? false }, { signal });
          const result = await interruptible(operation, signal) as { errorText?: string; isDownload?: boolean };
          if (result.errorText && !(result.isDownload && result.errorText === 'net::ERR_ABORTED')) {
            throw navigationError(result.errorText);
          }
          if (result.isDownload) return { url, loaded: false };
        }
        await events?.ready;
        if (waitFor !== undefined) await this.waitForSelector(tab, agent, waitFor, signal);
        this.registry.requireOwner(tab.space, agent);
        const decision = this.registry.decision(tab.space, agent);
        if (decision.kind === 'reject') throw failure(decision.code, decision.message);
        const page = await this.debuggerSessions.inspect(tab);
        return { url: page.url, title: page.title, loaded: page.status === 'complete',
          ...(waitFor === undefined ? {} : { waitFor: { selector: waitFor, matched: true } }) };
      } finally {
        events?.dispose();
        tab.space.controlChanges.removeEventListener('change', followPause);
        timeout.clear();
      }
    }, { deadlineMs: timeoutMs + 1_000, recoverLocal: true, queuedSignal });
  }

  /** A look at a tab, a change to it and a step to Firefox, each only for as long as the Agent may work on it. */
  private firefoxSteps(agent: Agent, tab: SpaceTab, signal: AbortSignal, approve: SendFirefoxStep) {
    const inspect = () => this.debuggerSessions.inspect(tab);
    const mutate = <T>(run: () => T | Promise<T>) => this.registry.mutate(tab.space, agent, signal, run);
    const approved: SendFirefoxStep = async (step) => {
      await inspect();
      return mutate(() => approve(step, signal));
    };
    return { inspect, mutate, approved };
  }

  /** The browsing context of a tab, and steps to it for as long as the Agent may work on it. */
  private async firefoxTarget(
    firefox: FirefoxNavigation, agent: Agent, tab: SpaceTab, signal: AbortSignal, approve: SendFirefoxStep | undefined,
  ) {
    if (!approve) throw failure('EXTENSION_NOT_CONNECTED', 'Working on a Firefox page needs the Broker.');
    const { inspect, mutate, approved } = this.firefoxSteps(agent, tab, signal, approve);
    return { context: await firefox.context(tab, await inspect(), approved, mutate, signal), approved };
  }

  private async firefoxSender(
    firefox: FirefoxNavigation, agent: Agent, tab: SpaceTab, signal: AbortSignal, approve: SendFirefoxStep | undefined,
  ): Promise<SendInput> {
    const { context } = await this.firefoxTarget(firefox, agent, tab, signal, approve);
    // The gate asks for control right before each step, so the step is not held here.
    return (input, frameId, documents, own) => approve!({
      kind: 'input', context, input, ...(frameId === undefined ? {} : { frame: String(frameId) }),
      ...(documents?.length ? { documents } : {}),
    }, own);
  }

  /** Runs a tool's script in one frame of a Firefox tab. What it returns goes from the Broker to the Agent. */
  pageScript(agent: Agent, args: OperationArgs['page.script'], queuedSignal?: AbortSignal, approve?: SendFirefoxStep) {
    const firefox = this.firefox;
    if (!firefox) throw failure('UNSUPPORTED', 'This operation runs page scripts in Firefox.');
    if (args.frameId !== undefined) string(args.frameId, 'frameId');
    return this.onTab(agent, args.tabId, async (tab, signal) => {
      const { context, approved } = await this.firefoxTarget(firefox, agent, tab, signal, approve);
      await approved({ kind: 'script', context, script: args.script, ...(args.frameId ? { frame: args.frameId } : {}) }, signal);
      return {};
      // The script's own deadline comes first, which the Broker keeps.
    }, { deadlineMs: Math.max(60_000, (args.script?.deadlineMs ?? 0) + 5_000), queuedSignal });
  }

  /** Gives a file input of a Firefox tab the files that the MCP server has checked. */
  pageUpload(agent: Agent, args: OperationArgs['page.upload'], queuedSignal?: AbortSignal, approve?: SendFirefoxStep) {
    const firefox = this.firefox;
    if (!firefox) throw failure('UNSUPPORTED', 'This operation gives files to a page in Firefox.');
    if (args.frameId !== undefined) string(args.frameId, 'frameId');
    return this.onTab(agent, args.tabId, async (tab, signal) => {
      const { context, approved } = await this.firefoxTarget(firefox, agent, tab, signal, approve);
      await approved({
        kind: 'upload', context, element: args.element, files: args.files, ...(args.frameId ? { frame: args.frameId } : {}),
      }, signal);
      return {};
    }, { deadlineMs: 60_000, queuedSignal });
  }

  /** As `answerDialog`: what opened the dialog can still wait in the queue. Nothing is asked of the frozen page. */
  async pageDialog(agent: Agent, args: OperationArgs['page.dialog'], queuedSignal?: AbortSignal, approve?: SendFirefoxStep) {
    if (!this.firefox || !approve) throw failure('EXTENSION_NOT_CONNECTED', 'Answering a Firefox dialog needs the Broker.');
    const tab = await this.registry.getTab(args.tabId, agent);
    queuedSignal?.throwIfAborted();
    const { space } = tab;
    const decision = this.registry.decision(space, agent);
    if (decision.kind === 'reject') throw failure(decision.code, decision.message);
    this.registry.requireOwner(space, agent);
    const context = this.firefox.known(tab);
    if (!context) {
      throw failure('BAD_REQUEST', 'browser-pact cannot reach a dialog on this tab. If one is open, ask the Person to answer it.');
    }
    // Firefox says whether a dialog is open: what was heard of one does not outlast Take over or a restart of the Broker.
    const signal = AbortSignal.any([space.commands.signal, tab.lifetime.signal, AbortSignal.timeout(15_000)]);
    const answered = await approve<{ type?: string } | null>(
      { kind: 'dialog', context, accept: args.accept === true, promptText: args.promptText }, signal);
    return answered ?? {};
  }

  /** Has the Broker collect what a Firefox tab does. A tab that shows no web page has done nothing to collect. */
  watchPage(agent: Agent, tabId: number, queuedSignal?: AbortSignal, approve?: SendFirefoxStep) {
    const firefox = this.firefox;
    if (!firefox) throw failure('UNSUPPORTED', 'This operation collects page events in Firefox.');
    return this.onTab(agent, tabId, async (tab, signal) => {
      if (firefox.shows(await this.debuggerSessions.inspect(tab))) await this.firefoxTarget(firefox, agent, tab, signal, approve);
      return {};
    }, { deadlineMs: 60_000, queuedSignal });
  }

  pageSettings(agent: Agent, args: OperationArgs['page.settings'], queuedSignal?: AbortSignal, approve?: SendFirefoxStep) {
    const firefox = this.firefox;
    if (!firefox) throw failure('UNSUPPORTED', 'This operation changes a page in Firefox.');
    if (!approve) throw failure('EXTENSION_NOT_CONNECTED', 'Working on a Firefox page needs the Broker.');
    const { emulation, rules } = args;
    if (!Array.isArray(rules) || rules.some((rule) => typeof rule?.urlPattern !== 'string') || typeof emulation !== 'object') {
      throw failure('BAD_REQUEST', 'Invalid page settings.');
    }
    return this.onTab(agent, args.tabId, async (tab, signal) => {
      const { inspect, mutate, approved } = this.firefoxSteps(agent, tab, signal, approve);
      const context = await firefox.contextToSet(tab, await inspect(), approved, inspect, mutate, signal);
      await approved({ kind: 'settings', context, emulation, rules }, signal);
      return {};
    }, { deadlineMs: 60_000, queuedSignal });
  }

  pageBody(agent: Agent, args: OperationArgs['page.body'], queuedSignal?: AbortSignal, approve?: SendFirefoxStep) {
    const firefox = this.firefox;
    if (!firefox) throw failure('UNSUPPORTED', 'This operation reads a request in Firefox.');
    string(args.requestId, 'requestId');
    if (args.data !== 'request' && args.data !== 'response') throw failure('BAD_REQUEST', 'Invalid body.');
    return this.onTab(agent, args.tabId, async (tab, signal) => {
      const { context, approved } = await this.firefoxTarget(firefox, agent, tab, signal, approve);
      await approved({ kind: 'body', context, request: args.requestId, data: args.data }, signal);
      return {};
    }, { deadlineMs: 60_000, queuedSignal });
  }

  /** Reads a tab's page or frames in Firefox. What is read goes from the Broker to the Agent. */
  read(
    agent: Agent, op: 'tabs.snapshot' | 'tabs.frames', args: OperationArgs['tabs.snapshot'], queuedSignal?: AbortSignal,
    approve?: SendFirefoxStep,
  ) {
    const firefox = this.firefox;
    if (!firefox) throw failure('UNSUPPORTED', 'This operation reads pages in Firefox.');
    if (!approve) throw failure('EXTENSION_NOT_CONNECTED', 'Reading a Firefox page needs the Broker.');
    return this.onTab(agent, args.tabId, async (tab, signal) => {
      const { inspect, mutate, approved } = this.firefoxSteps(agent, tab, signal, approve);
      return firefox.read(tab, op, args, await inspect(), approved, inspect, mutate,
        () => tab.space.queue.executor.pauses, signal);
    }, { deadlineMs: 60_000, queuedSignal });
  }

  private navigateFirefox(
    firefox: FirefoxNavigation, agent: Agent, args: OperationArgs['tabs.navigate'], timeoutMs: number,
    approve: SendFirefoxStep, queuedSignal?: AbortSignal,
  ) {
    return this.onTab(agent, args.tabId, async (tab, commandSignal) => {
      const { space } = tab;
      const deadline = new AbortController();
      const timeout = pausableTimer(timeoutMs, () => deadline.abort(
        failure('TIMEOUT', 'Navigation did not finish before the deadline. Check the tab before retrying.')));
      const followPause = () => { if (space.queue.executor.paused) timeout.pause(); else timeout.resume(); };
      followPause();
      space.controlChanges.addEventListener('change', followPause);
      const signal = AbortSignal.any([deadline.signal, commandSignal]);
      const { inspect, mutate, approved } = this.firefoxSteps(agent, tab, signal, approve);
      const observe = (wait: 'commit' | 'load') => topNavigation(tab, signal, wait,
        (error) => /NS_BINDING_ABORTED|\b2152398850\b/.test(error)
          ? undefined : failure('INTERNAL', `Firefox could not navigate the tab: ${error}.`));
      try {
        const dialogs = this.observation!.dialogs;
        if (dialogs.has(tab.tabId)) throw dialogInTheWay();
        const current = await inspect();
        // A dialog of the page that is left or of the one that loads holds the navigation until it is answered.
        const stop = new AbortController();
        try {
          return await Promise.race([
            firefox.navigate(tab, args, current, approved, inspect, mutate, AbortSignal.any([signal, stop.signal]), observe),
            dialogs.opened(tab.tabId, stop.signal).then(async () => ({ url: (await inspect()).url ?? '', loaded: false })),
          ]);
        } finally {
          stop.abort();
        }
      } finally {
        timeout.clear();
        space.controlChanges.removeEventListener('change', followPause);
      }
    }, { deadlineMs: timeoutMs + 1_000, queuedSignal });
  }

  private async waitForSelector(tab: SpaceTab, agent: Agent, selector: string, signal: AbortSignal) {
    const expression = `(() => {
      try {
        const node = document.querySelector(${JSON.stringify(selector)});
        return Boolean(node && node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
      } catch { return 'invalid'; }
    })()`;
    for (;;) {
      signal.throwIfAborted();
      const decision = this.registry.decision(tab.space, agent);
      if (decision.kind === 'reject') throw failure(decision.code, decision.message);
      const result = await interruptible(this.debuggerSessions.command(tab, 'Runtime.evaluate', {
        expression, returnByValue: true,
      }, { signal }), signal) as { result?: { value?: unknown } };
      if (result.result?.value === 'invalid') throw failure('BAD_REQUEST', 'waitFor must be a valid CSS selector.');
      if (result.result?.value === true) return;
      await interruptible(new Promise((resolve) => setTimeout(resolve, 50)), signal);
    }
  }
}
