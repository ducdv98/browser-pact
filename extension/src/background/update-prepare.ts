const RESERVATION_MS = 30_000;

export interface UpdatePreparationOptions {
  now: () => number;
  /** True when no Agent holds a Space and no command is in flight. */
  isIdle: () => boolean;
  saveCheckpoint: () => Promise<void>;
}

// The extension's side of an update: it agrees to prepare only when idle and with a fresh
// checkpoint, then holds Spaces back from Agents until the reload or an unreserve.
export function createUpdatePreparation(options: UpdatePreparationOptions) {
  let reservedUntil = 0;
  return {
    idle: () => options.isIdle(),
    async prepare() {
      if (!options.isIdle()) return false;
      try {
        await options.saveCheckpoint();
      } catch {
        return false;
      }
      if (!options.isIdle()) return false;
      reservedUntil = options.now() + RESERVATION_MS;
      return true;
    },
    canAssignSpace: () => options.now() >= reservedUntil,
    unreserve() { reservedUntil = 0; },
    // The reload may be declined: it needs a current reservation and a still-idle browser.
    reload: () => options.now() < reservedUntil && options.isIdle(),
  };
}
