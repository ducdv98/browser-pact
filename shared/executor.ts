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

interface Command<T> {
  agent: string;
  method?: string;
  deadlineMs?: number;
  queuedSignal?: AbortSignal;
  run: () => T | PromiseLike<T>;
}

interface Job {
  start: () => Promise<void>;
  reject: (error: unknown) => void;
}

interface AgentJob extends Job {
  agent: string;
  pauseTimer?: ReturnType<typeof setTimeout>;
  stopWatching?: () => void;
  queuedSignal?: AbortSignal;
}

/** Counts down only while the Agent may work. A pause that lasts too long ends the command too. */
interface Countdown { pause(): void; resume(): void }

function commandError(code: ErrorCode, message: string) {
  return Object.assign(new Error(message), { code });
}

function createJob<T>(run: () => T | PromiseLike<T>) {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const job: Job = {
    async start() {
      try {
        resolve(await run());
      } catch (error) {
        reject(error);
      }
    },
    reject,
  };
  return { job, promise };
}

const pausedTooLong = (ms: number) => commandError(
  'AGENT_PAUSED_TIMEOUT', `The human paused the agent and did not resume within ${ms} ms.`);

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

async function runWithDeadline<T>(
  run: Command<T>['run'], requested = COMMAND_TIMEOUT_MS, pauseTimeoutMs: number, watch: (countdown: Countdown) => () => void,
): Promise<T> {
  const deadlineMs = Number.isNaN(requested)
    ? COMMAND_TIMEOUT_MS
    : Math.min(MAX_DEADLINE_MS, Math.max(MIN_DEADLINE_MS, requested));
  const { promise: ended, reject } = Promise.withResolvers<never>();
  const timer = pausableTimer(deadlineMs, () => {
    reject(commandError('TIMEOUT', `The command did not finish within ${deadlineMs} ms. Check the page before retrying.`));
  });
  let pauseTimer: ReturnType<typeof setTimeout> | undefined;
  const unwatch = watch({
    pause() {
      timer.pause();
      pauseTimer ??= setTimeout(() => reject(pausedTooLong(pauseTimeoutMs)), pauseTimeoutMs);
    },
    resume() {
      timer.resume();
      clearTimeout(pauseTimer);
      pauseTimer = undefined;
    },
  });

  try {
    return await Promise.race([run(), ended]);
  } finally {
    unwatch();
    timer.clear();
    clearTimeout(pauseTimer);
  }
}

export class SpaceExecutor {
  readonly #gate: ExecutorOptions['gate'];
  readonly #pauseTimeoutMs: number;
  readonly #queue = new Set<AgentJob>();
  readonly #bypass = new Set<AgentJob>();
  readonly #exclusive = new Set<Job>();
  #running: 'command' | 'exclusive' | null = null;
  #activeBypass = 0;
  #paused = false;
  #pauses = 0;
  readonly #countdowns = new Set<Countdown>();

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
    for (const countdown of this.#countdowns) {
      if (paused) countdown.pause();
      else countdown.resume();
    }
  }

  #watchPauses(countdown: Countdown) {
    this.#countdowns.add(countdown);
    if (this.#paused) countdown.pause();
    return () => { this.#countdowns.delete(countdown); };
  }

  enqueue<T>({ agent, method, deadlineMs, queuedSignal, run }: Command<T>): Promise<T> {
    if (queuedSignal?.aborted) return Promise.reject(queuedSignal.reason);
    const { job, promise } = createJob(() => runWithDeadline(run, deadlineMs, this.#pauseTimeoutMs, (countdown) => this.#watchPauses(countdown)));
    const command: AgentJob = { ...job, agent, queuedSignal };
    const bypass = method !== undefined && BYPASS_METHODS.has(method);
    const queue = bypass ? this.#bypass : this.#queue;
    if (queuedSignal) {
      const cancel = () => {
        this.#remove(command, queue);
        command.reject(queuedSignal.reason);
        this.notify();
      };
      queuedSignal.addEventListener('abort', cancel, { once: true });
      command.stopWatching = () => queuedSignal.removeEventListener('abort', cancel);
    }
    queue.add(command);
    if (bypass) {
      this.#drainBypass();
    } else {
      this.#drain();
    }
    return promise;
  }

  exclusive<T>(run: () => T | PromiseLike<T>): Promise<T> {
    const { job, promise } = createJob(run);
    this.#exclusive.add(job);
    this.#drain();
    return promise;
  }

  notify(): void {
    this.#drain(true);
    this.#drainBypass(true);
  }

  cancelQueued(code: ErrorCode, message: string): void {
    for (const queue of [this.#queue, this.#bypass]) {
      for (const job of queue) {
        this.#remove(job, queue);
        job.reject(commandError(code, message));
      }
    }
    for (const job of this.#exclusive) job.reject(commandError(code, message));
    this.#exclusive.clear();
  }

  #remove(job: AgentJob, queue: Set<AgentJob>): void {
    queue.delete(job);
    clearTimeout(job.pauseTimer);
    job.stopWatching?.();
  }

  #tryStart(job: AgentJob, queue: Set<AgentJob>, start: (job: Job) => void): boolean {
    try {
      job.queuedSignal?.throwIfAborted();
      const decision = this.#gate(job.agent);
      if (decision.kind === 'wait') {
        job.pauseTimer ??= setTimeout(() => {
          this.#remove(job, queue);
          job.reject(pausedTooLong(this.#pauseTimeoutMs));
          this.#drain();
        }, this.#pauseTimeoutMs);
        return false;
      }
      if (decision.kind === 'reject') throw commandError(decision.code, decision.message);
      this.#remove(job, queue);
      start(job);
    } catch (error) {
      this.#remove(job, queue);
      job.reject(error);
    }
    return true;
  }

  #drain(recheckPaused = false): void {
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
      if (job.pauseTimer !== undefined && !recheckPaused) return;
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

  #drainBypass(recheckPaused = false): void {
    for (const job of this.#bypass) {
      if (this.#running === 'exclusive') return;
      if (job.pauseTimer !== undefined && !recheckPaused) continue;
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
