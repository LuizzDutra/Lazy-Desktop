import type { Rect, View } from "./layout";

// Work in canvas units but keep the attraction radius constant on screen.
export function snap(
  rect: Rect,
  neighbors: Rect[],
  view: View,
  width: number,
  height: number,
  resizing: boolean,
  minimum: { w: number; h: number },
) {
  const guides: { x?: number; y?: number } = {};
  const result = { ...rect };
  for (const axis of ["x", "y"] as const) {
    const size = axis === "x" ? "w" : "h";
    const start = rect[axis],
      end = start + rect[size];
    let best = Infinity;
    function consider(edge: number, target: number, leading = false) {
      if (resizing && leading) return;
      const delta = target - edge;
      if (Math.abs(delta) * view.z > 6 || Math.abs(delta) >= Math.abs(best))
        return;
      if (resizing && rect[size] + delta < minimum[size]) return;
      best = delta;
      guides[axis] = view[axis] + target * view.z;
    }
    consider(start, -view[axis] / view.z, true);
    consider(end, ((axis === "x" ? width : height) - view[axis]) / view.z);
    for (const n of neighbors) {
      const left = n[axis],
        right = left + n[size];
      consider(start, left, true);
      consider(end, right);
      consider(start, right + 12, true);
      consider(end, left - 12);
    }
    if (Number.isFinite(best)) result[resizing ? size : axis] += best;
  }
  return { rect: result, guides };
}
