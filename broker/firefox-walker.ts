/**
 * Functions that Firefox runs in a sandbox of each frame. Each is sent as its own source, so it uses nothing from
 * outside its body. The sandbox sees the DOM, not what page code has put in place of the page's globals, and its
 * globals last as long as the document. That is where the node IDs behind refs are kept.
 */

import type { WalkedDocument, WalkedNode } from '../shared/firefox-commands.ts';
import type { TargetSpec } from '../shared/target.ts';
import type { Box as FrameBox } from '../extension/src/overlay-messages.ts';

interface SandboxState {
  token: string;
  next: number;
  ids: WeakMap<object, Map<string, number>>;
  chunks: string[];
  /** The elements behind the IDs, for the tools that act on a ref. */
  targets: Map<number, WeakRef<object>>;
}

/** Longest piece of one reply. Escaped, it stays within what the Session holder passes on. */
export const CHUNK_LENGTH = 500_000;

/** What the sandbox of a document keeps between calls. */
export function sandboxState() {
  // A symbol, because no name or ID in the page can stand for one.
  const sandbox = globalThis as typeof globalThis & { [key: symbol]: SandboxState | undefined };
  return sandbox[Symbol.for('browser-pact')] ??= { token: crypto.randomUUID(), next: 1, ids: new WeakMap(), chunks: [], targets: new Map<number, WeakRef<object>>() };
}

/** The node ID of an element, or of a part of it, which stays for as long as the document. */
export function nodeId(state: SandboxState, target: object, part = '') {
  let parts = state.ids.get(target);
  if (!parts) state.ids.set(target, parts = new Map());
  let id = parts.get(part);
  if (id === undefined) parts.set(part, id = state.next++);
  if (target instanceof Element && !part && !state.targets.has(id)) state.targets.set(id, new WeakRef(target));
  return id;
}

