import { PANEL_PAGE } from '../panel/messages.ts';
import type { SpaceRegistry } from './spaces.ts';

export async function openPanel(tabId: number) {
  // Queue both calls inside the user gesture that requested the panel.
  await Promise.all([
    chrome.sidePanel.setOptions({ tabId, path: PANEL_PAGE, enabled: true }),
    chrome.sidePanel.open({ tabId }),
  ]);
}

export function registerPanelShortcut(registry: SpaceRegistry) {
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== 'open-panel' || tab?.id === undefined || !tab.active) return;
    const space = registry.byTab(tab.id)?.space;
    if (!space || space.closed || space.windowId !== tab.windowId) return;
    void openPanel(tab.id).catch(() => undefined);
  });
}
