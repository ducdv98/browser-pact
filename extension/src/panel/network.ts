import type { NetworkDetail, NetworkRow } from './messages.ts';

export function networkView(section: Element, inspect: (id: number) => void) {
  const url = section.querySelector<HTMLInputElement>('[data-testid="network-url-filter"]')!;
  const type = section.querySelector<HTMLSelectElement>('[data-testid="network-type-filter"]')!;
  const errors = section.querySelector<HTMLInputElement>('[data-testid="network-errors-only"]')!;
  const detail = section.querySelector<HTMLElement>('[data-testid="network-detail"]')!;
  const rowTemplate = section.querySelector<HTMLTemplateElement>('#network-row')!;
  const list = document.createElement('div');
  list.className = 'traffic-list';
  const empty = document.createElement('p');
  empty.className = 'traffic-empty';
  section.append(empty, list);

  let rows: NetworkRow[] = [];
  let inspection: NetworkDetail | undefined;
  let selected: number | undefined;
  let renderedDetail = '';
  const buttons = new Map<number, HTMLButtonElement>();

  for (const filter of [url, type, errors]) filter.disabled = false;
  url.addEventListener('input', render);
  type.addEventListener('change', render);
  errors.addEventListener('click', (event) => {
    if (!event.isTrusted) event.preventDefault();
  });
  errors.addEventListener('change', render);

  function renderDetail(row: NetworkRow | undefined) {
    detail.hidden = !row;
    const data = inspection?.id === row?.id ? inspection : undefined;
    const signature = JSON.stringify([row, data]);
    if (signature === renderedDetail) return;
    renderedDetail = signature;
    detail.replaceChildren();
    if (!row) return;

    const heading = document.createElement('h2');
    heading.textContent = row.method + ' ' + row.url;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close details';
    close.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      selected = undefined;
      render();
      buttons.get(row.id)?.focus();
    });
    detail.append(heading, close);

    const sections: [string, string | undefined][] = [
      ['Request payload', data?.payload],
      ['Request headers', Object.entries(data?.requestHeaders ?? {}).map(([name, value]) => name + ': ' + value).join('\n')],
      ['Response headers', Object.entries(data?.responseHeaders ?? {}).map(([name, value]) => name + ': ' + value).join('\n')],
      ['Response body', data?.body],
    ];
    for (const [label, value] of sections) {
      const title = document.createElement('h3');
      title.textContent = label;
      const pre = document.createElement('pre');
      pre.textContent = value || (data ? 'Unavailable' : 'Loading…');
      detail.append(title, pre);
    }
  }

  function render() {
    const needle = url.value.trim().toLowerCase();
    const visible = new Set<number>();
    let next = list.firstChild;
    let active: NetworkRow | undefined;
    for (const row of rows) {
      const failed = Boolean(row.failure || (row.status ?? 0) >= 400);
      if (errors.checked && !failed) continue;
      if (type.value === 'document' && row.resourceType !== 'Document') continue;
      if (type.value === 'fetch-xhr' && row.resourceType !== 'Fetch' && row.resourceType !== 'XHR') continue;
      if (!row.url.toLowerCase().includes(needle)) continue;
      visible.add(row.id);
      if (selected === row.id) active = row;
      let button = buttons.get(row.id);
      if (!button) {
        button = rowTemplate.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
        button.addEventListener('click', (event) => {
          if (!event.isTrusted) return;
          selected = row.id;
          render();
          inspect(row.id);
        });
        buttons.set(row.id, button);
      }
      button.classList.toggle('traffic-error', failed);
      button.setAttribute('aria-pressed', String(selected === row.id));
      const result = [row.status, row.failure].filter(Boolean).join(' ') || 'Pending';
      const timing = row.ms === undefined ? '' : ' · ' + row.ms + ' ms';
      const request = row.method + ' ' + row.url;
      const summary = ' · ' + result + (failed ? ' Error' : '') + timing;
      if (button.textContent !== request + summary) {
        const status = document.createElement('span');
        status.textContent = summary;
        button.replaceChildren(request, status);
      }
      if (button !== next) list.insertBefore(button, next);
      next = button.nextSibling;
    }
    for (const [id, button] of buttons) {
      if (visible.has(id)) continue;
      button.remove();
      buttons.delete(id);
    }
    empty.hidden = visible.size > 0;
    empty.textContent = rows.length ? 'No matching requests.' : 'No requests captured yet.';
    renderDetail(active);
  }

  return {
    update(network: NetworkRow[], data: NetworkDetail | undefined, changedTab: boolean) {
      if (changedTab) selected = undefined;
      rows = network;
      inspection = data;
      render();
    },
  };
}