/** `walkDocument`, `matchRoot` and `pickAt` are sent to Firefox with `sandboxState` and `nodeId`. */
export function walkDocument(withNodes: boolean, chunkLength: number) {
  const state = sandboxState();
  const idOf = (target: object, part = '') => nodeId(state, target, part);

  const nodes: WalkedNode[] = [];
  const owners: WalkedDocument['owners'] = [];
  const windows: (Window | null)[] = [];
  const styles = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (element: Element) => {
    let style = styles.get(element);
    if (!style) styles.set(element, style = getComputedStyle(element));
    return style;
  };
  /** Text the page shows as dots. It is in no value, name or text line. */
  const masked = (element: Element) => !/^(none)?$/.test(styleOf(element).getPropertyValue('-webkit-text-security'));
  const unmaskedText = (element: Element): string => Array.from(element.childNodes, (child) =>
    child instanceof Text ? (masked(element) ? '' : child.data) : child instanceof Element ? unmaskedText(child) : '').join('');
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
  const attr = (element: Element, name: string) => element.getAttribute(name);
  const tagOf = (element: Element) => element.localName;
  const isHtml = (element: Element) => element.namespaceURI === 'http://www.w3.org/1999/xhtml';
  const parentOf = (node: Node): Element | null => (node as Element).assignedSlot ?? node.parentElement
    ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null);
  const childrenOf = (element: Element): Node[] => {
    if (element instanceof HTMLSlotElement) {
      const assigned = element.assignedNodes();
      if (assigned.length) return assigned;
    }
    return Array.from((element.shadowRoot ?? element).childNodes);
  };

  const INPUT_ROLES: Record<string, string> = {
    button: 'button', submit: 'button', reset: 'button', image: 'button', file: 'button', checkbox: 'checkbox',
    radio: 'radio', range: 'slider', number: 'spinbutton', search: 'searchbox', color: 'ColorWell', hidden: 'none',
  };
  const TAG_ROLES: Record<string, string> = {
    button: 'button', summary: 'DisclosureTriangle', textarea: 'textbox', option: 'option', optgroup: 'group',
    h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading', iframe: 'Iframe',
    frame: 'Iframe', nav: 'navigation', main: 'main', aside: 'complementary', ul: 'list', ol: 'list', menu: 'list',
    li: 'listitem', dt: 'term', dd: 'definition', dialog: 'dialog', article: 'article', p: 'paragraph',
    fieldset: 'group', details: 'group', figure: 'figure', video: 'video', audio: 'audio', progress: 'progressbar',
    meter: 'meter', hr: 'separator', output: 'status', label: 'LabelText', br: 'LineBreak', code: 'code',
    em: 'emphasis', strong: 'strong', sup: 'superscript', sub: 'subscript', ins: 'insertion', del: 'deletion',
    mark: 'mark', time: 'time', blockquote: 'blockquote', caption: 'caption', search: 'search', math: 'math',
  };
  const SKIPPED_TAGS = new Set(['script', 'style', 'template', 'noscript', 'head', 'meta', 'link', 'title', 'browser-pact-overlay']);
  const FROM_CONTENT = new Set([
    'button', 'link', 'heading', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'cell',
    'columnheader', 'rowheader', 'gridcell', 'checkbox', 'radio', 'switch', 'treeitem', 'DisclosureTriangle', 'tooltip',
  ]);
  const FIELDS = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider']);
  const SECTIONS = new Set([
    'alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'complementary', 'contentinfo', 'dialog',
    'document', 'feed', 'figure', 'form', 'main', 'navigation', 'region', 'search', 'tabpanel', 'toolbar',
  ]);
  const REPLACED = new Set(['img', 'input', 'select', 'textarea', 'video', 'canvas']);
  const TABLE_PARTS = new Set(['caption', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']);

  const tables = new Map<Element, 'data' | 'layout' | 'none'>();
  /** Whether a table holds data or only places things, judged the way browsers commonly do. */
  const tableKind = (table: HTMLTableElement) => {
    let kind = tables.get(table);
    if (kind) return kind;
    const explicit = clean(attr(table, 'role')).split(' ')[0];
    const rows = Array.from(table.rows);
    const cells = rows.flatMap((row) => Array.from(row.cells));
    const bordered = () => cells.filter((cell) => parseFloat(styleOf(cell).borderTopWidth) > 0
      || parseFloat(styleOf(cell).borderBottomWidth) > 0).length * 2 >= cells.length;
    if (explicit === 'presentation' || explicit === 'none') kind = 'none';
    else if (explicit === 'table' || explicit === 'grid' || explicit === 'treegrid' || table.isContentEditable
      || table.caption || table.tHead || table.tFoot || table.querySelector(':scope > colgroup, :scope > col')
      || table.hasAttribute('summary') || table.hasAttribute('aria-label') || table.hasAttribute('rules')
      || cells.some((cell) => tagOf(cell) === 'th' || cell.hasAttribute('headers') || cell.hasAttribute('abbr')
        || cell.hasAttribute('scope'))) kind = 'data';
    else if (table.querySelector('table') || rows.length <= 1 || Math.max(...rows.map((row) => row.cells.length)) <= 1) kind = 'layout';
    else kind = rows.length >= 20 || bordered() ? 'data' : 'layout';
    tables.set(table, kind);
    return kind;
  };

  const focusable = (element: Element) => element.hasAttribute('tabindex')
    || element.matches('a[href], button, input, select, textarea, summary');
  const tableRole = (element: Element) => {
    const table = element.closest('table') as HTMLTableElement | null;
    if (!table) return 'generic';
    const kind = tableKind(table);
    const tag = tagOf(element);
    if (kind === 'none') return 'none';
    if (kind === 'layout') {
      return tag === 'table' ? 'LayoutTable' : tag === 'tr' ? 'LayoutTableRow' : tag === 'td' || tag === 'th' ? 'LayoutTableCell' : 'generic';
    }
    if (tag === 'table') return 'table';
    if (tag === 'tr') return 'row';
    if (tag === 'td') return /^(grid|treegrid)$/.test(attr(table, 'role') ?? '') ? 'gridcell' : 'cell';
    if (tag === 'th') {
      const scope = attr(element, 'scope');
      if (scope === 'row' || scope === 'rowgroup') return 'rowheader';
      if (scope === 'col' || scope === 'colgroup' || element.closest('thead')) return 'columnheader';
      return element.parentElement?.querySelector(':scope > td') ? 'rowheader' : 'columnheader';
    }
    return tag === 'caption' ? 'caption' : 'rowgroup';
  };
  const named = (element: Element) => element.hasAttribute('aria-label') || element.hasAttribute('aria-labelledby')
    || element.hasAttribute('title');
  const implicitRole = (element: Element): string => {
    const tag = tagOf(element);
    if (element instanceof SVGElement) return tag === 'svg' ? 'image' : tag === 'a' && (element.hasAttribute('href') || element.hasAttribute('xlink:href')) ? 'link' : 'generic';
    if (!isHtml(element)) return TAG_ROLES[tag] ?? 'generic';
    if (element instanceof HTMLInputElement) {
      const role = INPUT_ROLES[element.type] ?? 'textbox';
      return element.hasAttribute('list') && (role === 'textbox' || role === 'searchbox') ? 'combobox' : role;
    }
    if (element instanceof HTMLSelectElement) return element.multiple || element.size > 1 ? 'listbox' : 'combobox';
    if (tag === 'a' || tag === 'area') return element.hasAttribute('href') ? 'link' : 'generic';
    if (tag === 'img') return attr(element, 'alt') === '' && !named(element) && !focusable(element) ? 'none' : 'image';
    if (tag === 'table' || TABLE_PARTS.has(tag)) return tableRole(element);
    if (tag === 'form') return named(element) ? 'form' : 'generic';
    if (tag === 'section') return named(element) ? 'region' : 'generic';
    if (tag === 'header' || tag === 'footer') {
      return element.parentElement?.closest('article, section, main, nav, aside') ? 'generic' : tag === 'header' ? 'banner' : 'contentinfo';
    }
    return TAG_ROLES[tag] ?? 'generic';
  };
  const roleOf = (element: Element) => {
    const explicit = clean(attr(element, 'role')).split(' ')[0];
    if (explicit === 'presentation' || explicit === 'none') return focusable(element) ? implicitRole(element) : 'none';
    if (explicit) return explicit === 'img' ? 'image' : explicit;
    if (element instanceof HTMLElement && element.isContentEditable && !element.parentElement?.isContentEditable
      && tagOf(element) !== 'body' && tagOf(element) !== 'html') return 'textbox';
    const implicit = implicitRole(element);
    return implicit === 'generic' && attr(element, 'draggable') === 'true' ? 'group' : implicit;
  };

  /** Content that is not rendered or that the page has taken away from assistive technology. */
  const hidden = (element: Element) => {
    if (attr(element, 'aria-hidden') === 'true' || (element as HTMLElement).inert) return true;
    const tag = tagOf(element);
    const parent = parentOf(element);
    if (parent && tagOf(parent) === 'details' && !(parent as HTMLDetailsElement).open
      && element !== parent.querySelector(':scope > summary')) return true;
    if (parent && styleOf(parent).contentVisibility === 'hidden') return true;
    // The options of a closed select have no box of their own.
    if (tag === 'option' || tag === 'optgroup') return false;
    return styleOf(element).display === 'none';
  };
  const cased = (element: Element, text: string) => {
    switch (styleOf(element).textTransform) {
      case 'uppercase': return text.toUpperCase();
      case 'lowercase': return text.toLowerCase();
      case 'capitalize': return text.replace(/(^|\s)\p{L}/gu, (letter) => letter.toUpperCase());
      default: return text;
    }
  };
  /** The text of a `::before` or `::after`, from its strings and `attr()`s or its alternative text. */
  const generated = { '::before': new Map<Element, string>(), '::after': new Map<Element, string>() };
  // Asked for by the walk and by every name the element is part of, and costly to compute.
  const pseudo = (element: Element, which: '::before' | '::after') => {
    let text = generated[which].get(element);
    if (text === undefined) generated[which].set(element, text = readPseudo(element, which));
    return text;
  };
  const readPseudo = (element: Element, which: '::before' | '::after') => {
    const style = getComputedStyle(element, which);
    if (style.display === 'none' || style.visibility !== 'visible' || masked(element)) return '';
    let content = style.content;
    if (!content || content === 'none' || content === 'normal' || content === '-moz-alt-content') return '';
    const alternative = content.match(/\/\s*((?:"(?:[^"\\]|\\.)*"\s*)+)$/);
    if (alternative) content = alternative[1];
    let text = '';
    for (const [, quoted, attribute] of content.matchAll(/"((?:[^"\\]|\\.)*)"|attr\(\s*([\w-]+)[^)]*\)/g)) {
      text += attribute ? attr(element, attribute) ?? '' : quoted.replace(/\\(.)/g, '$1');
    }
    const block = !/^(inline|contents)$/.test(style.display);
    return block && text ? ` ${text} ` : text;
  };

  const referenced = (element: Element, attribute: string) => {
    const root = element.getRootNode() as Document | ShadowRoot;
    return clean(attr(element, attribute)).split(' ')
      .flatMap((id) => (id ? root.getElementById(id) ?? [] : []));
  };
  const controlValue = (element: Element, role: string) => {
    if (masked(element) || element instanceof HTMLInputElement && element.type === 'password') return undefined;
    if (element instanceof HTMLSelectElement) return Array.from(element.selectedOptions, (option) => option.label).join(' ');
    if (element instanceof HTMLInputElement) {
      return /^(text|search|email|url|tel|number|range)$/.test(element.type) ? element.value : undefined;
    }
    if (element instanceof HTMLTextAreaElement) return element.value;
    if (role === 'slider' || role === 'spinbutton') return attr(element, 'aria-valuetext') ?? attr(element, 'aria-valuenow') ?? '';
    if (role === 'textbox' || role === 'searchbox') return unmaskedText(element);
    return undefined;
  };

  interface Traversal { seen: Set<Element>; referencedHidden: boolean; followReferences: boolean; referenced?: Element }
  const contentText = (element: Element, traversal: Traversal) => {
    const parts = [pseudo(element, '::before')];
    for (const child of childrenOf(element)) {
      if (child instanceof Text) {
        const parent = parentOf(child);
        if (!(parent && masked(parent)) && (traversal.referencedHidden || !parent || styleOf(parent).visibility === 'visible')) {
          parts.push(parent ? cased(parent, child.data) : child.data);
        }
      } else if (child instanceof Element) parts.push(textAlternative(child, traversal));
    }
    parts.push(pseudo(element, '::after'));
    return parts.join('');
  };
  /** What an element adds to the name of one that contains it or refers to it. */
  const textAlternative = (element: Element, traversal: Traversal): string => {
    const tag = tagOf(element);
    if (traversal.seen.has(element) || SKIPPED_TAGS.has(tag) && element !== traversal.referenced) return '';
    if (!traversal.referencedHidden && hidden(element)) return '';
    traversal.seen.add(element);
    if (tag === 'br') return ' ';
    const own = () => {
      if (traversal.followReferences) {
        const references = referenced(element, 'aria-labelledby');
        if (references.length) return references.map((target) => labelText(target, traversal.seen)).join(' ');
      }
      const role = roleOf(element);
      if (FIELDS.has(role) || role === 'listbox') return controlValue(element, role) ?? '';
      const label = attr(element, 'aria-label');
      if (clean(label)) return label!;
      const native = nativeName(element, traversal.seen);
      if (native !== undefined) return native;
      // A section of the page says nothing for the link or button around it.
      const content = SECTIONS.has(role) && element !== traversal.referenced ? '' : contentText(element, traversal);
      // Blank content, such as a lone no-break space, still parts the words around it.
      return clean(content) ? content : attr(element, 'title') || content;
    };
    const text = own();
    // Boxes of their own stand apart from the words around them, as do images and fields.
    return /^(inline|contents|ruby|ruby-text)$/.test(styleOf(element).display) && !REPLACED.has(tag) ? text : ` ${text} `;
  };
  /** The text of an element that labels another one. It counts even when the label itself is hidden. */
  const labelText = (target: Element, seen: Set<Element>) => {
    const traversal = {
      seen, referencedHidden: hidden(target) || styleOf(target).visibility !== 'visible', followReferences: false, referenced: target,
    };
    seen.delete(target);
    return textAlternative(target, traversal);
  };
  /** A name from the element's own HTML or SVG features, if it has them. */
  const nativeName = (element: Element, seen: Set<Element>): string | undefined => {
    const tag = tagOf(element);
    // What names a masked button or option is the text that is masked.
    if (masked(element) && (element instanceof HTMLOptionElement || element instanceof HTMLInputElement)) return undefined;
    if (element instanceof HTMLInputElement) {
      if (/^(button|submit|reset)$/.test(element.type)) return element.value || (element.type === 'submit' ? 'Submit' : element.type === 'reset' ? 'Reset' : undefined);
      if (element.type === 'image') return attr(element, 'alt') || element.value || attr(element, 'title') || 'Submit';
    }
    if (tag === 'img' || tag === 'area') return attr(element, 'alt') ?? undefined;
    if (element instanceof SVGElement) return element.querySelector(':scope > title')?.textContent ?? undefined;
    if (element instanceof HTMLOptionElement) return element.label;
    if (tag === 'optgroup') return attr(element, 'label') ?? undefined;
    const caption = tag === 'table' ? (element as HTMLTableElement).caption
      : tag === 'fieldset' ? element.querySelector(':scope > legend')
        : tag === 'figure' ? element.querySelector(':scope > figcaption') : null;
    return caption ? labelText(caption, seen) : undefined;
  };
  const nameOf = (element: Element, role: string) => {
    const seen = new Set<Element>();
    const references = referenced(element, 'aria-labelledby');
    if (references.length) {
      const text = clean(references.map((target) => labelText(target, seen)).join(' '));
      if (text) return text;
    }
    const label = clean(attr(element, 'aria-label'));
    if (label) return label;
    const labels = (element as HTMLInputElement).labels;
    if (labels?.length) {
      const text = clean(Array.from(labels, (item) => labelText(item, new Set([element]))).join(' '));
      if (text) return text;
    }
    if (element instanceof HTMLInputElement && element.type === 'file') return 'Choose File';
    const native = nativeName(element, new Set([element]));
    if (native !== undefined && clean(native)) return clean(native);
    // A row is named by its cells only where the rows themselves are what is chosen.
    const fromContent = FROM_CONTENT.has(role) || (role === 'row' && !!element.closest('[role=treegrid]'));
    if (fromContent) {
      const text = clean(contentText(element, { seen: new Set([element]), referencedHidden: false, followReferences: true }));
      if (text) return text;
    }
    return clean(attr(element, 'title')) || (FIELDS.has(role)
      ? clean(attr(element, 'placeholder') ?? attr(element, 'aria-placeholder')) : '');
  };

  const onScreen = (rects: DOMRectList | DOMRect[]) => Array.from(rects)
    .some((rect) => rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight);
  const add = (id: number, role: string, name: string, inViewport: boolean, extra: Partial<{
    value: string; properties: [string, unknown][]; attributes: Record<string, string>;
  }> = {}) => {
    const node: WalkedNode = [id, role, name, extra.value ?? null, extra.properties ?? [], extra.attributes ?? null, inViewport, []];
    nodes.push(node);
    return node;
  };

  const activeElements = new Set<Element>();
  for (let active = document.activeElement; active; active = active.shadowRoot?.activeElement ?? null) activeElements.add(active);
  /** The page is focused on an element, not merely on itself. */
  const focused = (element: Element) => activeElements.has(element) && element !== document.body && element !== document.documentElement;

  const properties = (element: Element, role: string) => {
    const out: [string, unknown][] = [];
    if (role === 'heading') out.push(['level', Number(attr(element, 'aria-level') ?? (/^h([1-6])$/.exec(tagOf(element))?.[1] ?? 2))]);
    const native = element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio');
    if (native) {
      const input = element as HTMLInputElement;
      out.push(['checked', input.indeterminate ? 'mixed' : input.checked]);
    }
    for (const name of native ? ['pressed', 'selected', 'expanded'] : ['checked', 'pressed', 'selected', 'expanded']) {
      const value = attr(element, `aria-${name}`);
      if (value === 'true' || value === 'false' || value === 'mixed') out.push([name, value === 'mixed' ? 'mixed' : value === 'true']);
    }
    if (element instanceof HTMLOptionElement) out.push(['selected', element.selected]);
    if (tagOf(element) === 'summary') out.push(['expanded', !!(element.parentElement as HTMLDetailsElement | null)?.open]);
    if (element instanceof HTMLSelectElement && role === 'combobox') out.push(['expanded', element.matches(':open')]);
    if (element.matches(':disabled') || attr(element, 'aria-disabled') === 'true') out.push(['disabled', true]);
    if (focused(element)) out.push(['focused', true]);
    return out;
  };

  const walk = (node: Node, parent: WalkedNode, visible: boolean, depth: number) => {
    if (depth > 200) return;
    if (node instanceof Text) {
      const holder = parentOf(node);
      if (!visible || !clean(node.data) || holder && masked(holder)) return;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = range.getClientRects();
      if (!rects.length) return;
      const id = idOf(node);
      add(id, 'StaticText', holder ? cased(holder, node.data) : node.data, onScreen(rects));
      parent[7].push(id);
      return;
    }
    if (!(node instanceof Element)) return;
    const tag = tagOf(node);
    if (SKIPPED_TAGS.has(tag) || hidden(node)) return;
    const style = styleOf(node);
    const option = tag === 'option' || tag === 'optgroup';
    const seen = option || style.visibility === 'visible';
    const role = seen ? roleOf(node) : 'none';
    const attributes: Record<string, string> = {};
    for (const name of ['href', 'draggable', 'type']) {
      const value = attr(node, name);
      if (value !== null) attributes[name] = value;
    }
    let value = FIELDS.has(role) ? controlValue(node, role) : undefined;
    if (node instanceof HTMLInputElement && node.type === 'file') {
      value = Array.from(node.files ?? [], (file) => file.name).join(', ') || 'No file chosen';
    }
    const inViewport = option || style.display === 'contents' || onScreen(node.getClientRects());
    const id = idOf(node);
    const item = add(id, role, role === 'none' || role === 'generic' && !named(node) ? '' : nameOf(node, role), inViewport,
      { value, properties: seen ? properties(node, role) : [], attributes });
    parent[7].push(id);
    if (tag === 'iframe' || tag === 'frame') {
      owners.push({ id, name: attr(node, 'name') ?? '', elementId: node.id });
      windows.push((node as HTMLIFrameElement).contentWindow);
      return;
    }
    // Their insides are native controls, or content shown only where the element cannot be.
    if (/^(input|textarea|img|video|audio|progress|meter)$/.test(tag)) return;
    for (const which of ['::before', '::after'] as const) {
      if (which === '::after') for (const child of childrenOf(node)) walk(child, item, seen, depth + 1);
      const text = seen ? pseudo(node, which) : '';
      if (clean(text)) {
        const generatedId = idOf(node, which);
        add(generatedId, 'StaticText', text, inViewport);
        item[7].push(generatedId);
      }
    }
  };

  // Frames are also listed where their content is not reported, so look for them apart from the walk.
  const findFrames = (root: Document | ShadowRoot) => {
    for (const element of root.querySelectorAll('*')) {
      if (element instanceof HTMLIFrameElement || element instanceof HTMLFrameElement) {
        owners.push({ id: idOf(element), name: element.getAttribute('name') ?? '', elementId: element.id });
        windows.push(element.contentWindow);
      }
      if (element.shadowRoot) findFrames(element.shadowRoot);
    }
  };

  if (withNodes) {
    const root = add(idOf(document), 'RootWebArea', document.title, true);
    // Not only the body: a script can put elements beside it.
    if (document.documentElement) walk(document.documentElement, root, true, 0);
  } else findFrames(document);

  const json = JSON.stringify({ token: state.token, url: location.href, title: document.title, nodes, owners });
  state.chunks = [];
  for (let at = 0; at < json.length; at += chunkLength) state.chunks.push(json.slice(at, at + chunkLength));
  return [state.chunks.length, state.chunks[0], ...windows];
}

