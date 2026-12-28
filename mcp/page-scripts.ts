// Page-side functions. Each is stringified and run in a page, so it must be self-contained.
import { checkTypingFocus, describeElement, findFocusedElement, isEditable } from '../shared/focus.ts';

export type TargetSpec = { kind: 'text' | 'exact' | 'xpath' | 'css'; value: string };

export interface MatchInfo {
  role: string;
  ariaLabel?: string;
  text?: string;
  field: boolean;
  password: boolean;
  containsField: boolean;
  visible: boolean;
}

function isField(element: Element) {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
    || element instanceof HTMLSelectElement || (element as HTMLElement).isContentEditable === true;
}

function hasFieldDescendant(element: Element) {
  const roots: (Element | ShadowRoot)[] = [element];
  if (element.shadowRoot) roots.push(element.shadowRoot);
  for (const root of roots) {
    for (const child of root.querySelectorAll('*')) {
      if (isField(child)) return true;
      if (child.shadowRoot) roots.push(child.shadowRoot);
    }
  }
  return false;
}

export const fieldDeps = { isField, hasFieldDescendant };

/** Finds elements for a target in one document. Returns an array with `info`, `total` and `visibleCount` expandos. */
export function findElements(spec: TargetSpec) {
  const collapse = (value: string) => value.replace(/\s+/g, ' ').trim();
  const roots: (Document | ShadowRoot)[] = [document];
  const all: Element[] = [];
  for (let index = 0; index < roots.length && index < 50; index += 1) {
    for (const element of roots[index].querySelectorAll('*')) {
      all.push(element);
      if (element.shadowRoot) roots.push(element.shadowRoot);
    }
  }
  const isVisible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const style = getComputedStyle(element);
    return style.visibility === 'visible' && style.display !== 'none' && Number(style.opacity) !== 0;
  };
  let found: Element[] = [];
  if (spec.kind === 'css') {
    for (const root of roots) found.push(...root.querySelectorAll(spec.value));
  } else if (spec.kind === 'xpath') {
    const result = document.evaluate(spec.value, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    for (let i = 0; i < result.snapshotLength; i += 1) {
      const node = result.snapshotItem(i);
      if (node instanceof Element) found.push(node);
    }
  } else {
    const exact = spec.kind === 'exact';
    const wanted = exact ? spec.value : collapse(spec.value).toLowerCase();
    const matchesText = (value: string | null | undefined) => {
      if (!value) return false;
      const text = collapse(value);
      return exact ? text === wanted : text.toLowerCase().includes(wanted);
    };
    const own = (element: Element) => collapse(Array.from(element.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? '').join(' '));
    const texts = (element: Element) => {
      const values = [own(element), element.getAttribute('aria-label')];
      if (element instanceof HTMLInputElement && element.type !== 'password') values.push(element.value, element.placeholder);
      else if (element instanceof HTMLTextAreaElement) values.push(element.value, element.placeholder);
      return values;
    };
    const hits = all.filter((element) => !/^(script|style|noscript|template)$/i.test(element.localName)
      && texts(element).some(matchesText));
    const controlOf = (element: Element) =>
      element.closest('button, a[href], [role="button"], [role="link"], [role="menuitem"], [role="tab"], label, summary') ?? element;
    const seen = new Set<Element>();
    for (const hit of hits) {
      const control = controlOf(hit);
      if (!seen.has(control)) { seen.add(control); found.push(control); }
    }
    if (!exact && found.length > 1) {
      const strict = found.filter((element) => texts(element).some((value) => value && collapse(value).toLowerCase() === wanted)
        || collapse(element.textContent ?? '').toLowerCase() === wanted);
      if (strict.length === 1) found = strict;
    }
  }
  const visibleFlags = found.map(isVisible);
  const ordered = [...found.filter((_, i) => visibleFlags[i]), ...found.filter((_, i) => !visibleFlags[i])];
  const limited = ordered.slice(0, 6);
  const info = limited.map((element): MatchInfo => {
    const field = isField(element);
    const containsField = !field && hasFieldDescendant(element);
    const safe = !field && !containsField;
    return {
      role: element.getAttribute('role') ?? (element.localName === 'a' ? 'link' : /^h[1-6]$/.test(element.localName) ? 'heading'
        : element instanceof HTMLInputElement ? 'textbox' : element.localName),
      ariaLabel: safe ? element.getAttribute('aria-label') ?? undefined : undefined,
      text: safe ? collapse(element.textContent ?? '').slice(0, 80) : undefined,
      field,
      password: element instanceof HTMLInputElement && element.type === 'password',
      containsField,
      visible: isVisible(element),
    };
  });
  return Object.assign(limited, { info, total: found.length, visibleCount: visibleFlags.filter(Boolean).length });
}

