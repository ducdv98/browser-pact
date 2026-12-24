import { failure, string } from './failure.ts';
import type { Agent } from './spaces.ts';

const cancelled = failure('STOPPED', 'This script run or request has ended.');

interface ActiveRun {
  controller: AbortController;
  requests: number;
}

interface AgentRuns {
  active: Map<string, ActiveRun>;
  ended: Set<string>;
}

export class RunRequests {
  private readonly agents = new WeakMap<Agent, AgentRuns>();

  private runs(agent: Agent) {
    let runs = this.agents.get(agent);
    if (!runs) {
      runs = { active: new Map(), ended: new Set() };
      this.agents.set(agent, runs);
    }
    return runs;
  }

  async request<T>(agent: Agent, runId: string | undefined, use: (signal?: AbortSignal) => Promise<T>) {
    if (runId === undefined) return use();
    string(runId, 'runId', 100);
    const { active, ended } = this.runs(agent);
    if (ended.has(runId)) throw cancelled;
    let run = active.get(runId);
    if (!run) {
      run = { controller: new AbortController(), requests: 0 };
      active.set(runId, run);
    }
    run.requests++;
    try {
      run.controller.signal.throwIfAborted();
      return await use(run.controller.signal);
    } finally {
      if (--run.requests === 0) active.delete(runId);
    }
  }

  cancel(agent: Agent, runId: string) {
    string(runId, 'runId', 100);
    const { active, ended } = this.runs(agent);
    ended.add(runId);
    active.get(runId)?.controller.abort(cancelled);
    // Queued commands retain their aborted signal after a tombstone ages out.
    if (ended.size > 4096) ended.delete(ended.values().next().value!);
    return { ok: true };
  }
}