/** A further piece of the last walk's reply. */
export function readChunk(index: number) {
  return (globalThis as typeof globalThis & { [key: symbol]: SandboxState | undefined })[Symbol.for('browser-pact')]?.chunks[index];
}

/**
 * The elements that match a selector of `browser_snapshot`'s `root`, with the node ID of the first one.
 * `find` is `findElements` of the page scripts.
 */
export function matchRoot(
  find: (spec: TargetSpec) => Element[] & { total: number; visibleCount: number; info: unknown[] },
  value: TargetSpec,
) {
  const state = (globalThis as typeof globalThis & { [key: symbol]: SandboxState | undefined })[Symbol.for('browser-pact')]!;
  let spec = value;
  // `main` means the visible main landmark.
  if (spec.kind === 'css' && spec.value === 'main') {
    const query = ['main', '[role=main]'].find((selector) => !!document.querySelector(selector)?.getClientRects().length);
    spec = { kind: 'css', value: query ?? 'main, [role=main]' };
  }
  try {
    const found = find(spec);
    const first = found[0];
    const id = first && nodeId(state, first);
    return JSON.stringify({ total: found.total, visibleCount: found.visibleCount, info: found.info, id });
  } catch (error) {
    return JSON.stringify({ invalid: (error as Error).message });
  }
}

