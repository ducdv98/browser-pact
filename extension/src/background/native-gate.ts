/**
 * Why Chrome's native input gate is open while an action runs: for a step of the Agent, between two steps, when no
 * permit is there, or because the Person's mouse is on the Dock.
 */
export type OpenFor = 'step' | 'gap' | 'dock';

/** Keeps Chrome's native input gate open while there is a reason to, and sends its commands one after the other. */
export function createNativeGate(commands: { open: () => Promise<unknown>; close: () => Promise<unknown> }) {
  const reasons = new Set<OpenFor>();
  /** Undefined when Chrome's answer to the last command did not come. */
  let open: boolean | undefined;
  let active = false;
  let last: Promise<unknown> = Promise.resolve();

  function settle() {
    const change = last.then(async () => {
      const wanted = reasons.size > 0;
      if (!active || wanted === open) return;
      open = undefined;
      await (wanted ? commands.open() : commands.close());
      open = wanted;
    });
    last = change.catch(() => undefined);
    return change;
  }

  return {
    /** The first command of the action was sent, with this result. */
    begin(isOpen: boolean) {
      open = isOpen;
      active = true;
      return settle();
    },
    /** Adds or takes away a reason. Resolves when Chrome has the gate as all reasons together ask. */
    want(reason: OpenFor, wanted: boolean) {
      if (wanted) reasons.add(reason);
      else reasons.delete(reason);
      return settle();
    },
    /** Sends nothing more, and waits for what was sent. */
    end() {
      active = false;
      return last;
    },
  };
}
