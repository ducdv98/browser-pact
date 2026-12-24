// Page-side focus checks. The functions are self-contained so they can be stringified and run in a page.

export interface FocusDocument { activeElement: any }
/** `same`: the element still holds the focus, whether or not text can go into it. */
export type FocusCheck = { ok: boolean; same: boolean; description: string };

export function findFocusedElement(doc: FocusDocument): any {
  let element = doc.activeElement;
  for (let depth = 0; element && depth < 100; depth += 1) {
    const inner = element.shadowRoot?.activeElement ?? element.contentDocument?.activeElement;
    if (!inner || inner === element) break;
    element = inner;
  }
  return element ?? null;
}

export function describeElement(element: any): string {
  if (!element) return 'nothing';
  const name = String(element.localName ?? 'element');
  const id = element.id ? `#${String(element.id).slice(0, 40)}` : '';
  return `${name}${id}`;
}

export function isEditable(element: any): boolean {
  if (!element || element.disabled || element.readOnly) return false;
  if (element.isContentEditable === true) return true;
  if (element.localName === 'textarea') return true;
  if (element.localName !== 'input') return false;
  const type = String(element.type ?? 'text');
  return !['button', 'checkbox', 'radio', 'submit', 'reset', 'image', 'file', 'range', 'color', 'hidden'].includes(type);
}

/** The same connected, editable element must still hold the focus. The description never contains a value. */
export function checkTypingFocus(doc: FocusDocument, expected: any): FocusCheck {
  const active = findFocusedElement(doc);
  const description = describeElement(active);
  const same = active !== null && active === expected && expected.isConnected !== false;
  return { ok: same && isEditable(active), same, description };
}
