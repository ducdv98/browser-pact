import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { waitFor } from './g1-tools.ts';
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
    extension: personPage(browserPage),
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
      return personPage(await chrome.open(url));
    },
    async connectFrame(url: string) {
      const { targetInfos } = await chrome.send<{ targetInfos: { targetId: string; url: string; type: string }[] }>(
        'Target.getTargets',
      );
      const target = targetInfos.find((item) => item.type === 'iframe' && item.url === url);
      if (!target) throw new Error(`Chrome has no iframe debugging target for ${url}`);
      return personPage(await chrome.attach(target.targetId));
    },
    async connectTab(tabId: number) {
      const targets = await browserPage.evaluate<chrome.debugger.TargetInfo[]>('chrome.debugger.getTargets()');
      const target = targets.find((candidate) => candidate.tabId === tabId);
      if (!target) throw new Error(`Chrome has no debugging target for tab ${tabId}`);
      const page = await chrome.attach(target.id);
      // The harness panel can fully cover a new fixture in a headed browser.
      // Give the Person a visible fixture when the panel is the foreground tab.
      if (await page.evaluate<boolean>('document.hidden') && await browserPage.evaluate<boolean>(`(async () => {
        const panel = await chrome.tabs.getCurrent();
        const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        return panel?.id !== undefined && panel.id === active?.id;
      })()`)) {
        await page.command('Page.bringToFront');
        await waitFor(() => page.evaluate('document.visibilityState'), (state) => state === 'visible',
          'The Person fixture should be visible');
      }
      return personPage(page);
    },
  };
}

function personPage(page: Awaited<ReturnType<ChromePipe['attach']>>) {
  const mouse = (type: string, point: Point, buttons: number, button = 'left') => (
    page.input('dispatchMouseEvent', { type, ...point, button, buttons, clickCount: 1 })
  );
  /** Moves the mouse there as a hand does: an event about every 12 ms, slower towards the end. */
  const note = (what: string) => ((globalThis as any).marks ??= []).push([Date.now(), what]);
  async function approach(to: Point, sent: Promise<unknown>[]) {
    note('approach');
    const from = { x: 300, y: 200 };
    const steps = 25;
    for (let step = 1; step <= steps; step++) {
      const eased = (step / steps) ** 2 * (3 - 2 * step / steps);
      // Nobody waits for Chrome's answer to a mouse move, and a closed input gate can hold it back.
      sent.push(mouse('mouseMoved', { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased }, 0, 'none'));
      await delay(12);
    }
  }
  return {
    targetId: page.targetId,
    evaluate: page.evaluate,
    command: page.command,
    pressMouse: (point: Point) => mouse('mousePressed', point, 1),
    releaseMouse: (point: Point) => mouse('mouseReleased', point, 0),
    moveMouse: (point: Point, buttons = 0) => mouse('mouseMoved', point, buttons, 'none'),
    async approach(to: Point) {
      const sent: Promise<unknown>[] = [];
      await approach(to, sent);
      return Promise.all(sent);
    },
    /** One ordinary click: the mouse comes, rests, presses and releases, whatever Chrome makes of it. */
    async clickOnce(point: Point) {
      const sent: Promise<unknown>[] = [];
      // The press comes after the last move, also on a busy machine: no hand can do it the other way round.
      await approach(point, sent);
      await delay(100);
      note('press'); sent.push(mouse('mousePressed', point, 1).then(() => note('press taken')));
      await delay(80);
      note('release'); sent.push(mouse('mouseReleased', point, 0).then(() => note('release taken')));
      await Promise.all(sent);
    },
    async clickBurst(point: Point, count: number) {
      const input = [];
      for (let index = 0; index < count; index++) {
        input.push(mouse('mousePressed', point, 1), mouse('mouseReleased', point, 0));
      }
      const sentAt = Date.now();
      await Promise.all(input);
      return { sentAt, count };
    },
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
    async drag(from: Point, to: Point, kind: 'pointer' | 'html5' = 'pointer') {
      const native = kind === 'html5';
      if (native) await mouse('mouseMoved', from, 0, 'none');
      await mouse('mousePressed', from, 1);
      try {
        for (let step = 1; step <= 10; step++) {
          const x = from.x + (to.x - from.x) * step / 10;
          const y = from.y + (to.y - from.y) * step / 10;
          await mouse('mouseMoved', { x, y }, 1, native ? 'left' : 'none');
        }
      } finally {
        await mouse('mouseReleased', to, 0);
      }
    },
  };
}

interface DomNode {
  nodeId: number;
  localName: string;
  nodeValue: string;
  attributes?: string[];
  children?: DomNode[];
  shadowRoots?: DomNode[];
}

function findNode(node: DomNode, matches: (candidate: DomNode) => boolean): DomNode | undefined {
  if (matches(node)) return node;
  for (const child of [...node.children ?? [], ...node.shadowRoots ?? []]) {
    const found = findNode(child, matches);
    if (found) return found;
  }
}

export function dockOn(tab: ReturnType<typeof personPage>) {
  async function find(matches: (node: DomNode) => boolean) {
    const { root } = await tab.command<{ root: DomNode }>('DOM.getDocument', { depth: -1, pierce: true });
    const host = findNode(root, (node) => node.localName === 'browser-pact-overlay');
    return host && findNode(host, matches);
  }

  async function button(label: string) {
    const node = await waitFor(
      () => find((node) => node.localName === 'button' && node.children?.some((child) => child.nodeValue === label) === true),
      Boolean, `The Dock should show ${label}`,
    );
    assert.ok(node);
    return node;
  }

  async function center({ nodeId }: DomNode) {
    const { model: { content } } = await tab.command<{ model: { content: number[] } }>('DOM.getBoxModel', { nodeId });
    return { x: (content[0] + content[4]) / 2, y: (content[1] + content[5]) / 2 };
  }

  return {
    find, button, center,
    async click(label: string) {
      const point = await waitFor(async () => {
        const node = await button(label);
        try {
          const point = await center(node);
          const hit = await tab.command<{ nodeId?: number }>('DOM.getNodeForLocation', {
            x: Math.floor(point.x), y: Math.floor(point.y), includeUserAgentShadowDOM: true,
          });
          return hit.nodeId === node.nodeId ? point : null;
        } catch (error) {
          // Moving the Dock into the fullscreen top layer can invalidate its node and hit target.
          if (error instanceof Error && (error.message === 'DOM.getBoxModel: Could not find node with given id'
            || error.message === 'DOM.getNodeForLocation: No node found at given location')) return null;
          throw error;
        }
      }, Boolean, `The Dock's ${label} button should be hit-testable`);
      assert.ok(point);
      await tab.click(point);
    },
  };
}
