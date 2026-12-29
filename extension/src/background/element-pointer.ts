import { maskCredentials, maskUrl } from '../../../shared/credential-mask.ts';
import { isLocalUrl } from '../../../shared/local-url.ts';
import type { ElementPointer, ElementPointerDescription, JsonObject, JsonValue } from '../../../shared/protocol.ts';
import { frameContentBox, transformOf } from '../frame-box.ts';
import type { Box } from '../overlay-messages.ts';
import { toFramePoint } from './frame-input-routing.ts';
import type { Point } from './frame-input-routing.ts';

export function pointerDescription(kind: string, label: string, address: string): ElementPointerDescription {
  const shorten = (value: string, length: number) => value.length > length ? value.slice(0, length).toWellFormed() + '…' : value;
  // A data address contains the document itself, including any initial field values.
  const safeAddress = /^data:/i.test(address) ? 'data:' : String(maskCredentials(address));
  const safeLabel = String(maskCredentials(label.replace(/(?:https?|wss?):\/\/[^\s<>"']+/gi, maskUrl)));
  return { kind: shorten(kind, 60), label: shorten(safeLabel, 160), address: shorten(safeAddress, 500) };
}

export type InspectPointerCommand = <T>(method: string, params: JsonObject, sessionId?: string) => Promise<T>;
type Frame = { id: string; loaderId: string; url: string; urlFragment?: string };
type Tree = { frame: Frame; childFrames?: Tree[] };
type Remote = { objectId?: string; value?: unknown };
type NodeInfo = { backendNodeId: number; localName: string; frameId?: string;
  shadowRoots?: { backendNodeId: number; shadowRootType: string }[] };

export function hit(this: Document | ShadowRoot, x: number, y: number) {
  return this.elementsFromPoint(x, y).find((element) =>
    element.getRootNode() === this && element.localName !== 'browser-pact-overlay') ?? null;
}

export function semanticTarget(this: Element) {
  const controls = 'button, a[href], input, select, textarea, label, summary, [contenteditable], [role]';
  return this.closest(controls) ?? this;
}

export function labelFor(this: Element) {
  function holdsValue(element: Element) {
    return (element as HTMLElement).isContentEditable || element.matches(
      'input, textarea, select, datalist, option, output, meter, progress, [value], [aria-valuenow], [aria-valuetext]',
    ) || /(?:^|\s)(?:textbox|searchbox|spinbutton|combobox|listbox|option|slider|scrollbar|meter|progressbar)(?:\s|$)/i
      .test(element.getAttribute('role') ?? '');
  }

  function readText(node: Node): string {
    if (node instanceof Element && (holdsValue(node) || node.matches('script, style, template'))) return '';
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    const children = node instanceof HTMLSlotElement ? node.assignedNodes({ flatten: true }) : [];
    return Array.from(children.length ? children : node.childNodes, readText).join(' ');
  }

  // A label reference or the picked element itself can start inside a field.
  function staticText(element: Element): string {
    for (let ancestor: Element | null = element; ancestor; ) {
      if (holdsValue(ancestor)) return '';
      const root = ancestor.getRootNode();
      ancestor = ancestor.assignedSlot ?? ancestor.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    return readText(element);
  }

  const root = this.getRootNode() as Document | ShadowRoot;
  const namedBy = (this.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
    .map((id) => root.getElementById(id)).map((element) => element ? staticText(element) : '').join(' ').trim();
  const labels = (this as HTMLInputElement).labels;
  const associated = labels ? Array.from(labels, staticText).join(' ').trim() : '';
  const role = this.getAttribute('role')?.trim().split(/\s+/)[0];
  const kind = role && /^[a-z][\w-]*$/i.test(role) ? role : this.localName;
  const label = namedBy || this.getAttribute('aria-label') || associated || this.getAttribute('alt')
    || staticText(this).trim() || this.getAttribute('title') || '';
  return { kind, label: label.replace(/\s+/g, ' ').trim() };
}

function findFrame(tree: Tree, id: string): Frame | undefined {
  if (tree.frame.id === id) return tree.frame;
  for (const child of tree.childFrames ?? []) {
    const found = findFrame(child, id);
    if (found) return found;
  }
}

export async function inspectElementPointer(
  tabId: number, point: Point, command: InspectPointerCommand, childSession: (frameId: string) => string | undefined,
): Promise<ElementPointer | undefined> {
  const frameTree = (sessionId?: string) => command<{ frameTree: Tree }>('Page.getFrameTree', {}, sessionId).then((result) => result.frameTree);
  let tree = await frameTree();
  let frame = tree.frame;
  let sessionId: string | undefined;
  const objectGroup = crypto.randomUUID();
  for (let depth = 0; depth < 50; depth++) {
    if (isLocalUrl(frame.url)) return;
    const { executionContextId } = await command<{ executionContextId: number }>('Page.createIsolatedWorld',
      { frameId: frame.id, worldName: 'browser-pact-element-picker' }, sessionId);
    const call = async (objectId: string, functionDeclaration: string, returnByValue = false, args: JsonValue[] = []) =>
      (await command<{ result: Remote }>('Runtime.callFunctionOn', {
        objectId, functionDeclaration, returnByValue, objectGroup, arguments: args.map((value) => ({ value })),
      }, sessionId)).result;
    const describe = async (objectId: string) =>
      (await command<{ node: NodeInfo }>('DOM.describeNode', { objectId, pierce: true }, sessionId)).node;
    let next: { frameId: string; point: Point } | undefined;
    try {
      const { result: document } = await command<{ result: Remote }>('Runtime.evaluate',
        { expression: 'document', contextId: executionContextId, objectGroup }, sessionId);
      if (!document.objectId) return;
      const at = async (objectId: string) => call(objectId, hit.toString(), false, [point.x, point.y]);
      let element = await at(document.objectId);
      if (!element.objectId || element.value === null) return;
      let node = await describe(element.objectId);
      for (let nesting = 0; nesting < 50; nesting++) {
        const shadow = node.shadowRoots?.find((root) => root.shadowRootType !== 'user-agent');
        if (!shadow) break;
        const { object } = await command<{ object: Remote }>('DOM.resolveNode', {
          backendNodeId: shadow.backendNodeId, executionContextId, objectGroup,
        }, sessionId);
        if (!object.objectId) break;
        const inner = await at(object.objectId);
        if (!inner.objectId || inner.value === null) break;
        element = inner;
        node = await describe(inner.objectId);
      }
      if (/^(embed|object|fencedframe|portal)$/.test(node.localName)) return;
      if (/^i?frame$/.test(node.localName)) {
        if (!node.frameId) return;
        const { value } = await call(element.objectId!,
          `function () { return (${frameContentBox.toString()})(this, ${transformOf.toString()}); }`, true);
        const mapped = value ? toFramePoint(point, value as Box) : null;
        if (mapped) next = { frameId: node.frameId, point: mapped };
      }
      if (!next) {
        const target = await call(element.objectId!, semanticTarget.toString());
        if (!target.objectId) return;
        const { backendNodeId } = await describe(target.objectId);
        const { value } = await call(target.objectId, labelFor.toString(), true);
        if (!value) return;
        const { kind, label } = value as { kind: string; label: string };
        return { id: crypto.randomUUID(), description: pointerDescription(kind, label, frame.url + (frame.urlFragment ?? '')),
          target: { tabId, frameId: frame.id, loaderId: frame.loaderId, backendNodeId } };
      }
    } finally {
      await command('Runtime.releaseObjectGroup', { objectGroup }, sessionId).catch(() => undefined);
    }
    point = next.point;
    const child = childSession(next.frameId);
    if (child !== undefined) {
      sessionId = child;
      tree = await frameTree(child);
    }
    // A just-loaded local frame may have joined this renderer since the previous tree was read.
    const childFrame = findFrame(tree, next.frameId) ?? findFrame(await frameTree(sessionId), next.frameId);
    if (!childFrame) return;
    frame = childFrame;
  }
}