/**
 * What is at a point of the frame's view, as Chrome's picker finds it: the control around it, through open shadow
 * roots. An iframe comes back as its window, to be asked in turn. `hit`, `semanticTarget`, `labelFor`,
 * `frameContentBox` and `transformOf` are the extension's own, sent along.
 */
export function pickAt(x: number, y: number) {
  let element: Element | null = hit.call(document, x, y);
  while (element?.shadowRoot) {
    const inner: Element | null = hit.call(element.shadowRoot, x, y);
    if (!inner) break;
    element = inner;
  }
  if (!element || /^(embed|object)$/.test(element.localName)) return null;
  if (element instanceof HTMLIFrameElement || element instanceof HTMLFrameElement) {
    return [element.contentWindow, JSON.stringify({ box: frameContentBox(element) })];
  }
  const target = semanticTarget.call(element);
  const state = sandboxState();
  return [null, JSON.stringify({ token: state.token, id: nodeId(state, target), address: location.href, ...labelFor.call(target) })];
}
// Sent to Firefox with `pickAt`, where they are its helpers.
declare const hit: (this: Document | ShadowRoot, x: number, y: number) => Element | null;
declare const semanticTarget: (this: Element) => Element;
declare const labelFor: (this: Element) => { kind: string; label: string };
declare const frameContentBox: (frame: HTMLIFrameElement | HTMLFrameElement) => FrameBox | null;
