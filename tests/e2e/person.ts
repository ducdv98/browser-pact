import type { ChromePipe } from './chrome-pipe.ts';

type Point = { x: number; y: number };
type Key = {
  key: string;
  code?: string;
  text?: string;
  windowsVirtualKeyCode?: number;
  modifiers?: number;
};

export function createPerson(chrome: ChromePipe) {
  return {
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
