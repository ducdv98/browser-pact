/**
 * Waits until the overlay covers the pages, and tries again for as long as that fails: without it an Agent would drive
 * with no Shield, so the extension must not connect to the Broker before.
 */
export async function onceCovered(cover: () => unknown, retryMs = 1_000) {
  for (;;) {
    try {
      await cover();
      return;
    } catch (error) {
      console.warn('Could not put the overlay on the pages', error);
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
}
