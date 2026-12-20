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
  /** Backend node id of the owning `<iframe>`; the document is stitched in at that node. */
  ownerBackendNodeId?: number;
  ownerSessionId?: string;
  nodes: AXNode[];
  dom?: Map<number, DomInfo>;
}
export interface SnapshotTree { url: string; title: string; documents: SnapshotDocument[] }

export interface RefEntry { ref: number; sessionId: string; backendNodeId: number; role: string; name: string; frameId?: string }

export interface SnapshotRefs {
  allocate(sessionId: string | undefined, backendNodeId: number, role: string, name: string, frameId?: string): number;
  get(ref: number): RefEntry | undefined;
  find(sessionId: string | undefined, backendNodeId: number): RefEntry | undefined;
  clear(): void;
  readonly size: number;
}

export function createSnapshotRefs(): SnapshotRefs {
  const byKey = new Map<string, RefEntry>();
  const byRef = new Map<number, RefEntry>();
  let next = 1;
  const key = (sessionId: string | undefined, backendNodeId: number) => `${sessionId ?? ''}:${backendNodeId}`;
  return {
    allocate(sessionId, backendNodeId, role, name, frameId) {
      const existing = byKey.get(key(sessionId, backendNodeId));
      if (existing) { existing.role = role; existing.name = name; existing.frameId = frameId ?? existing.frameId; return existing.ref; }
      const entry = { ref: next, sessionId: sessionId ?? '', backendNodeId, role, name, frameId };
      next += 1;
      byKey.set(key(sessionId, backendNodeId), entry);
      byRef.set(entry.ref, entry);
      return entry.ref;
    },
    get: (ref) => byRef.get(ref),
    find: (sessionId, backendNodeId) => byKey.get(key(sessionId, backendNodeId)),
    clear() { byKey.clear(); byRef.clear(); next = 1; },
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
const DEFAULT_MAX_LINES = 1500;

interface Item {
  frameId?: string;
  role: string;
  name: string;
  value?: string;
  sessionId: string;
  backendNodeId?: number;
  props: string[];
  wantsRef: boolean;
  inViewport: boolean;
  children: Item[];
  isText: boolean;
  keep?: boolean;
}

function str(value: AXValue | undefined): string {
  const v = value?.value;
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

function cut(text: string, max: number): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

function cutExact(text: string, max: number): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  return chars.slice(0, max).join('');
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

function properties(node: AXNode, role: string, dom: DomInfo | undefined, pageUrl: string): { props: string[]; draggable: boolean } {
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
  if (role === 'link') {
    const href = linkHref(dom?.attributes?.href ?? (typeof byName.get('url')?.value === 'string' ? String(byName.get('url')!.value) : undefined), pageUrl);
    if (href) props.push(`href=${href}`);
  }
  const draggable = dom?.attributes?.draggable === 'true';
  if (draggable) props.push('draggable');
  return { props, draggable };
}

function secretValue(dom: DomInfo | undefined, value: string): boolean {
  return dom?.attributes?.type === 'password' || /^[•●*·]+$/.test(value);
}

function buildItems(tree: SnapshotTree): Item[] {
  const nodeIndex = new Map<string, { doc: SnapshotDocument; node: AXNode; byId: Map<string, AXNode> }>();
  const owners = new Map<string, SnapshotDocument[]>();
  tree.documents.forEach((doc) => {
    const byId = new Map(doc.nodes.map((node) => [node.nodeId, node]));
    for (const node of doc.nodes) {
      if (node.backendDOMNodeId !== undefined) {
        nodeIndex.set(`${doc.sessionId ?? ''}:${node.backendDOMNodeId}`, { doc, node, byId });
      }
    }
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

    if (node.ignored || SKIP_ROLES.has(role) || role === '') return childrenOf(parentName);
    if (role === 'StaticText') {
      if (fieldAncestor) return [];
      const text = name.replace(/\s+/g, ' ').trim();
      if (!text || (parentName && parentName.replace(/\s+/g, ' ').includes(text))) return [];
      return [{
        role: 'text', name: cutExact(text, MAX_TEXT), sessionId, frameId: doc.frameId, props: [], wantsRef: false,
        inViewport: dom?.inViewport !== false, children: [], isText: true,
      }];
    }
    const printedRole = role === 'Iframe' ? 'iframe' : role;
    const { props, draggable } = properties(node, printedRole, dom, tree.url);
    if (COLLAPSE_ROLES.has(role) && !name && !draggable) return childrenOf(parentName);

    let value: string | undefined;
    const rawValue = str(node.value);
    if (rawValue && !secretValue(dom, rawValue) && rawValue !== name) value = cut(rawValue, MAX_VALUE);
    const children = childrenOf(name || parentName);
    const wantsRef = REF_ROLES.has(printedRole) || (NAMED_REF_ROLES.has(printedRole) && !!name) || draggable;
    return [{
      role: printedRole, name: printedRole === 'iframe' ? '' : cut(name, MAX_NAME), value, sessionId, frameId: doc.frameId, backendNodeId: node.backendDOMNodeId,
      props, wantsRef, inViewport: dom?.inViewport !== false, children, isText: false,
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
    item.keep = !viewportOnly || item.inViewport || childKept;
    any ||= item.keep;
  }
  return any;
}

function findRoot(items: Item[], sessionId: string, backendNodeId: number): Item | undefined {
  for (const item of items) {
    if (item.sessionId === sessionId && item.backendNodeId === backendNodeId) return item;
    const inner = findRoot(item.children, sessionId, backendNodeId);
    if (inner) return inner;
  }
  return undefined;
}

function anyOmitted(items: Item[]): boolean {
  return items.some((item) => !item.keep || anyOmitted(item.children));
}

export function buildSnapshot(tree: SnapshotTree, options: SnapshotOptions): string {
  const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
  const viewportOnly = options.scope === 'viewport';
  let items = buildItems(tree);
  if (options.root !== undefined) {
    const entry = /^@(\d+)$/.test(options.root) ? options.refs.get(Number(options.root.slice(1))) : undefined;
    const found = entry && findRoot(items, entry.sessionId, entry.backendNodeId);
    items = found ? [found] : [];
  }
  markKept(items, viewportOnly);
  const omitted = viewportOnly && anyOmitted(items);

  const lines: string[] = [];
  let truncated = false;
  function emit(list: Item[], depth: number) {
    for (const item of list) {
      if (!item.keep) continue;
      if (lines.length >= maxLines) { truncated = true; return; }
      let line = `${'  '.repeat(depth)}- ${item.role}`;
      if (item.isText) line += ` ${JSON.stringify(item.name)}`;
      else {
        if (item.name) line += ` ${JSON.stringify(item.name)}`;
        if (item.wantsRef && item.backendNodeId !== undefined) {
          line += ` @${options.refs.allocate(item.sessionId, item.backendNodeId, item.role, item.name, item.frameId)}`;
        }
        if (item.value !== undefined) line += ` value=${JSON.stringify(item.value)}`;
        for (const prop of item.props) line += ` [${prop}]`;
      }
      lines.push(line);
      emit(item.children, depth + 1);
      if (truncated) return;
    }
  }
  emit(items, 0);

  const out = [`url: ${tree.url}`, `title: ${tree.title}`, ...lines];
  if (truncated) out.push(`(output truncated at ${maxLines} lines; pass a root or a larger maxLines)`);
  if (omitted) out.push('(content below the viewport or outside it was omitted; use snapshotScope full_page to include it)');
  return out.join('\n');
}
