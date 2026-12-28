import { openOrClosedShadowRoot } from '#extension-platform';
/** The focused element of this document, inside open and closed shadow roots too. */
export function pageFocus(): Element | null {
  let element = document.activeElement;
  while (element instanceof HTMLElement) {
    const inner = openOrClosedShadowRoot(element)?.activeElement;
    if (!inner) break;
    element = inner;
  }
  return element;
}

export function restoreFocus(element: Element | null) {
  if (element?.isConnected && (element instanceof HTMLElement || element instanceof SVGElement)) {
    element.focus({ preventScroll: true });
  }
}