export interface Actionable {
  x: number;
  y: number;
  desc: string;
  coveredBy?: string;
  disabled: boolean;
  tag: string;
  removed?: boolean;
  inFrame: boolean;
  box: { x: number; y: number; width: number; height: number };
  toggles?: Toggles;
  /** It has an ARIA state, which a page can change a moment after the input. */
  aria?: boolean;
  /** Changes of it can happen in a shadow root, where an observer of the document sees nothing. */
  hidden?: boolean;
  password?: boolean;
}

/** Called with `this` set to the element. Scrolls it into view and reports the click point and what covers it. */
export function actionability(this: Element, force: boolean, dropTarget = false): Actionable {
  const element = this;
  const describe = (node: Element) => {
    const name = node.localName;
    const id = node.id ? `#${node.id}` : '';
    const cls = typeof node.className === 'string' && node.className.trim() ? `.${node.className.trim().split(/\s+/)[0]}` : '';
    const label = isField(node) || hasFieldDescendant(node) ? ''
      : (node.getAttribute('aria-label') || (node as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim();
    const named = label && label.length <= 40 ? ` "${label}"` : '';
    return `${name}${id}${cls}${named}`;
  };
  if (!element.isConnected) {
    return { x: 0, y: 0, desc: describe(element), disabled: false, tag: element.localName, removed: true, inFrame: false, box: { x: 0, y: 0, width: 0, height: 0 } };
  }
  let rect = element.getBoundingClientRect();
  const inView = rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight && rect.right <= window.innerWidth;
  if (!inView) {
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
    rect = element.getBoundingClientRect();
  } else if (window !== window.top) {
    // The frame itself may be clipped by its parents; this reveals it without moving anything that is already visible.
    element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' as ScrollBehavior });
    rect = element.getBoundingClientRect();
  }
  // Chrome scrolls a page while a drag is within 20 px of its edge, which would move the target away from the drop.
  const toEdge = Math.min(rect.top + rect.height / 2, window.innerHeight - rect.top - rect.height / 2);
  if (dropTarget && toEdge < 25) {
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' as ScrollBehavior });
    rect = element.getBoundingClientRect();
  }
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  // The extension's own overlay is not part of the page.
  let top: Element | null = document.elementsFromPoint(x, y).find((node) => node.localName !== 'browser-pact-overlay') ?? null;
  const targetRoots = new Map<Element, ShadowRoot>();
  for (let root = element.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
    targetRoots.set(root.host, root);
  }
  for (let depth = 0; top && depth < 50; depth += 1) {
    const root = top.shadowRoot ?? targetRoots.get(top);
    const inner = root?.elementsFromPoint(x, y).find((node) => node.localName !== 'browser-pact-overlay');
    if (!inner || inner === top) break;
    top = inner;
  }
  const inside = (node: Element | null) => {
    for (let current: Node | null = node; current; current = current.parentNode ?? (current as ShadowRoot).host ?? null) {
      if (current === element) return true;
    }
    return false;
  };
  const owner = (node: Element | null) => (node && element.contains(node)) || inside(node)
    || (element instanceof HTMLLabelElement && node instanceof HTMLInputElement && Array.from(node.labels ?? []).includes(element))
    || (node instanceof HTMLLabelElement && element instanceof HTMLInputElement && Array.from(element.labels ?? []).includes(node));
  const disabled = (element as HTMLButtonElement).disabled === true || element.getAttribute('aria-disabled') === 'true' || !!element.closest('[inert]');
  const covered = !force && top && !owner(top) ? describe(top) : undefined;
  const hidden = () => {
    // A custom element does not say whether it has a closed shadow root.
    if (element.getRootNode() !== document || element.localName.includes('-')) return true;
    for (let node: Element | null = element; node; node = node.parentElement) if (node.shadowRoot) return true;
    return false;
  };
  return {
    x, y, desc: describe(element), coveredBy: covered, disabled, tag: element.localName,
    inFrame: window !== window.top, toggles: elementState.call(element),
    aria: ['checked', 'pressed', 'expanded', 'selected'].some((name) => element.hasAttribute(`aria-${name}`)),
    hidden: hidden(), password: (element as HTMLInputElement).type === 'password',
    box: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
  };
}

/** Called with `this` set to the matches of `findElements`. With `alone`, no other document can hold a match, so a single one is checked too. */
export function checkMatches(this: ReturnType<typeof findElements>, alone: boolean, force: boolean, dropTarget: boolean) {
  const { total, visibleCount, info } = this;
  const single = alone && (visibleCount || total) === 1;
  return { total, visibleCount, info, check: single ? actionability.call(this[0], force, dropTarget) : undefined };
}

export interface Modal { name: string; buttons: string[] }

/** The HTML dialog or ARIA modal that is open and visible, if any. */
export function openModal(): Modal | null {
  const dialogs = Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"]')).filter((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
  const dialog = dialogs.at(-1);
  if (!dialog) return null;
  const collapse = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const labelled = dialog.getAttribute('aria-labelledby')?.split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(' ');
  const name = collapse(labelled) || collapse(dialog.getAttribute('aria-label')) || collapse(dialog.querySelector('h1,h2,h3,h4,[role=heading]')?.textContent);
  const buttons = Array.from(dialog.querySelectorAll('button, [role=button], input[type=button], input[type=submit]'))
    .map((button) => collapse((button as HTMLInputElement).value || button.textContent)).filter(Boolean);
  return { name, buttons };
}

/** What a text was found in: text nodes with their data, and the hosts and iframes around them. */
export type TextHolders = Map<Node, string | null>;

/** How often a text can be seen in the document, its open shadow roots and same-origin iframes. Adds what holds it to `holders`. */
export function countText(needle: string, holders?: TextHolders) {
  const collapse = (value: string) => value.replace(/\s+/g, ' ');
  const wanted = collapse(needle);
  const count = (root: Element | ShadowRoot | null, depth: number): number => {
    let total = 0;
    let content = '';
    let space = false;
    const pieces: { from: number; node: Text }[] = [];
    const inside = (element: Element, root: Element | ShadowRoot | null) => {
      const found = count(root, depth + 1);
      if (found) holders?.set(element, null);
      total += found;
    };
    const read = (parent: Element | ShadowRoot) => {
      let shown: boolean | undefined;
      for (const child of parent.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          const { data } = child as Text;
          shown ??= !data.trim() || parent.nodeType !== Node.ELEMENT_NODE ? undefined : getComputedStyle(parent as Element).visibility === 'visible';
          if (shown === false) continue;
          const collapsed = collapse(data);
          const piece = space && collapsed.startsWith(' ') ? collapsed.slice(1) : collapsed;
          if (!piece) continue;
          pieces.push({ from: content.length, node: child as Text });
          content += piece;
          space = piece.endsWith(' ');
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const element = child as Element;
          // An element with `display: contents` has no box, but what is in it can be seen.
          if (!element.checkVisibility() && getComputedStyle(element).display !== 'contents') continue;
          read(element);
          if (depth === 5) continue;
          if (element.shadowRoot) inside(element, element.shadowRoot);
          if (element.localName === 'iframe') {
            // Null for a cross-site frame.
            inside(element, (element as HTMLIFrameElement).contentDocument?.body ?? null);
          }
        }
      }
    };
    if (root) read(root);
    let first = 0;
    for (let at = content.indexOf(wanted); at >= 0; at = content.indexOf(wanted, at + 1)) {
      total += 1;
      if (!holders) continue;
      while (pieces[first + 1]?.from <= at) first += 1;
      for (let next = first; pieces[next]?.from < at + wanted.length; next += 1) holders.set(pieces[next].node, pieces[next].node.data);
    }
    return total;
  };
  return count(document.body, 0);
}

/** Whether all that held a text is still there, unchanged and to be seen. Costs little on a large page. */
export function stillHeld(holders: TextHolders) {
  const rendered = (element: Element | null): boolean => !element || element.checkVisibility()
    || (getComputedStyle(element).display === 'contents' && rendered(element.parentElement));
  return Array.from(holders).every(([node, data]) => {
    if (!node.isConnected || node.nodeValue !== data) return false;
    if (node.nodeType === Node.ELEMENT_NODE) return rendered(node as Element);
    const parent = node.parentElement;
    return rendered(parent) && (!parent || getComputedStyle(parent).visibility === 'visible');
  });
}

export interface Toggles { checked?: boolean; pressed?: boolean; expanded?: boolean; selected?: boolean }

/** Called with `this` set to the element; returns its toggle state. */
export function elementState(this: Element): Toggles {
  const element = this as HTMLInputElement;
  // Every input has the property. A custom element that has it means it.
  const checkable = typeof element.checked === 'boolean' && (element.localName !== 'input' || /^(checkbox|radio)$/.test(element.type));
  return {
    checked: checkable ? element.checked
      : element.getAttribute('aria-checked') === null ? undefined : element.getAttribute('aria-checked') === 'true',
    pressed: element.getAttribute('aria-pressed') === null ? undefined : element.getAttribute('aria-pressed') === 'true',
    expanded: element.getAttribute('aria-expanded') === null ? undefined : element.getAttribute('aria-expanded') === 'true',
    selected: element.getAttribute('aria-selected') === null ? undefined : element.getAttribute('aria-selected') === 'true',
  };
}

/** Called with `this` set to a field; returns what it holds, but never a password. */
export function fieldValue(this: Element): string | undefined {
  const field = this as HTMLInputElement;
  if (field.type === 'password') return undefined;
  return 'value' in field ? field.value : (field as HTMLElement).isContentEditable ? (field as HTMLElement).textContent ?? undefined : undefined;
}

/** Focuses the element and reports whether it is a text field. */
export function focusElement(this: HTMLElement) {
  this.focus({ preventScroll: true });
  const active = document.activeElement;
  return { focused: active === this, editable: isEditable(this), description: describeElement(active) };
}

/** Called with `this` set to the clicked target: where did the focus go? */
export function focusReport(this: HTMLElement) {
  const active = findFocusedElement(document);
  const isPassword = (field: Element | null) => (field as HTMLInputElement | null)?.type === 'password';
  return {
    focused: active === this, editable: isEditable(this), description: describeElement(active),
    password: isPassword(active) || isPassword(this),
    same: active === this || this.contains(active), activeEditable: isEditable(active),
    focusable: this.matches('button, a[href], input, select, textarea, summary, [tabindex], [contenteditable]'),
  };
}

/** The field that has the focus, also inside shadow roots and same-origin frames, with its value unless it holds a password. */
export function focusedField(): { password: boolean; value?: string } {
  const field = findFocusedElement(document) as Element | null;
  return { password: (field as HTMLInputElement | null)?.type === 'password', value: field ? fieldValue.call(field) : undefined };
}

type Fn = (...args: never[]) => unknown;

/** A function declaration string for a remote function call, with helper functions defined inside it. */
export function declaration(fn: Fn, deps: Record<string, Fn> = {}) {
  const helpers = Object.entries(deps).map(([name, dep]) => `const ${name} = ${dep.toString()};`).join('\n');
  return `function(...args) { ${helpers}\n return (${fn.toString()}).apply(this, args); }`;
}

/** An expression string that calls `fn` with JSON arguments, for evaluation in the page. */
export function expression(fn: Fn, args: unknown[] = [], deps: Record<string, Fn> = {}) {
  const helpers = Object.entries(deps).map(([name, dep]) => `const ${name} = ${dep.toString()};`).join('\n');
  return `(() => { ${helpers}\n return (${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(',')}); })()`;
}

export const focusDeps = { describeElement, isEditable, findFocusedElement, checkTypingFocus };

export interface ScrollReport {
  /** Whether what the wheel should have scrolled did move. */
  scrolled: boolean;
  /** Everything around the point that moved, innermost first. */
  moved: { element: string; dx: number; dy: number }[];
}

interface ScrollTracker {
  nodes: { node: Element; name: string; left: number; top: number }[];
  /** The nearest scroller with room, for each direction the wheel turned. */
  expected: { node: Element; horizontal: boolean; delta: number }[];
}

/** Notes the scroll positions around a target, or around a point when called on the document. */
export function trackScroll(this: Node, dx: number, dy: number, x?: number, y?: number): ScrollTracker {
  const doc = this.ownerDocument ?? this as Document;
  const view = doc.defaultView!;
  const page = doc.scrollingElement ?? doc.documentElement;
  // The overlay covers the page until the wheel is sent.
  const under = (root: Document | ShadowRoot, left: number, top: number) =>
    root.elementsFromPoint?.(left, top).find((node) => node.localName !== 'browser-pact-overlay') ?? null;
  let start: Element | null;
  if (this.nodeType === 1) {
    const box = (this as Element).getBoundingClientRect();
    const hit = under(this.getRootNode() as Document | ShadowRoot, box.x + box.width / 2, box.y + box.height / 2);
    start = hit && this.contains(hit) ? hit : this as Element;
  } else {
    start = under(doc, x!, y!);
    for (let depth = 0; start?.shadowRoot && depth < 50; depth += 1) {
      const inner = under(start.shadowRoot, x!, y!);
      if (!inner || inner === start) break;
      start = inner;
    }
  }
  const chain: Element[] = [];
  for (let node = start; node; node = node.assignedSlot ?? node.parentElement ?? (node.getRootNode() as ShadowRoot).host ?? null) {
    if (node !== page && node !== doc.documentElement) chain.push(node);
  }
  chain.push(page);
  const canMove = (node: Element, horizontal: boolean) => {
    const delta = horizontal ? dx : dy;
    const style = view.getComputedStyle(node);
    const overflow = horizontal ? style.overflowX : style.overflowY;
    if (!delta || (node === page ? /hidden|clip/ : /visible|hidden|clip/).test(overflow)) return false;
    const range = horizontal ? node.scrollWidth - node.clientWidth : node.scrollHeight - node.clientHeight;
    const position = horizontal ? node.scrollLeft : node.scrollTop;
    // Right-to-left content scrolls from 0 to a negative position.
    const first = horizontal && style.direction === 'rtl' ? -range : 0;
    return delta > 0 ? position < first + range - 1 : position > first + 1;
  };
  const expected = [true, false].flatMap((horizontal) => {
    const node = chain.find((item) => canMove(item, horizontal));
    return node ? [{ node, horizontal, delta: horizontal ? dx : dy }] : [];
  });
  return {
    nodes: chain.map((node) => ({
      node, left: node.scrollLeft, top: node.scrollTop,
      name: node === page ? (view === view.top ? 'page' : 'frame')
        : node.localName + (node.id ? `#${node.id}` : [...node.classList].slice(0, 2).map((name) => `.${name}`).join('')),
    })),
    expected,
  };
}

/** Where an element is, after some drawn frames. */
export async function placeAfterFrames(this: Element, frames: number) {
  if (frames) {
    await new Promise<void>((resolve) => {
      // A page can clear every timer by its number, but not this.
      void scheduler.postTask(resolve, { delay: 500 });
      const next = () => { if (frames-- > 0) requestAnimationFrame(next); else resolve(); };
      next();
    });
  }
  const { x, y, width, height } = this.getBoundingClientRect();
  return [x, y, width, height].join();
}

/** Reads after a frame, because a slowly drawn page can still be waiting to apply the wheel. */
export async function readScroll(this: ScrollTracker): Promise<ScrollReport & { room: boolean }> {
  await new Promise<void>((resolve) => {
    void scheduler.postTask(resolve, { delay: 500 });
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
  const changed = this.nodes.filter(({ node, left, top }) => node.scrollLeft !== left || node.scrollTop !== top);
  return {
    room: this.expected.length > 0,
    scrolled: changed.some(({ node, left, top }) => this.expected.some((item) => item.node === node
      && (item.horizontal ? node.scrollLeft - left : node.scrollTop - top) * item.delta > 0)),
    moved: changed.map(({ node, name, left, top }) => ({
      element: name, dx: Math.round(node.scrollLeft - left), dy: Math.round(node.scrollTop - top),
    })),
  };
}
