import type { ChromePipe } from './chrome-pipe.ts';

type Point = { x: number; y: number };
type Key = {
  key: string;
  code?: string;
  text?: string;
  windowsVirtualKeyCode?: number;
  modifiers?: number;
};

export function createPerson(chrome: ChromePipe, browserPage: Awaited<ReturnType<ChromePipe['open']>>) {
  return {
    // Browser UI actions use the tab API in the harness's extension page.
    async openTab(windowId: number, url: string) {
      const args = JSON.stringify({ windowId, url });
      const tabId = await browserPage.evaluate<number | undefined>(`chrome.tabs.create(${args}).then(tab => tab.id)`);
      if (tabId === undefined) throw new Error('Chrome opened a tab without an id');
      return tabId;
    },
    async closeTab(tabId: number) {
      await browserPage.evaluate(`chrome.tabs.remove(${JSON.stringify(tabId)})`);
    },
    async navigateTab(tabId: number, url: string) {
      await browserPage.evaluate(`chrome.tabs.update(${JSON.stringify(tabId)}, ${JSON.stringify({ url })})`);
    },
    tabsInWindow(windowId: number) {
      return browserPage.evaluate<chrome.tabs.Tab[]>(`chrome.tabs.query(${JSON.stringify({ windowId })})`);
    },
    window(windowId: number) {
      return browserPage.evaluate<chrome.windows.Window>(`chrome.windows.get(${JSON.stringify(windowId)})`);
    },
    async open(url: string) {
      const page = await chrome.open(url);
      const mouse = (type: string, point: Point, buttons: number, button = 'left') => (
        page.input('dispatchMouseEvent', { type, ...point, button, buttons, clickCount: 1 })
      );
      return {
        targetId: page.targetId,
        evaluate: page.evaluate,
        async click(point: Point) {
          await mouse('mousePressed', point, 1);
          await mouse('mouseReleased', point, 0);
        },
        async keys(...keys: Key[]) {
          for (const { text, ...key } of keys) {
            await page.input('dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...key });
            await page.input('dispatchKeyEvent', { type: 'keyUp', ...key });
          }
        },
        async drag(from: Point, to: Point) {
          await mouse('mousePressed', from, 1);
          try {
            for (let step = 1; step <= 10; step++) {
              const x = from.x + (to.x - from.x) * step / 10;
              const y = from.y + (to.y - from.y) * step / 10;
              await mouse('mouseMoved', { x, y }, 1, 'none');
            }
          } finally {
            await mouse('mouseReleased', to, 0);
          }
        },
      };
    },
  };
}
