import type { GateDecision } from './control.ts';
import type { ErrorCode } from './protocol.ts';

export const PAUSE_TIMEOUT_MS = 120_000;
const COMMAND_TIMEOUT_MS = 45_000;
const MIN_DEADLINE_MS = 1_000;
const MAX_DEADLINE_MS = 300_000;

const BYPASS_METHODS = new Set([
  'Fetch.continueRequest',
  'Fetch.continueWithAuth',
  'Fetch.continueResponse',
  'Fetch.fulfillRequest',
  'Fetch.failRequest',
  'Debugger.resume',
  'Debugger.stepOver',
  'Debugger.stepInto',
  'Debugger.stepOut',
  'Debugger.evaluateOnCallFrame',
  'Page.handleJavaScriptDialog',
  'Runtime.getProperties',
  'Runtime.terminateExecution',
]);

interface ExecutorOptions {
  gate: (agent: string) => GateDecision;
  pauseTimeoutMs?: number;
}

/** What a command gives back when a pause cut it short. It keeps its place in the queue, and runs again after Resume. */
export const CUT_SHORT = Symbol('cut short');

interface Command<T> {
  agent: string;
  method?: string;
  deadlineMs?: number;
  /** Ends a command that waits. One that is at work goes on, but does not run again after a pause. */
  queuedSignal?: AbortSignal;
  run: () => T | typeof CUT_SHORT | PromiseLike<T | typeof CUT_SHORT>;
}

interface Job {
  start: () => Promise<void>;
  reject: (error: unknown) => void;
}

interface AgentJob extends Job {
  agent: string;
  /** Runs from the start of a pause, or from when the command came if that was later, whether it waits or is at work. */
  pauseTimer?: ReturnType<typeof setTimeout>;
  /** Of a command that is at work. */
  deadline?: ReturnType<typeof pausableTimer>;
}

function commandError(code: ErrorCode, message: string) {
  return Object.assign(new Error(message), { code });
}

/** A timer that stands still between `pause` and `resume`. */
export function pausableTimer(ms: number, run: () => void) {
  let left = ms;
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const resume = () => {
    if (timer !== undefined) return;
    startedAt = Date.now();
    timer = setTimeout(run, left);
  };
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  resume();
  return {
    resume, clear,
    pause() {
      if (timer === undefined) return;
      clear();
      left = Math.max(0, left - (Date.now() - startedAt));
    },
  };
}

export class SpaceExecutor {
  readonly #gate: ExecutorOptions['gate'];
  readonly #pauseTimeoutMs: number;
  /** All commands without an answer. */
  readonly #jobs = new Set<AgentJob>();
  #queue = new Set<AgentJob>();
  readonly #bypass = new Set<AgentJob>();
  readonly #exclusive = new Set<Job>();
  #running: 'command' | 'exclusive' | null = null;
  #activeBypass = 0;
  #paused = false;
  #pauses = 0;

  constructor({ gate, pauseTimeoutMs = PAUSE_TIMEOUT_MS }: ExecutorOptions) {
    this.#gate = gate;
    this.#pauseTimeoutMs = pauseTimeoutMs;
  }

