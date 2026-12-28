import type { ElementPointerTarget } from '../shared/protocol.ts';

export interface AXValue { type?: string; value?: unknown }
export interface AXNode {
  nodeId: string;
  ignored?: boolean;
  role?: AXValue;
  name?: AXValue;
  value?: AXValue;
  backendDOMNodeId?: number;
  childIds?: string[];
  properties?: { name: string; value: AXValue }[];
}
export interface DomInfo {
  attributes?: Record<string, string | undefined>;
  inViewport?: boolean;
  /** The node belongs to the extension's overlay. */
  overlay?: boolean;
}
export interface SnapshotDocument {
  sessionId?: string;
  frameId?: string;
  loaderId?: string;
  /** Backend node id of the owning `<iframe>`; the document is stitched in at that node. */
  ownerBackendNodeId?: number;
  ownerSessionId?: string;
  nodes: AXNode[];
  dom?: Map<number, DomInfo>;
}
export interface SnapshotTree { url: string; title: string; documents: SnapshotDocument[] }

export interface RefEntry {
  ref: number; sessionId: string; backendNodeId: number; role: string; name: string; frameId?: string; loaderId?: string;
}

export interface SnapshotRefs {
  allocate(sessionId: string | undefined, backendNodeId: number, role: string, name: string, frameId?: string): number;
  allocatePointer(target: ElementPointerTarget): number;
  get(ref: number): RefEntry | undefined;
  find(sessionId: string | undefined, backendNodeId: number): RefEntry | undefined;
  clear(): void;
  readonly size: number;
}

export function createSnapshotRefs(): SnapshotRefs {
  const byKey = new Map<string, RefEntry>();
  const byRef = new Map<number, RefEntry>();
  let next = 1;
  let hasPointers = false;
  const key = (sessionId: string | undefined, backendNodeId: number) => `${sessionId ?? ''}:${backendNodeId}`;
  function add(key: string, details: Omit<RefEntry, 'ref'>) {
    const entry = { ...details, ref: next++ };
    byKey.set(key, entry);
    byRef.set(entry.ref, entry);
    return entry.ref;
  }
  return {
    allocate(sessionId, backendNodeId, role, name, frameId) {
      const existing = byKey.get(key(sessionId, backendNodeId));
      if (existing) { existing.role = role; existing.name = name; existing.frameId = frameId ?? existing.frameId; return existing.ref; }
      return add(key(sessionId, backendNodeId), { sessionId: sessionId ?? '', backendNodeId, role, name, frameId });
    },
    allocatePointer({ frameId, loaderId, backendNodeId }) {
      const pointerKey = `pointer:${frameId}:${loaderId}:${backendNodeId}`;
      hasPointers = true;
      return byKey.get(pointerKey)?.ref ?? add(pointerKey, { frameId, loaderId, backendNodeId, sessionId: '', role: '', name: '' });
    },
    get: (ref) => byRef.get(ref),
    find: (sessionId, backendNodeId) => byKey.get(key(sessionId, backendNodeId)),
    clear() {
      byKey.clear();
      byRef.clear();
      // A ref delivered in a Give-back note can outlive this page in the conversation.
      if (!hasPointers) next = 1;
    },
    get size() { return byRef.size; },
  };
}

export interface SnapshotOptions {
  scope: 'viewport' | 'full_page';
  refs: SnapshotRefs;
  /** `@N` of a ref. */
  root?: string;
  maxLines?: number;
}

const SKIP_ROLES = new Set(['InlineTextBox', 'LineBreak', 'none', 'presentation', 'ListMarker', 'RootWebArea', 'WebArea', 'LabelText']);
const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'textarea', 'slider']);
const COLLAPSE_ROLES = new Set([
  'generic', 'div', 'group', 'paragraph', 'Section', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell',
]);
const REF_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'menuitem',
  'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'treeitem', 'iframe', 'textarea',
  'columnheader', 'cell', 'gridcell', 'row', 'video', 'audio', 'PopUpButton', 'DisclosureTriangle', 'ComboBoxSelect',
  'ColorWell', 'rowheader', 'menu', 'menubar',
]);
const NAMED_REF_ROLES = new Set(['heading', 'img', 'image']);
const TRI_STATE = ['checked', 'pressed', 'expanded', 'selected'] as const;
const MAX_NAME = 160;
const MAX_VALUE = 120;
const MAX_TEXT = 200;
const MAX_HREF = 80;
export const DEFAULT_SNAPSHOT_MAX_LINES = 1500;
const DEFAULT_ROOTED_MAX_LINES = 5000;
const RUN_ROLES = new Map([
  ['row', 'rows'], ['listitem', 'list items'], ['option', 'options'], ['treeitem', 'tree items'],
]);
const CELL_ROLES = new Set(['cell', 'gridcell', 'columnheader', 'rowheader']);
const ACTIVE_PROPERTIES = new Set(['focused', 'selected', 'checked']);

