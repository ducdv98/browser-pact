import { openPanelByShortcut } from '#extension-platform';
import type { SpaceRegistry } from './spaces.ts';

export function registerPanelShortcut(registry: SpaceRegistry) {
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== 'open-panel' || tab?.id === undefined || !tab.active) return;
    const space = registry.byTab(tab.id)?.space;
    if (!space || space.closed || space.windowId !== tab.windowId) return;
    void openPanelByShortcut(tab.id).catch(() => undefined);
  });
}
