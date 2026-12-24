import type { GateDecision } from '../../../shared/control.ts';
import { type CUT_SHORT, SpaceExecutor } from '../../../shared/executor.ts';

export function interruptible<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export class SpaceQueue {
  private nextJob = 0;
  private readonly gates = new Map<string, () => GateDecision>();
  readonly executor = new SpaceExecutor({ gate: (job) => this.gates.get(job)!() });

  async run<T>(gate: () => GateDecision, run: (signal: AbortSignal) => T | Promise<T | typeof CUT_SHORT>, options: {
    method?: string; deadlineMs?: number; queuedSignal?: AbortSignal;
  } = {}) {
    const job = String(++this.nextJob);
    this.gates.set(job, gate);
    const controller = new AbortController();
    try {
      return await this.executor.enqueue<T>({ ...options, agent: job, run: () => run(controller.signal) });
    } catch (error) {
      controller.abort(error);
      throw error;
    } finally {
      this.gates.delete(job);
    }
  }
}
