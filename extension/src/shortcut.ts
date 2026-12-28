/** The names that the commands API gives keys that are not a letter or a digit. */
const NAMED_KEYS: Record<string, string> = {
  Comma: ',', Period: '.', Space: ' ', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight',
};

type Keys = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

/**
 * The key that counts by its place when it gives another character: Shift turns digits and punctuation into others,
 * and a layout of another script has no Latin letters.
 */
function placeOf(name: string, key: string) {
  if (/^[A-Z]$/.test(name)) return /^[a-z]$/i.test(key) ? undefined : `Key${name}`;
  if (/^[0-9]$/.test(name)) return `Digit${name}`;
  if (name === 'Comma' || name === 'Period') return name;
}

/** Whether a key event is one of these command shortcuts, written as in `Alt+Shift+E`. */
export function matchesShortcut(event: Keys, shortcuts: readonly string[]) {
  return shortcuts.some((shortcut) => {
    const parts = shortcut.split('+');
    const name = parts.pop()!;
    return (event.key.toLowerCase() === (NAMED_KEYS[name] ?? name).toLowerCase() || event.code === placeOf(name, event.key))
      && event.altKey === parts.includes('Alt') && event.shiftKey === parts.includes('Shift')
      && event.ctrlKey === parts.includes('Ctrl') && event.metaKey === parts.includes('Command');
  });
}
