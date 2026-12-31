import type { ConsoleRow } from './messages.ts';

export function consoleView(section: Element) {
  const empty = document.createElement('p');
  empty.className = 'traffic-empty';
  empty.textContent = 'No console messages captured yet.';
  const list = document.createElement('ul');
  list.className = 'console-list';
  section.append(empty, list);
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });

  return (rows: ConsoleRow[]) => {
    empty.hidden = rows.length > 0;
    list.replaceChildren(...rows.map((row) => {
      const entry = document.createElement('li');
      entry.dataset.testid = 'console-row';
      entry.classList.toggle('traffic-error', row.level === 'error');
      entry.classList.toggle('traffic-warning', row.level === 'warning' || row.level === 'warn');
      const label = document.createElement('span');
      label.className = 'console-label';
      label.textContent = clock.format(row.time) + ' · ' + (row.kind === 'exception' ? 'Exception' : row.level);
      const text = document.createElement('pre');
      text.textContent = row.text;
      entry.append(label, text);
      return entry;
    }));
  };
}
