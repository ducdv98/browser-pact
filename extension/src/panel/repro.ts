import type { PanelReport } from '../../../shared/protocol.ts';

function append(parent: Element, tag: string, text: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}

function table(parent: Element, headers: string[], rows: (number | string | undefined)[][]) {
  const element = document.createElement('table');
  const header = element.createTHead().insertRow();
  for (const label of headers) {
    const cell = append(header, 'th', label);
    cell.setAttribute('scope', 'col');
  }
  const body = element.createTBody();
  for (const row of rows) {
    const item = body.insertRow();
    for (const value of row) item.insertCell().textContent = value === undefined ? '—' : String(value);
  }
  parent.append(element);
  return element;
}

export function renderRepro(container: Element, report?: PanelReport['report']) {
  container.replaceChildren();
  if (!report) {
    append(container, 'p', 'No repro report yet.');
    return;
  }
  append(container, 'h2', report.title);
  report.steps.forEach((step, index) => {
    const section = document.createElement('section');
    append(section, 'h3', `${index + 1}. ${step.title}`);
    if (step.how) append(section, 'p', step.how);
    else if (step.actions.length) {
      const actions = document.createElement('ul');
      for (const { op, detail } of step.actions) append(actions, 'li', [op, detail].filter(Boolean).join(' '));
      section.append(actions);
    }
    if (step.expect) {
      append(section, 'h4', 'Expected result');
      append(section, 'p', step.expect);
    }
    if (step.requests.length) {
      table(section, ['Captured request', 'Status', 'Time', 'Purpose (Agent)'], step.requests.map((request) => [
        `${request.method} ${request.url}${request.count > 1 ? ` ×${request.count}` : ''}`,
        request.status,
        request.ms === undefined ? undefined : `${request.ms} ms`,
        request.purpose,
      ])).className = 'repro-requests';
    }
    for (const { method, url, fields } of step.keyRequests) {
      if (!fields?.length) continue;
      const heading = append(section, 'h4', 'Compared values for ');
      append(heading, 'code', `${method} ${url}`);
      table(section, ['Field', 'Expected', 'Actual', 'Agent note'],
        fields.map(({ name, expected, actual, note }) => [name, expected, actual, note]));
    }
    for (const note of step.notes) append(section, 'p', `Agent note: ${note}`);
    container.append(section);
  });
  if (report.hypothesis) {
    append(container, 'h3', 'Likely cause (hypothesis)');
    append(container, 'p', report.hypothesis);
    const { reproduced, total } = report.attempts;
    append(container, 'p', `Unverified. Seen in ${reproduced} of ${total} attempts.`);
  }
  if (report.giveBackNotes?.length) {
    const section = document.createElement('section');
    append(section, 'h3', 'Give-back notes from the Person');
    for (const { text, pointers } of report.giveBackNotes) {
      const note = document.createElement('article');
      if (text.trim()) append(note, 'pre', text).className = 'repro-give-back-text';
      if (pointers.length) {
        append(note, 'h4', 'Element pointers');
        const list = document.createElement('ul');
        for (const { kind, label, address } of pointers) {
          const item = append(list, 'li', `${kind}${label ? ` · ${label}` : ''} at `);
          append(item, 'code', address);
        }
        note.append(list);
      }
      section.append(note);
    }
    container.append(section);
  }
}
