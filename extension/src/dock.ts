import type { SpaceSummary } from '../../shared/protocol.ts';

export type DockState = Pick<SpaceSummary, 'control' | 'ownerConnected' | 'userReason' | 'actionRequired'
  | 'ownerName' | 'statusText' | 'error'> & {
  recording?: boolean;
  /** Its window was the last browser window in front, so a Person may be looking at it. */
  front?: boolean;
  /** The shortcut that opens the side panel, where the Dock's button cannot. */
  panelKey?: string;
};

export const dockRevealMs = 2_000;

export function dockVisibility(recording: boolean, revealed: boolean, handoff = false) {
  return { hidden: recording && !revealed && !handoff, recordingMark: recording && revealed && !handoff };
}

export const dockActions = ['Take over', 'Pause', 'Resume', 'Stop', 'Give back', 'Side panel', 'Dismiss'] as const;
export type DockAction = typeof dockActions[number];

export function agentLabel(rawName: string | null) {
  const raw = rawName?.trim() ?? '';
  const name = raw.toLowerCase();
  if (name.includes('claude')) return { label: name.includes('code') ? 'Claude Code' : 'Claude', mark: 'C' };
  if (/codex|openai|gpt/.test(name)) return { label: 'Codex', mark: 'Cx' };
  if (name.includes('gemini')) return { label: 'Gemini', mark: 'G' };
  const label = raw.replace(/\s*\d+$/, '').trim().replace(/(^|\s)(\S)/g, (_, gap: string, letter: string) =>
    gap + letter.toUpperCase());
  return { label: label || 'Agent', mark: '✦' };
}

interface DockView {
  line1: string;
  line2: string;
  mark?: string;
  buttons: readonly DockAction[];
  canTuck: boolean;
  /** A line that stands for a button the browser does not allow. */
  hint?: string;
}

/** The view of a Dock that cannot open the side panel itself: the shortcut is named in place of the button. */
export function withPanelKey(view: DockView, key: string | undefined): DockView {
  if (!view.buttons.includes('Side panel')) return view;
  const buttons = view.buttons.filter((action) => action !== 'Side panel');
  return { ...view, buttons, ...(key ? { hint: `Side panel: ${key}` } : {}) };
}

export function dockView(state: DockState): DockView {
  const { label, mark } = agentLabel(state.ownerName);
  const canTuck = state.userReason !== 'handoff' && state.userReason !== 'takeover' && !state.error;
  if (state.error) return { line1: 'Task failed', line2: state.error, buttons: ['Dismiss'], canTuck };
  switch (state.control) {
    case 'AGENT_CONTROL':
      return { line1: label, line2: state.statusText || 'Browsing the web', mark,
        buttons: ['Take over', 'Pause', 'Stop', 'Side panel'], canTuck };
    case 'AGENT_PAUSED':
      return { line1: label, line2: 'Paused', mark, buttons: ['Resume', 'Stop', 'Side panel'], canTuck };
    case 'STOPPED':
      return { line1: 'Agent stopped', line2: 'You have the page back', buttons: [], canTuck };
    case 'USER_CONTROL':
      switch (state.userReason) {
        case 'handoff':
          return { line1: 'Your turn', line2: state.actionRequired || `${label} needs your help`,
            buttons: state.ownerConnected ? ['Give back', 'Side panel'] : ['Side panel'], canTuck };
        case 'takeover':
          return { line1: 'You’re in control', line2: `${label} ${state.ownerConnected ? 'is waiting' : 'disconnected'}`,
            buttons: state.ownerConnected ? ['Give back'] : [], canTuck };
        case 'agent-disconnected':
          return { line1: 'You’re in control', line2: `${label} disconnected`, buttons: [], canTuck };
        default:
          return { line1: 'You’re in control', line2: 'No Agent assigned', buttons: [], canTuck };
      }
  }
}

export interface DockPosition {
  x: number;
  y: number;
  tucked: 'left' | 'right' | null;
}

export const defaultDockPosition: DockPosition = { x: 1, y: 1, tucked: null };

export function validDockPosition(value: unknown): value is DockPosition {
  if (!value || typeof value !== 'object') return false;
  const { x, y, tucked } = value as Partial<DockPosition>;
  return typeof x === 'number' && x >= 0 && x <= 1 && typeof y === 'number' && y >= 0 && y <= 1
    && (tucked === null || tucked === 'left' || tucked === 'right');
}

interface Size { width: number; height: number }

export function clampDockPosition(position: DockPosition, viewport: Size, size: Size) {
  const tucked = position.tucked;
  return {
    x: Math.max(0, viewport.width - size.width) * (tucked ? Number(tucked === 'right') : clampFraction(position.x)),
    y: Math.max(0, viewport.height - size.height) * clampFraction(position.y),
  };
}

export function clampFraction(value: number) {
  return Math.min(1, Math.max(0, value));
}

export function tuckFor(position: DockPosition, canTuck: boolean) {
  return canTuck ? position.tucked : null;
}
