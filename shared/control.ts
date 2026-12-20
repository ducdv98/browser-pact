import type { ControlSnapshot, ErrorCode } from './protocol.ts';

export type { ControlSnapshot } from './protocol.ts';

export type ControlEvent =
  | {
    type: 'AGENT_CLAIM' | 'AGENT_RELEASE' | 'AGENT_RESUME' | 'AGENT_DISCONNECTED'
      | 'AGENT_RECONNECTED' | 'HUMAN_ASSIGN';
    agent: string;
  }
  | { type: 'AGENT_HANDOFF'; agent: string; reason?: string }
  | { type: 'HUMAN_TAKEOVER' | 'HUMAN_GIVE_BACK' | 'HUMAN_PAUSE' | 'HUMAN_RESUME' | 'HUMAN_STOP' };

export type GateDecision =
  | { kind: 'run' }
  | { kind: 'wait' }
  | { kind: 'reject'; code: ErrorCode; message: string };

const NOT_OWNER_MESSAGE = 'This agent does not own the space. Use space_claim first.';

function fail(code: ErrorCode, message: string): never {
  throw Object.assign(new Error(message), { code });
}

export function initialControl(owner: string | null = null): ControlSnapshot {
  return {
    control: owner === null ? 'USER_CONTROL' : 'AGENT_CONTROL',
    owner,
    ownerConnected: owner !== null,
    userReason: owner === null ? 'unclaimed' : null,
    actionRequired: null,
  };
}

export function shieldActive(snapshot: ControlSnapshot): boolean {
  return snapshot.control === 'AGENT_CONTROL' || snapshot.control === 'AGENT_PAUSED';
}

export function agentHolds(snapshot: ControlSnapshot): boolean {
  return snapshot.ownerConnected && (
    shieldActive(snapshot) || (
      snapshot.control === 'USER_CONTROL'
      && (snapshot.userReason === 'handoff' || snapshot.userReason === 'takeover')
    )
  );
}

export function transition(snapshot: ControlSnapshot, event: ControlEvent): ControlSnapshot {
  const { control, owner, ownerConnected, userReason } = snapshot;

  switch (event.type) {
    case 'AGENT_CLAIM':
      if (control === 'USER_CONTROL' && userReason === 'takeover') {
        fail('USER_IN_CONTROL', 'The human took over this space; wait until they give control back.');
      }
      if (owner === event.agent && shieldActive(snapshot)) {
        return { ...snapshot, ownerConnected: true };
      }
      if (owner !== event.agent && owner !== null && ownerConnected) {
        fail('NOT_OWNER', 'This space is owned by another connected agent.');
      }
      return initialControl(event.agent);

    case 'AGENT_RELEASE':
      if (owner !== event.agent) fail('NOT_OWNER', NOT_OWNER_MESSAGE);
      return { ...initialControl(), userReason: 'released' };

    case 'AGENT_HANDOFF':
      if (owner !== event.agent) fail('NOT_OWNER', NOT_OWNER_MESSAGE);
      if (!shieldActive(snapshot)) fail('USER_IN_CONTROL', 'The space is not under agent control.');
      return {
        ...snapshot,
        control: 'USER_CONTROL',
        userReason: 'handoff',
        actionRequired: event.reason || 'The agent needs your action',
      };

    case 'AGENT_RESUME':
      if (owner !== event.agent) fail('NOT_OWNER', NOT_OWNER_MESSAGE);
      if (control === 'AGENT_CONTROL') return snapshot;
      if (control === 'USER_CONTROL' && userReason === 'handoff') return initialControl(event.agent);
      if (control === 'AGENT_PAUSED') {
        fail('USER_IN_CONTROL', 'The human paused the agent; wait for Resume.');
      }
      fail('USER_IN_CONTROL', 'The human controls this space; wait until they give control back.');

    case 'AGENT_DISCONNECTED':
      if (owner !== event.agent) return snapshot;
      if (shieldActive(snapshot)) {
        return {
          ...snapshot,
          control: 'USER_CONTROL',
          ownerConnected: false,
          userReason: 'agent-disconnected',
          actionRequired: null,
        };
      }
      return { ...snapshot, ownerConnected: false };

    case 'AGENT_RECONNECTED':
      return owner === event.agent ? { ...snapshot, ownerConnected: true } : snapshot;

    case 'HUMAN_TAKEOVER':
      if (control === 'USER_CONTROL') return snapshot;
      if (control === 'STOPPED') fail('STOPPED', 'The agent was stopped; there is nothing to take over.');
      return { ...snapshot, control: 'USER_CONTROL', userReason: 'takeover', actionRequired: null };

    case 'HUMAN_GIVE_BACK':
      if (control !== 'USER_CONTROL') fail('BAD_REQUEST', 'The user does not control this space.');
      if (owner === null) fail('BAD_REQUEST', 'No agent owns this space; assign one first.');
      if (!ownerConnected) fail('BAD_REQUEST', 'The owning agent is disconnected.');
      return initialControl(owner);

    case 'HUMAN_PAUSE':
      if (control === 'AGENT_PAUSED') return snapshot;
      if (control !== 'AGENT_CONTROL') fail('BAD_REQUEST', 'The space is not under agent control.');
      return { ...snapshot, control: 'AGENT_PAUSED' };

    case 'HUMAN_RESUME':
      if (control === 'AGENT_CONTROL') return snapshot;
      if (control !== 'AGENT_PAUSED') fail('BAD_REQUEST', 'The agent is not paused.');
      return { ...snapshot, control: 'AGENT_CONTROL' };

    case 'HUMAN_STOP':
      return { ...initialControl(), control: 'STOPPED', userReason: null };

    case 'HUMAN_ASSIGN':
      return initialControl(event.agent);
  }
}

export function gate(snapshot: ControlSnapshot, agent: string): GateDecision {
  if (snapshot.owner !== agent) {
    if (snapshot.control === 'STOPPED') {
      return {
        kind: 'reject',
        code: 'STOPPED',
        message: 'The human stopped the agent in this space. Claim it again only if the user asks.',
      };
    }
    return { kind: 'reject', code: 'NOT_OWNER', message: NOT_OWNER_MESSAGE };
  }

  switch (snapshot.control) {
    case 'AGENT_CONTROL':
      return { kind: 'run' };
    case 'AGENT_PAUSED':
      return { kind: 'wait' };
    case 'USER_CONTROL':
      return {
        kind: 'reject',
        code: 'USER_IN_CONTROL',
        message: snapshot.userReason === 'handoff'
          ? 'Control is with the user (hand-off). Wait for space_wait_for_control or resume only when the user says so.'
          : 'The human has control of this space. This is a hard stop: do not retry; wait until they give control back.',
      };
    case 'STOPPED':
      return { kind: 'reject', code: 'STOPPED', message: 'The agent was stopped.' };
  }
}
