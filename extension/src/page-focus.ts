/** The focused element of this document, inside open and closed shadow roots too. */
export function pageFocus(): Element | null {
  let element = document.activeElement;
  while (element instanceof HTMLElement) {
    const inner = chrome.dom.openOrClosedShadowRoot(element)?.activeElement;
    if (!inner) break;
    element = inner;
  }
  return element;
}
