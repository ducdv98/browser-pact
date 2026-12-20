import type { GateDecision } from '../../../shared/control.ts';
import { SpaceExecutor } from '../../../shared/executor.ts';

export class SpaceQueue {
  private nextJob = 0;
  private readonly gates = new Map<string, () => GateDecision>();
  readonly executor = new SpaceExecutor({ gate: (job) => this.gates.get(job)!() });

  async run<T>(gate: () => GateDecision, run: (signal: AbortSignal) => T | Promise<T>, options: {
    method?: string; deadlineMs?: number;
  } = {}) {
    const job = String(++this.nextJob);
    this.gates.set(job, gate);
    const controller = new AbortController();
    try {
      return await this.executor.enqueue({ ...options, agent: job, run: () => run(controller.signal) });
    } catch (error) {
      controller.abort(error);
      throw error;
    } finally {
      this.gates.delete(job);
    }
  }
}
