/** Puts back each listener of the overlay, in the first order. One that is still there stays as it is. */
const added: (() => void)[] = [];

export function listen<E extends Event>(target: EventTarget, type: string, listener: (event: E) => void, options: AddEventListenerOptions = {}) {
  const add = () => target.addEventListener(type, listener as EventListener, options);
  added.push(add);
  add();
}

/**
 * A page that calls document.open() removes the listeners of its document, of the window and of every element in it,
 * the overlay's too. It can do so at any time, also when the overlay shows nothing. The new content changes the
 * children of the document, and this observer outlives the call.
 */
new MutationObserver(() => { for (const add of added) add(); }).observe(document, { childList: true });