  get paused() { return this.#paused; }
  /** How often the Person has paused the Agent. */
  get pauses() { return this.#pauses; }

  /** Commands that are at work go on during a pause, but its time does not count for their deadlines. */
  setPaused(paused: boolean): void {
    if (paused === this.#paused) return;
    this.#paused = paused;
    if (paused) this.#pauses += 1;
    for (const job of this.#jobs) {
      if (paused) {
        job.deadline?.pause();
        this.#limitPause(job);
      } else {
        job.deadline?.resume();
        clearTimeout(job.pauseTimer);
      }
    }
  }

  #limitPause(job: AgentJob) {
    job.pauseTimer = setTimeout(() => {
      job.reject(commandError('AGENT_PAUSED_TIMEOUT', `The human paused the agent and did not resume within ${this.#pauseTimeoutMs} ms.`));
      this.#drain();
    }, this.#pauseTimeoutMs);
  }

  enqueue<T>({ agent, method, deadlineMs, queuedSignal, run }: Command<T>): Promise<T> {
    if (queuedSignal?.aborted) return Promise.reject(queuedSignal.reason);
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    const limitMs = deadlineMs === undefined || Number.isNaN(deadlineMs)
      ? COMMAND_TIMEOUT_MS
      : Math.min(MAX_DEADLINE_MS, Math.max(MIN_DEADLINE_MS, deadlineMs));
    const cancel = () => {
      if (!this.#queue.has(job) && !this.#bypass.has(job)) return;
      job.reject(queuedSignal!.reason);
      this.notify();
    };
    const end = () => {
      this.#jobs.delete(job);
      this.#queue.delete(job);
      this.#bypass.delete(job);
      clearTimeout(job.pauseTimer);
      queuedSignal?.removeEventListener('abort', cancel);
    };
    const job: AgentJob = {
      agent,
      reject: (error) => { end(); reject(error); },
      start: async () => {
        const deadline = pausableTimer(limitMs, () => job.reject(
          commandError('TIMEOUT', `The command did not finish within ${limitMs} ms. Check the page before retrying.`)));
        if (this.#paused) deadline.pause();
        job.deadline = deadline;
        try {
          // The promise is there for the timers, which end a command that is at work too.
          const result = await Promise.race([run(), promise]);
          if (result !== CUT_SHORT) {
            end();
            resolve(result as T);
          } else {
            queuedSignal?.throwIfAborted();
            this.#queue = new Set([job, ...this.#queue]);
          }
        } catch (error) {
          job.reject(error);
        } finally {
          deadline.clear();
          job.deadline = undefined;
        }
      },
    };
    queuedSignal?.addEventListener('abort', cancel, { once: true });
    this.#jobs.add(job);
    if (this.#paused) this.#limitPause(job);
    if (method !== undefined && BYPASS_METHODS.has(method)) {
      this.#bypass.add(job);
      this.#drainBypass();
    } else {
      this.#queue.add(job);
      this.#drain();
    }
    return promise;
  }

  exclusive<T>(run: () => T | PromiseLike<T>): Promise<T> {
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    this.#exclusive.add({ reject, start: async () => { try { resolve(await run()); } catch (error) { reject(error); } } });
    this.#drain();
    return promise;
  }

  notify(): void {
    this.#drain();
    this.#drainBypass();
  }

  cancelQueued(code: ErrorCode, message: string): void {
    for (const job of [...this.#queue, ...this.#bypass, ...this.#exclusive]) job.reject(commandError(code, message));
    this.#exclusive.clear();
  }

  /** Starts the command, or ends it if it may not run. False if it has to wait for Resume. */
  #tryStart(job: AgentJob, queue: Set<AgentJob>, start: (job: Job) => void): boolean {
    try {
      const decision = this.#gate(job.agent);
      if (decision.kind === 'wait') return false;
      if (decision.kind === 'reject') throw commandError(decision.code, decision.message);
    } catch (error) {
      job.reject(error);
      return true;
    }
    queue.delete(job);
    start(job);
    return true;
  }

  #drain(): void {
    if (this.#running !== null) return;

    const exclusive = this.#exclusive.values().next().value;
    if (exclusive) {
      if (this.#activeBypass === 0) {
        this.#exclusive.delete(exclusive);
        this.#start(exclusive, 'exclusive');
      }
      return;
    }

    for (const job of this.#queue) {
      const removed = this.#tryStart(job, this.#queue, (ready) => this.#start(ready, 'command'));
      if (!removed || this.#running !== null) return;
    }
  }

  #start(job: Job, kind: 'command' | 'exclusive'): void {
    this.#running = kind;
    void job.start().then(() => {
      this.#running = null;
      if (kind === 'exclusive') this.notify();
      else this.#drain();
    });
  }

  #drainBypass(): void {
    for (const job of this.#bypass) {
      if (this.#running === 'exclusive') return;
      this.#tryStart(job, this.#bypass, (ready) => {
        this.#activeBypass += 1;
        void ready.start().then(() => {
          this.#activeBypass -= 1;
          this.#drain();
        });
      });
    }
  }
}
