import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-expect-error Phase 1 provides shared/control.ts.
import { transition } from '../../shared/control.ts';

interface ControlSnapshot {
  control: 'USER_CONTROL' | 'AGENT_CONTROL' | 'AGENT_PAUSED' | 'STOPPED';
  owner: string | null;
  ownerConnected: boolean;
  userReason: 'unclaimed' | 'takeover' | 'handoff' | 'released' | 'agent-disconnected' | null;
  actionRequired: string | null;
}

type ControlEvent =
  | {
    type: 'AGENT_CLAIM' | 'AGENT_RELEASE' | 'AGENT_RESUME' | 'AGENT_DISCONNECTED' |
      'AGENT_RECONNECTED' | 'HUMAN_ASSIGN';
    agent: string;
  }
  | { type: 'AGENT_HANDOFF'; agent: string; reason?: string }
  | { type: 'HUMAN_TAKEOVER' | 'HUMAN_GIVE_BACK' | 'HUMAN_PAUSE' | 'HUMAN_RESUME' | 'HUMAN_STOP' };

type TransitionCase = {
  name: string;
  before: ControlSnapshot;
  event: ControlEvent;
} & (
  | { after: ControlSnapshot }
  | { error: { code: 'BAD_REQUEST' | 'NOT_OWNER' | 'STOPPED' | 'USER_IN_CONTROL'; message?: string } }
);

const agentA = 'agent-a';
const agentB = 'agent-b';
const handoffReason = 'Choose a delivery date';

const unclaimed = {
  control: 'USER_CONTROL',
  owner: null,
  ownerConnected: false,
  userReason: 'unclaimed',
  actionRequired: null,
} satisfies ControlSnapshot;

const agentControl = {
  control: 'AGENT_CONTROL',
  owner: agentA,
  ownerConnected: true,
  userReason: null,
  actionRequired: null,
} satisfies ControlSnapshot;

const agentBControl = { ...agentControl, owner: agentB } satisfies ControlSnapshot;
const paused = { ...agentControl, control: 'AGENT_PAUSED' } satisfies ControlSnapshot;
const takeover = {
  ...agentControl,
  control: 'USER_CONTROL',
  userReason: 'takeover',
} satisfies ControlSnapshot;
const disconnectedTakeover = { ...takeover, ownerConnected: false } satisfies ControlSnapshot;
const handoff = {
  ...agentControl,
  control: 'USER_CONTROL',
  userReason: 'handoff',
  actionRequired: handoffReason,
} satisfies ControlSnapshot;
const disconnected = {
  ...agentControl,
  control: 'USER_CONTROL',
  ownerConnected: false,
  userReason: 'agent-disconnected',
} satisfies ControlSnapshot;
const released = { ...unclaimed, userReason: 'released' } satisfies ControlSnapshot;
const stopped = { ...unclaimed, control: 'STOPPED', userReason: null } satisfies ControlSnapshot;

const takeoverError = {
  code: 'USER_IN_CONTROL',
  message: 'The human took over this space; wait until they give control back.',
} as const;

