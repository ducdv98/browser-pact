import type { SpaceSummary } from '../../../shared/protocol.ts';

type BadgeSpace = Pick<SpaceSummary, 'control' | 'userReason' | 'error'>;

const colors = { amber: '#d97706', red: '#dc2626', blue: '#2563eb' };

export function badgeFor(spaces: Iterable<BadgeSpace>, recording: boolean): { text: string; color: keyof typeof colors | null } {
  let driving = 0;
  for (const space of spaces) {
    if (space.userReason === 'handoff' || space.error != null) return { text: '!', color: 'amber' };
    if (space.control === 'AGENT_CONTROL') driving++;
  }
  if (recording) return { text: 'REC', color: 'red' };
  return driving ? { text: String(driving), color: 'blue' } : { text: '', color: null };
}

export function toolbarBadge(spaces: () => Iterable<BadgeSpace>) {
  let recording = false;
  let displayed: ReturnType<typeof badgeFor> | undefined;

  function changed() {
    const badge = badgeFor(spaces(), recording);
    if (badge.text === displayed?.text && badge.color === displayed.color) return;
    displayed = badge;
    const updates = [chrome.action.setBadgeText({ text: badge.text })];
    if (badge.color) updates.push(chrome.action.setBadgeBackgroundColor({ color: colors[badge.color] }));
    void Promise.all(updates).catch(() => {
      if (displayed === badge) displayed = undefined;
    });
  }

  return {
    changed,
    setRecording(active: boolean) {
      recording = active;
      changed();
    },
  };
}
