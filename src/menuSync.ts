// Commands are republished on every keystroke. Each menu call crosses into the
// native side, so a menu only touches its items when what it shows has changed.
export function onChange<T extends readonly unknown[]>(read: () => T, apply: (state: T) => void): () => void {
  let shown: T | null = null;
  return () => {
    const next = read();
    if (shown && shown.length === next.length && shown.every((value, index) => Object.is(value, next[index]))) {
      return;
    }
    shown = next;
    apply(next);
  };
}