const cases: TransitionCase[] = [
  {
    name: 'the connected owner cannot claim after Take over',
    before: takeover,
    event: { type: 'AGENT_CLAIM', agent: agentA },
    error: takeoverError,
  },
  {
    name: 'another agent cannot claim after Take over while the owner is connected',
    before: takeover,
    event: { type: 'AGENT_CLAIM', agent: agentB },
    error: takeoverError,
  },
  {
    name: 'the disconnected owner cannot claim after Take over',
    before: disconnectedTakeover,
    event: { type: 'AGENT_CLAIM', agent: agentA },
    error: takeoverError,
  },
  {
    name: 'another agent cannot claim after Take over when the owner disconnected',
    before: disconnectedTakeover,
    event: { type: 'AGENT_CLAIM', agent: agentB },
    error: takeoverError,
  },
  {
    name: 'the owner already in control can claim and stays in control',
    before: agentControl,
    event: { type: 'AGENT_CLAIM', agent: agentA },
    after: agentControl,
  },
  {
    name: 'an owner claim preserves Pause and marks the owner connected',
    before: { ...paused, ownerConnected: false },
    event: { type: 'AGENT_CLAIM', agent: agentA },
    after: paused,
  },
  {
    name: 'the owner can claim after handing off',
    before: handoff,
    event: { type: 'AGENT_CLAIM', agent: agentA },
    after: agentControl,
  },
  {
    name: 'the owner can explicitly claim after reconnecting',
    before: { ...disconnected, ownerConnected: true },
    event: { type: 'AGENT_CLAIM', agent: agentA },
    after: agentControl,
  },
  {
    name: 'another agent cannot claim from a connected owner',
    before: agentControl,
    event: { type: 'AGENT_CLAIM', agent: agentB },
    error: { code: 'NOT_OWNER', message: 'This space is owned by another connected agent.' },
  },
  {
    name: 'an agent can claim an unclaimed Space',
    before: unclaimed,
    event: { type: 'AGENT_CLAIM', agent: agentA },
    after: agentControl,
  },
  {
    name: 'an agent can claim after another owner disconnected',
    before: disconnected,
    event: { type: 'AGENT_CLAIM', agent: agentB },
    after: agentBControl,
  },
  {
    name: 'an agent can explicitly claim a stopped Space',
    before: stopped,
    event: { type: 'AGENT_CLAIM', agent: agentA },
    after: agentControl,
  },
  {
    name: 'a non-owner cannot release the Space',
    before: agentControl,
    event: { type: 'AGENT_RELEASE', agent: agentB },
    error: { code: 'NOT_OWNER' },
  },
  {
    name: 'release clears the owner and hand-off details',
    before: handoff,
    event: { type: 'AGENT_RELEASE', agent: agentA },
    after: released,
  },
  {
    name: 'a non-owner cannot hand off the Space',
    before: agentControl,
    event: { type: 'AGENT_HANDOFF', agent: agentB, reason: handoffReason },
    error: { code: 'NOT_OWNER' },
  },
  {
    name: 'the owner cannot hand off while the Person controls the Space',
    before: takeover,
    event: { type: 'AGENT_HANDOFF', agent: agentA, reason: handoffReason },
    error: { code: 'USER_IN_CONTROL', message: 'The space is not under agent control.' },
  },
  {
    name: 'hand-off uses the supplied reason and preserves the owner',
    before: agentControl,
    event: { type: 'AGENT_HANDOFF', agent: agentA, reason: handoffReason },
    after: handoff,
  },
  {
    name: 'hand-off from Pause uses the default reason when none is supplied',
    before: paused,
    event: { type: 'AGENT_HANDOFF', agent: agentA },
    after: { ...handoff, actionRequired: 'The agent needs your action' },
  },
  {
    name: 'a non-owner cannot resume the Space',
    before: handoff,
    event: { type: 'AGENT_RESUME', agent: agentB },
    error: { code: 'NOT_OWNER' },
  },
  {
    name: 'owner resume leaves agent control unchanged',
    before: agentControl,
    event: { type: 'AGENT_RESUME', agent: agentA },
    after: agentControl,
  },
  {
    name: 'the owner can resume from hand-off',
    before: handoff,
    event: { type: 'AGENT_RESUME', agent: agentA },
    after: agentControl,
  },
  {
    name: 'the owner cannot resume from Pause',
    before: paused,
    event: { type: 'AGENT_RESUME', agent: agentA },
    error: {
      code: 'USER_IN_CONTROL',
      message: 'The human paused the agent; wait for Resume.',
    },
  },
  {
    name: 'the owner cannot resume after Take over',
    before: takeover,
    event: { type: 'AGENT_RESUME', agent: agentA },
    error: {
      code: 'USER_IN_CONTROL',
      message: 'The human controls this space; wait until they give control back.',
    },
  },
  {
    name: 'disconnecting a non-owner leaves the snapshot unchanged',
    before: agentControl,
    event: { type: 'AGENT_DISCONNECTED', agent: agentB },
    after: agentControl,
  },
  {
    name: 'disconnecting the owner in agent control gives the Person control',
    before: agentControl,
    event: { type: 'AGENT_DISCONNECTED', agent: agentA },
    after: disconnected,
  },
  {
    name: 'disconnecting the paused owner gives the Person control',
    before: paused,
    event: { type: 'AGENT_DISCONNECTED', agent: agentA },
    after: disconnected,
  },
  {
    name: 'disconnecting the owner after a hand-off changes only ownerConnected',
    before: handoff,
    event: { type: 'AGENT_DISCONNECTED', agent: agentA },
    after: { ...handoff, ownerConnected: false },
  },
  {
    name: 'AGENT_RECONNECTED marks the owner connected and leaves control with the Person',
    before: disconnected,
    event: { type: 'AGENT_RECONNECTED', agent: agentA },
    after: { ...disconnected, ownerConnected: true },
  },
  {
    name: 'AGENT_RECONNECTED preserves Take over',
    before: disconnectedTakeover,
    event: { type: 'AGENT_RECONNECTED', agent: agentA },
    after: takeover,
  },
  {
    name: 'AGENT_RECONNECTED from a non-owner leaves the snapshot unchanged',
    before: disconnected,
    event: { type: 'AGENT_RECONNECTED', agent: agentB },
    after: disconnected,
  },
  {
    name: 'the Person can take over from agent control',
    before: agentControl,
    event: { type: 'HUMAN_TAKEOVER' },
    after: takeover,
  },
  {
    name: 'the Person can take over from a paused agent',
    before: paused,
    event: { type: 'HUMAN_TAKEOVER' },
    after: takeover,
  },
  {
    name: 'Take over leaves existing person control unchanged',
    before: handoff,
    event: { type: 'HUMAN_TAKEOVER' },
    after: handoff,
  },
  {
    name: 'the Person cannot take over a stopped Space',
    before: stopped,
    event: { type: 'HUMAN_TAKEOVER' },
    error: { code: 'STOPPED', message: 'The agent was stopped; there is nothing to take over.' },
  },
  {
    name: 'Give back requires person control',
    before: paused,
    event: { type: 'HUMAN_GIVE_BACK' },
    error: { code: 'BAD_REQUEST' },
  },
  {
    name: 'Give back requires an owner',
    before: unclaimed,
    event: { type: 'HUMAN_GIVE_BACK' },
    error: { code: 'BAD_REQUEST', message: 'No agent owns this space; assign one first.' },
  },
  {
    name: 'Give back requires the owner to be connected',
    before: disconnectedTakeover,
    event: { type: 'HUMAN_GIVE_BACK' },
    error: { code: 'BAD_REQUEST', message: 'The owning agent is disconnected.' },
  },
  {
    name: 'Give back returns control to the connected owner',
    before: takeover,
    event: { type: 'HUMAN_GIVE_BACK' },
    after: agentControl,
  },
  {
    name: 'the Person can pause an agent in control',
    before: agentControl,
    event: { type: 'HUMAN_PAUSE' },
    after: paused,
  },
  {
    name: 'a second Pause leaves the snapshot unchanged',
    before: paused,
    event: { type: 'HUMAN_PAUSE' },
    after: paused,
  },
  {
    name: 'the Person cannot pause while in control',
    before: takeover,
    event: { type: 'HUMAN_PAUSE' },
    error: { code: 'BAD_REQUEST' },
  },
  {
    name: 'the Person can resume a paused agent',
    before: paused,
    event: { type: 'HUMAN_RESUME' },
    after: agentControl,
  },
  {
    name: 'a second Resume leaves the snapshot unchanged',
    before: agentControl,
    event: { type: 'HUMAN_RESUME' },
    after: agentControl,
  },
  {
    name: 'the Person cannot resume an agent after Take over',
    before: takeover,
    event: { type: 'HUMAN_RESUME' },
    error: { code: 'BAD_REQUEST' },
  },
  {
    name: 'Stop clears the owner and hand-off details',
    before: handoff,
    event: { type: 'HUMAN_STOP' },
    after: stopped,
  },
  {
    name: 'HUMAN_ASSIGN ends Take over and gives control to the selected agent',
    before: takeover,
    event: { type: 'HUMAN_ASSIGN', agent: agentB },
    after: agentBControl,
  },
];

for (const entry of cases) {
  test(entry.name, () => {
    const before = Object.freeze({ ...entry.before });

    if ('error' in entry) {
      assert.throws(() => transition(before, entry.event), entry.error);
    } else {
      assert.deepEqual(transition(before, entry.event), entry.after);
    }
  });
}
