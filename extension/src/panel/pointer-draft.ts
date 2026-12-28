import { MAX_GIVE_BACK_POINTERS } from '../../../shared/protocol.ts';
import type { PanelRequest, PanelState } from './messages.ts';

export function pointerDraft(root: HTMLElement, send: (request: PanelRequest) => void) {
  const button = root.querySelector('button')!;
  const status = root.querySelector('p')!;
  const list = root.querySelector('ul')!;
  let state: PanelState | null = null;
  let renderedIds = '';

  function toggle() {
    if (state && !root.hidden && !button.disabled) send({ type: 'give-back-pick', tabId: state.tabId });
  }

  button.addEventListener('click', (event) => { if (event.isTrusted) toggle(); });
  window.addEventListener('keydown', (event) => {
    if (!event.isTrusted || event.key !== 'Escape' || !state?.picking || root.hidden) return;
    event.preventDefault();
    if (!event.repeat) send({ type: 'give-back-cancel-pick', tabId: state.tabId });
  });

  return (next: PanelState | null) => {
    state = next;
    const pointers = state?.giveBackPointers ?? [];
    const full = pointers.length >= MAX_GIVE_BACK_POINTERS;
    root.hidden = state?.giveBackPointers === undefined;
    button.disabled = full;
    button.textContent = state?.picking ? 'Cancel pointing' : 'Point at an element';
    button.setAttribute('aria-pressed', String(!!state?.picking));
    status.textContent = state?.picking ? 'Click an element on the page. Press Escape to cancel.' :
      state?.pickFeedback ?? (full ? 'This note has five element pointers.' : '');
    status.hidden = !status.textContent;
    list.hidden = !pointers.length;

    const ids = pointers.map(({ id }) => id).join(' ');
    if (ids === renderedIds) return;
    renderedIds = ids;
    list.replaceChildren(...pointers.map(({ id, description }) => {
      const item = document.createElement('li');
      item.dataset.testid = 'give-back-pointer';
      const label = document.createElement('span');
      const address = document.createElement('small');
      label.textContent = description.label ? `${description.kind} · ${description.label}` : description.kind;
      address.textContent = description.address;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove pointer to ${description.label || description.kind}`);
      remove.addEventListener('click', (event) => {
        if (event.isTrusted && state) send({ type: 'give-back-remove-pointer', tabId: state.tabId, id });
      });
      item.append(label, address, remove);
      return item;
    }));
  };
}
