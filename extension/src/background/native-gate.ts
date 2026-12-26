/**
 * Why Chrome's native input gate is open while an action runs: for a step of the Agent, between two steps, when no
 * permit is there, or because the Person's mouse is on the Dock.
 */
export type OpenFor = 'step' | 'gap' | 'dock';

/** Keeps Chrome's native input gate open while there is a reason to, and sends its commands one after the other. */
export function createNativeGate(commands: { open: () => Promise<unknown>; close: () => Promise<unknown> }) {
  const reasons = new Set<OpenFor>();
  /** Undefined when the last command failed or got no answer, so that the next one is sent in any case. */
  let open: boolean | undefined;
  let active = false;
  let last: Promise<unknown> = Promise.resolve();

  function settle() {
    const change = last.then(async () => {
      const wanted = reasons.size > 0;
      if (!active || wanted === open) return;
      open = undefined;
      try {
        await (wanted ? commands.open() : commands.close());
      } catch (error) {
        // Only a step needs the gate open. One that did not close may still close next time, or when the action ends.
        if (wanted) throw error;
        return;
      }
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
    /** Adds or takes away a reason. Resolves when Chrome has opened the gate or answered its closing, as all reasons together ask. */
    want(reason: OpenFor, wanted: boolean) {
      if (wanted) reasons.add(reason);
      else reasons.delete(reason);
      return settle();
    },
    wants: (reason: OpenFor) => active && reasons.has(reason),
    /** Sends nothing more. */
    end() { active = false; },
  };
}