interface Item {
  document: SnapshotDocument;
  role: string;
  name: string;
  value?: string;
  sessionId: string;
  backendNodeId?: number;
  props: string[];
  shortenedHref?: boolean;
  wantsRef: boolean;
  inViewport: boolean;
  children: Item[];
  isText: boolean;
  transparent?: boolean;
  active: boolean;
  keep?: boolean;
}

function str(value: AXValue | undefined): string {
  const v = value?.value;
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

function prefix(characters: Iterable<string>, max: number, suffix = '…'): string {
  let result = '';
  let count = 0;
  for (const character of characters) {
    if (count === max) return result + suffix;
    result += character;
    count += 1;
  }
  return result;
}

function* normalizedCharacters(text: string): Generator<string> {
  let started = false;
  let space = false;
  for (const character of text) {
    if (/\s/.test(character)) {
      space = started;
    } else {
      if (space) yield ' ';
      yield character;
      space = false;
      started = true;
    }
  }
}

function truthy(value: AXValue | undefined): boolean {
  return value?.value === true || value?.value === 'true';
}

function linkHref(href: string | undefined, pageUrl: string): string | undefined {
  if (!href) return undefined;
  let target: URL;
  let page: URL;
  try { page = new URL(pageUrl); target = new URL(href, page); } catch { return href; }
  if (target.origin !== page.origin) return target.href;
  const fragment = target.hash === '#' ? '' : target.hash;
  if (target.pathname === page.pathname && target.search === page.search) return fragment || undefined;
  return `${target.pathname}${target.search}${target.hash === '#' ? '' : target.hash}`;
}

function properties(node: AXNode, role: string, dom: DomInfo | undefined, pageUrl: string, compact: boolean) {
  const byName = new Map((node.properties ?? []).map((property) => [property.name, property.value]));
  const props: string[] = [];
  const level = byName.get('level');
  if (level?.value !== undefined && role === 'heading') props.push(`level=${String(level.value)}`);
  for (const name of TRI_STATE) {
    const value = byName.get(name);
    if (value?.value === undefined) continue;
    if (truthy(value)) props.push(name);
    else if (value.value === 'mixed') props.push(`${name}=mixed`);
    else if (name === 'expanded') props.push('expanded=false');
  }
  if (truthy(byName.get('disabled'))) props.push('disabled');
  if (truthy(byName.get('focused'))) props.push('focused');
  let shortenedHref = false;
  if (role === 'link') {
    const href = linkHref(dom?.attributes?.href ?? (typeof byName.get('url')?.value === 'string' ? String(byName.get('url')!.value) : undefined), pageUrl);
    if (href) {
      const displayed = compact ? prefix(href, MAX_HREF) : href;
      shortenedHref = displayed !== href;
      props.push(`href=${displayed}`);
    }
  }
  const draggable = dom?.attributes?.draggable === 'true';
  if (draggable) props.push('draggable');
  return { props, draggable, shortenedHref };
}

function secretValue(dom: DomInfo | undefined, value: string): boolean {
  return dom?.attributes?.type === 'password' || /^[•●*·]+$/.test(value);
}

function buildItems(tree: SnapshotTree, compact: boolean): Item[] {
  const owners = new Map<string, SnapshotDocument[]>();
  tree.documents.forEach((doc) => {
    if (doc.ownerBackendNodeId !== undefined) {
      const ownerKey = `${doc.ownerSessionId ?? ''}:${doc.ownerBackendNodeId}`;
      owners.set(ownerKey, [...(owners.get(ownerKey) ?? []), doc]);
    }
  });

  function rootsOf(doc: SnapshotDocument): AXNode[] {
    const children = new Set(doc.nodes.flatMap((node) => node.childIds ?? []));
    return doc.nodes.filter((node) => !children.has(node.nodeId)).slice(0, 1);
  }

  function visit(doc: SnapshotDocument, byId: Map<string, AXNode>, node: AXNode, parentName: string, depth: number, fieldAncestor = false): Item[] {
    if (depth > 200) return [];
    const role = str(node.role);
    const dom = node.backendDOMNodeId === undefined ? undefined : doc.dom?.get(node.backendDOMNodeId);
    if (dom?.overlay) return [];
    const sessionId = doc.sessionId ?? '';
    const name = str(node.name);

    const inField = fieldAncestor || FIELD_ROLES.has(role);
    const childrenOf = (childParentName: string): Item[] => {
      const children = (node.childIds ?? []).flatMap((id) => {
        const child = byId.get(id);
        return child ? visit(doc, byId, child, childParentName, depth + 1, inField) : [];
      });
      const stitched = node.backendDOMNodeId === undefined
        ? [] : owners.get(`${sessionId}:${node.backendDOMNodeId}`) ?? [];
      for (const child of stitched) {
        const childById = new Map(child.nodes.map((n) => [n.nodeId, n]));
        for (const root of rootsOf(child)) children.push(...visit(child, childById, root, '', depth + 1, false));
      }
      return children;
    };

    const skipped = node.ignored || SKIP_ROLES.has(role) || role === '';
    if (!skipped && role === 'StaticText') {
      if (fieldAncestor) return [];
      if (!compact && parentName && parentName.replace(/\s+/g, ' ').includes(name.replace(/\s+/g, ' ').trim())) return [];
      const text = prefix(normalizedCharacters(name), MAX_TEXT, '');
      if (!text) return [];
      return [{
        role: 'text', name: text, sessionId, document: doc, props: [], wantsRef: false,
        inViewport: dom?.inViewport !== false, children: [], isText: true, active: false,
      }];
    }
    const printedRole = role === 'Iframe' ? 'iframe' : role;
    const { props, draggable, shortenedHref } = skipped ? { props: [], draggable: false, shortenedHref: false }
      : properties(node, printedRole, dom, tree.url, compact);
    const transparent = skipped || (COLLAPSE_ROLES.has(role) && !name && !draggable);
    const children = childrenOf(transparent ? parentName : name || parentName);
    const active = children.some((child) => child.active) || (node.properties ?? []).some(({ name, value }) =>
      ACTIVE_PROPERTIES.has(name) && (truthy(value) || value.value === 'mixed'));

    let value: string | undefined;
    const rawValue = str(node.value);
    if (rawValue && !secretValue(dom, rawValue) && rawValue !== name) value = prefix(normalizedCharacters(rawValue), MAX_VALUE);
    const wantsRef = REF_ROLES.has(printedRole) || (NAMED_REF_ROLES.has(printedRole) && !!name) || draggable;
    return [{
      role: printedRole, name: printedRole === 'iframe' ? '' : prefix(normalizedCharacters(name), MAX_NAME),
      value, sessionId, document: doc, backendNodeId: node.backendDOMNodeId,
      props, shortenedHref, wantsRef, inViewport: dom?.inViewport !== false, children, isText: false, transparent, active,
    }];
  }

  const top = tree.documents[0];
  if (!top) return [];
  const byId = new Map(top.nodes.map((node) => [node.nodeId, node]));
  return rootsOf(top).flatMap((root) => visit(top, byId, root, '', 0));
}

function markKept(items: Item[], viewportOnly: boolean): boolean {
  let any = false;
  for (const item of items) {
    const childKept = markKept(item.children, viewportOnly);
    item.keep = childKept || (!item.transparent && (!viewportOnly || item.inViewport));
    any ||= item.keep;
  }
  return any;
}

function findRoot(items: Item[], entry: RefEntry): Item | undefined {
  for (const item of items) {
    const sameDocument = entry.loaderId === undefined ? item.sessionId === entry.sessionId
      : item.document.frameId === entry.frameId && item.document.loaderId === entry.loaderId;
    if (sameDocument && item.backendNodeId === entry.backendNodeId) return item;
    const inner = findRoot(item.children, entry);
    if (inner) return inner;
  }
  return undefined;
}

function anyOmitted(items: Item[]): boolean {
  return items.some((item) => (!item.transparent && !item.keep) || anyOmitted(item.children));
}

type AddressableItem = Item & { backendNodeId: number };
interface OmittedRun { count: number; label: string; container: AddressableItem }

function isAddressable(item: Item): item is AddressableItem {
  return item.backendNodeId !== undefined;
}

function* condenseRuns(items: Item[], container: AddressableItem): Generator<Item | OmittedRun> {
  for (let start = 0; start < items.length;) {
    const { role, transparent } = items[start];
    const label = transparent ? undefined : RUN_ROLES.get(role);
    let end = start + 1;
    if (label) {
      while (end < items.length && items[end].role === role && !items[end].transparent) end += 1;
    }
    if (label && end - start > 30) {
      const middle = items.slice(start + 20, end - 3);
      const count = middle.filter((item) => !item.active).length;
      yield* items.slice(start, start + 20);
      let summary = count ? { count, label: count === 1 ? label.slice(0, -1) : label, container } : undefined;
      for (const item of middle) {
        if (item.active) yield item;
        else if (summary) {
          yield summary;
          summary = undefined;
        }
      }
      yield* items.slice(end - 3, end);
    } else {
      yield* items.slice(start, end);
    }
    start = end;
  }
}

function printedChildren(items: Item[], document: SnapshotDocument): Item[] {
  return items.flatMap((item) => !item.keep || item.document !== document ? []
    : item.transparent ? printedChildren(item.children, document) : [item]);
}

function nameRepeatsCells(item: Item): boolean {
  if (item.role !== 'row' || !item.name) return false;
  const names = printedChildren(item.children, item.document).filter((child) => CELL_ROLES.has(child.role)).map((cell) => cell.name);
  return names.filter(Boolean).join(' ') === item.name;
}

export function buildSnapshot(tree: SnapshotTree, options: SnapshotOptions): string {
  const maxLines = options.maxLines ?? (options.root === undefined ? DEFAULT_SNAPSHOT_MAX_LINES : DEFAULT_ROOTED_MAX_LINES);
  const compact = options.root === undefined && options.maxLines === undefined;
  const viewportOnly = options.scope === 'viewport';
  let items = buildItems(tree, compact);
  if (options.root !== undefined) {
    const entry = /^@(\d+)$/.test(options.root) ? options.refs.get(Number(options.root.slice(1))) : undefined;
    const found = entry && findRoot(items, entry);
    items = found ? [found] : [];
  }
  markKept(items, viewportOnly);
  const omitted = viewportOnly && anyOmitted(items);

  const lines: string[] = [];
  const expansionScope = viewportOnly ? '' : ' and scope: "full_page"';
  let truncated = false;
  let shortenedHref = false;
  function ref(item: AddressableItem): string {
    return `@${options.refs.allocate(item.sessionId, item.backendNodeId, item.role, item.name, item.document.frameId)}`;
  }
  function emit(list: Item[], depth: number, container?: AddressableItem, namedAncestor?: Item) {
    const visible = list.filter((item) => item.keep);
    const entries = compact && container ? condenseRuns(visible, container) : visible;
    const indent = '  '.repeat(depth);
    for (const item of entries) {
      if ('count' in item) {
        if (lines.length >= maxLines) { truncated = true; return; }
        lines.push(`${indent}… ${item.count} ${item.label} omitted (pass root="${ref(item.container)}"${expansionScope} to expand)`);
        continue;
      }
      const addressable = isAddressable(item) ? item : undefined;
      const localAncestor = item.document === namedAncestor?.document ? namedAncestor : undefined;
      if (item.transparent) {
        emit(item.children, depth, addressable ?? container, localAncestor);
        if (truncated) return;
        continue;
      }
      if (compact && item.isText && localAncestor?.name.includes(item.name)) continue;
      if (lines.length >= maxLines) { truncated = true; return; }
      const prefix = `${indent}- ${item.role}`;
      if (item.isText) {
        lines.push(`${prefix} ${JSON.stringify(item.name)}`);
        continue;
      }
      let details = '';
      if (item.wantsRef && addressable) details += ` ${ref(addressable)}`;
      if (item.value !== undefined) details += ` value=${JSON.stringify(item.value)}`;
      for (const prop of item.props) details += ` [${prop}]`;
      const lineIndex = lines.length;
      const name = item.name ? ` ${JSON.stringify(item.name)}` : '';
      lines.push(`${prefix}${name}${details}`);
      shortenedHref ||= item.shortenedHref === true;
      const repeatsCells = compact && nameRepeatsCells(item);
      const childAncestor = item.role === 'iframe' ? undefined : repeatsCells || !item.name ? localAncestor : item;
      emit(item.children, depth + 1, addressable ?? container, childAncestor);
      if (truncated) return;
      if (repeatsCells) lines[lineIndex] = `${prefix}${details}`;
    }
  }
  emit(items, 0);

  const out = [`url: ${tree.url}`, `title: ${tree.title}`, ...lines];
  if (truncated) out.push(`(output truncated at ${maxLines} lines; pass a root or a larger maxLines)`);
  if (omitted) out.push('(content below the viewport or outside it was omitted; use snapshotScope full_page to include it)');
  if (shortenedHref) out.push('(some hrefs were shortened. Pass root or maxLines to see them in full.)');
  return out.join('\n');
}
