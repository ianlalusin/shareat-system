type PointerLike = { readonly target: unknown; readonly currentTarget: object };

const presses = new WeakMap<object, { down: boolean; up: boolean }>();

/**
 * For the element whose own area is the backdrop. A drag between the window and the backdrop fires `click` on this element
 * in either direction, so the press and the release must both have been on it too (DEF-1095).
 */
export function backdropHandlers(close: () => void) {
  return {
    onPointerDown(e: PointerLike) {
      presses.set(e.currentTarget, { down: e.target === e.currentTarget, up: false });
    },
    onPointerUp(e: PointerLike) {
      const press = presses.get(e.currentTarget);
      if (press) press.up = e.target === e.currentTarget;
    },
    onClick(e: PointerLike) {
      const press = presses.get(e.currentTarget);
      presses.delete(e.currentTarget);
      if (press?.down && press.up && e.target === e.currentTarget) close();
    },
  };
}
