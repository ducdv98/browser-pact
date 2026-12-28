import type { Box } from './overlay-messages.ts';

/** The linear part of the 2D transform from an element's own box to the viewport. */
export function transformOf(element: Element) {
  let matrix = new DOMMatrix();
  for (let node: Element | null = element; node;) {
    const style = getComputedStyle(node);
    if (node === element || (style.display !== 'inline' && style.display !== 'contents')) {
      const parts = [
        style.rotate !== 'none' && `rotate(${style.rotate})`,
        style.scale !== 'none' && `scale(${style.scale.split(' ').slice(0, 2).join()})`,
        style.transform !== 'none' && style.transform,
      ].filter(Boolean).join(' ');
      // A rotation about another axis than z is not supported.
      try { if (parts) matrix = new DOMMatrix(parts).multiply(matrix); } catch { /* left as it is */ }
    }
    // The transform of an ancestor does not reach the top layer.
    if (node.matches(':modal, :popover-open, :fullscreen')) break;
    const root: Node = node.getRootNode();
    node = node.assignedSlot ?? node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return matrix;
}

export function frameContentBox(element: HTMLIFrameElement | HTMLFrameElement, transform = transformOf): Box {
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const { offsetWidth, offsetHeight } = element;
  const left = element.clientLeft + parseFloat(style.paddingLeft || '0');
  const top = element.clientTop + parseFloat(style.paddingTop || '0');
  const width = element.clientWidth - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0');
  const height = element.clientHeight - parseFloat(style.paddingTop || '0') - parseFloat(style.paddingBottom || '0');
  // The middle of the bounding box is the middle of the element, however it is turned.
  const { a, b, c, d } = transform(element);
  // Whatever else scales the element, such as CSS zoom, shows in the size of the bounding box.
  const scaleX = rect.width / (Math.abs(a) * offsetWidth + Math.abs(c) * offsetHeight) || 1;
  const scaleY = rect.height / (Math.abs(b) * offsetWidth + Math.abs(d) * offsetHeight) || 1;
  const at = (x: number, y: number) => {
    const dx = x - offsetWidth / 2;
    const dy = y - offsetHeight / 2;
    return {
      x: rect.left + rect.width / 2 + scaleX * (a * dx + c * dy),
      y: rect.top + rect.height / 2 + scaleY * (b * dx + d * dy),
    };
  };
  return { width, height, quad: [at(left, top), at(left + width, top), at(left + width, top + height), at(left, top + height)] };
}
