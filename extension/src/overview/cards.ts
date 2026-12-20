import type { SpaceSummary } from '../../../shared/protocol.ts';
import { agentLabel } from '../dock.ts';

export const cardActions = {
  open: 'Open Space',
  takeover: 'Take over',
  pause: 'Pause',
  resume: 'Resume',
  giveBack: 'Hand back to agent',
  dismiss: 'Dismiss',
} as const;

export type CardAction = keyof typeof cardActions;
export type CardFilter = 'all' | 'needsYou' | 'paused';

type CardRow = {
  label: string;
  line: string | ((space: SpaceSummary) => string);
  primary: CardAction;
  secondary?: CardAction;
};

const rows = {
  driving: { label: 'Agent driving', line: (space) => space.statusText, primary: 'takeover', secondary: 'pause' },
  paused: { label: 'Paused', line: 'paused by you', primary: 'resume' },
  handoff: { label: 'Needs you', line: 'waiting for you', primary: 'open', secondary: 'giveBack' },
  takeover: { label: 'You have control', line: 'you took over · agent waiting', primary: 'giveBack' },
  disconnected: { label: 'Agent left', line: 'agent disconnected', primary: 'open' },
  stopped: { label: 'Stopped', line: 'stopped', primary: 'open' },
  failed: { label: 'Failed', line: (space) => space.error ?? '', primary: 'dismiss' },
  idle: { label: 'Idle / No agent', line: (space) => activeTab(space)?.title ?? '', primary: 'open' },
} satisfies Record<string, CardRow>;

export type OverviewSpace = SpaceSummary & { lastActivityAt?: number; address?: string };

export function activeTab(space: SpaceSummary) {
  return space.tabs.find((tab) => tab.active);
}

function rowFor(space: SpaceSummary) {
  if (space.error != null) return 'failed';
  if (space.control === 'AGENT_CONTROL') return 'driving';
  if (space.control === 'AGENT_PAUSED') return 'paused';
  if (space.control === 'STOPPED') return 'stopped';
  if (space.userReason === 'handoff') return 'handoff';
  if (space.userReason === 'takeover') return 'takeover';
  if (space.userReason === 'agent-disconnected') return 'disconnected';
  return 'idle';
}

export function hostAndPath(value?: string) {
  if (!value || !URL.canParse(value)) return '';
  const url = new URL(value);
  return url.protocol === 'https:' || url.protocol === 'http:' ? url.host + url.pathname : '';
}

export function matchesFilter(space: SpaceSummary, filter: CardFilter) {
  switch (filter) {
    case 'all': return true;
    case 'needsYou': return space.userReason === 'handoff' || space.error != null;
    case 'paused': return space.control === 'AGENT_PAUSED' || space.userReason === 'takeover';
  }
}

export function filterCounts(spaces: readonly SpaceSummary[]) {
  const counts = { all: spaces.length, needsYou: 0, paused: 0 };
  for (const space of spaces) {
    if (matchesFilter(space, 'needsYou')) counts.needsYou++;
    if (matchesFilter(space, 'paused')) counts.paused++;
  }
  return counts;
}

export function cardModel(space: OverviewSpace, now = Date.now()) {
  const state = rowFor(space);
  const row: CardRow = rows[state];
  return {
    state,
    label: row.label,
    lastLine: typeof row.line === 'function' ? row.line(space) : row.line,
    primary: row.primary,
    secondary: row.secondary,
    primaryAction: cardActions[row.primary],
    secondaryActions: row.secondary ? [cardActions[row.secondary]] : [],
    address: space.address ?? hostAndPath(activeTab(space)?.url),
    agent: space.owner === null ? 'No agent' : agentLabel(space.ownerName).label,
    activitySeconds: Math.max(0, Math.floor((now - (space.lastActivityAt ?? space.createdAt)) / 1_000)),
  };
}
