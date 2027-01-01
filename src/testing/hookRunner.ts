/**
 * Just enough of React to run one hook without a page: state, refs and effects, with updates batched into the
 * next render. Node tests load it in place of "react", so the real hook runs rather than a copy of its logic.
 */
type Slot = { value: unknown } | { deps: readonly unknown[] | undefined; cleanup: (() => void) | void };

const slots: Slot[] = [];
let cursor = 0;
let queued: (() => void)[] = [];
let effects: (() => void)[] = [];
let renderHook: (() => void) | null = null;
let scheduled = false;

function slot<T extends Slot>(make: () => T): T {
  const index = cursor++;
  slots[index] ??= make();
  return slots[index] as T;
}

export function useState<T>(initial: T | (() => T)): [T, (next: T | ((current: T) => T)) => void] {
  const held = slot(() => ({ value: typeof initial === "function" ? (initial as () => T)() : initial }));
  return [
    held.value as T,
    (next) => {
      queued.push(() => {
        held.value = typeof next === "function" ? (next as (current: T) => T)(held.value as T) : next;
      });
      schedule();
    },
  ];
}

export function useRef<T>(initial: T): { current: T } {
  return slot(() => ({ value: { current: initial } })).value as { current: T };
}

export function useEffect(run: () => (() => void) | void, deps?: readonly unknown[]): void {
  let first = false;
  const held = slot(() => {
    first = true;
    return { deps, cleanup: undefined as (() => void) | void };
  });
  if (!first && deps && held.deps && deps.every((dep, index) => Object.is(dep, held.deps?.[index]))) {
    return;
  }
  held.deps = deps;
  effects.push(() => {
    held.cleanup?.();
    held.cleanup = run();
  });
}

function schedule() {
  if (scheduled) {
    return;
  }
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    renderHook?.();
  });
}

/** Mounts a hook, replacing any mounted before it. `result()` is what the latest render returned. */
export function runHook<T>(hook: () => T): { result: () => T; unmount: () => void } {
  let latest: T;
  renderHook = () => {
    const updates = queued;
    queued = [];
    updates.forEach((update) => update());
    cursor = 0;
    latest = hook();
    const ready = effects;
    effects = [];
    ready.forEach((effect) => effect());
  };
  renderHook();
  return {
    result: () => latest,
    unmount() {
      for (const held of slots) {
        if ("cleanup" in held) {
          held.cleanup?.();
        }
      }
      slots.length = 0;
      queued = [];
      effects = [];
      renderHook = null;
    },
  };
}
