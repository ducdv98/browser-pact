/** What several manual scripts need. A Person may leave a scene in any state, so these work from every one. */
import { toolResult, waitFor } from './g1-tools.ts';
import { extensionWorker, focusWindow, overviewUrl, spaces, windows } from './g3-tools.ts';
import type { Harness, PersonPage } from './g3-tools.ts';

export type Bounds = { left: number; top: number; width: number; height: number };

type SpaceWindow = { spaceId: number; windowId: number };

const readSpace = async (harness: Harness, { spaceId }: SpaceWindow) =>
  (await spaces(harness)).find((space) => space.spaceId === spaceId);

/**
 * The shortcut on the Space, which comes to the front. The scripts set up a scene with it and not with the
 * mouse, because Chrome on macOS holds back mouse input for a window that another one covers.
 */
async function toggleControl(harness: Harness, space: SpaceWindow) {
  const before = (await readSpace(harness, space))?.control;
  await focusWindow(harness, space.windowId);
  await (await extensionWorker(harness)).evaluate("chrome.commands.onCommand.dispatch('toggle-control')");
  await waitFor(() => readSpace(harness, space), (now) => now?.control !== before, 'The shortcut should change who has control');
}

export async function letAgentDrive(harness: Harness, space: SpaceWindow) {
  const control = async () => (await readSpace(harness, space))?.control;
  await focusWindow(harness, space.windowId);
  // The shortcut takes a paused Space over; the next one gives it back.
  if (await control() === 'AGENT_PAUSED') await toggleControl(harness, space);
  if (await control() === 'USER_CONTROL' && (await readSpace(harness, space))?.owner) await toggleControl(harness, space);
  if (await control() !== 'AGENT_CONTROL') toolResult(await harness.callTool(0, 'space_claim', { spaceId: space.spaceId }));
}

export async function letPersonDrive(harness: Harness, space: SpaceWindow) {
  if ((await readSpace(harness, space))?.userReason === 'takeover') return;
  await letAgentDrive(harness, space);
  await toggleControl(harness, space);
}

/** Brings the Overview, opened with openOverview(), to the front. */
export async function showOverview(harness: Harness, overview: PersonPage) {
  const window = (await windows(harness)).find(({ tabs }) => tabs?.some((tab) => tab.url === overviewUrl(harness)));
  if (window?.id === undefined) throw new Error('The Overview is closed');
  await overview.command('Page.bringToFront');
  await focusWindow(harness, window.id);
}

export async function placeWindow(harness: Harness, windowId: number, bounds: Bounds) {
  await harness.person.extension.evaluate(`chrome.windows.update(${windowId}, ${JSON.stringify(bounds)}).then(() => null)`);
}

/** Opens an ordinary window with a text field for the Person, in front of all others. */
export async function openNotes(harness: Harness, bounds: Bounds) {
  const url = `${harness.urls.main}/notes.html`;
  const { windowId, tabId } = await harness.person.extension.evaluate<{ windowId: number; tabId: number }>(
    `chrome.windows.create(${JSON.stringify({ url, focused: true })})
      .then((window) => ({ windowId: window.id, tabId: window.tabs[0].id }))`);
  // The size switch of the harness wins over a size given to create().
  await placeWindow(harness, windowId, bounds);
  await waitFor(() => harness.person.tabsInWindow(windowId), ([tab]) => tab?.status === 'complete', 'The window should load');
  const page = await harness.person.connectTab(tabId);
  return { windowId, text: () => page.evaluate<string>("document.querySelector('textarea').value") };
}
