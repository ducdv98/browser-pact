/** The icon of extension/icon/icon-16.svg, drawn into the page: a page can block a picture, and could find the extension by it. */
export function productIcon() {
  const make = (name: string, attributes: Record<string, string>) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    return element;
  };
  const icon = make('svg', { viewBox: '0 0 16 16', class: 'product', 'aria-hidden': 'true' });
  // The white lens is where the two circles of radius 4.75 overlap.
  icon.append(
    make('rect', { width: '16', height: '16', rx: '3.5', fill: '#202929' }),
    make('circle', { cx: '6.25', cy: '8', r: '4.75', fill: '#c7e4e5' }),
    make('circle', { cx: '9.75', cy: '8', r: '4.75', fill: '#e5484d' }),
    make('path', { d: 'M8 3.585a4.75 4.75 0 0 1 0 8.83a4.75 4.75 0 0 1 0-8.83z', fill: '#fff' }),
  );
  return icon;
}
