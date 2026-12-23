export type Rect = { x: number; y: number; w: number; h: number };
export type View = { x: number; y: number; z: number };
export const origin = { x: 0, y: 0, z: 1 };
export const themes = ["Lagoon", "Ember", "Iris"] as const;
export const kinds = ["note", "markdown", "clock", "terminal"] as const;
export type Kind = (typeof kinds)[number];
export type Card = Rect & {
  kind?: Kind;
  id: string;
  title: string;
  text: string;
  opacity: number;
};
export type Space = {
  id: string;
  name: string;
  theme: (typeof themes)[number];
  view: View;
  cards: Card[];
};
export type Layout = { version: 1; active: string; spaces: Space[] };
export function note(x: number, y: number, n: number): Card {
  return {
    id: crypto.randomUUID(),
    x,
    y,
    w: 336,
    h: 220,
    title: `Note ${n}`,
    text: "",
    opacity: 94,
  };
}
export function createSpace(name: string): Space {
  return {
    id: crypto.randomUUID(),
    name,
    theme: "Lagoon",
    view: origin,
    cards: [note(36, 102, 1)],
  };
}
export function decode(raw: string): Layout {
  const doc: Layout = JSON.parse(raw);
  const ids = new Set<string>();
  const unique = (id: string) =>
    typeof id === "string" && id.length > 0 && !ids.has(id) && !!ids.add(id);
  const valid = (c: Card) =>
    unique(c.id) &&
    (c.kind === undefined || kinds.includes(c.kind)) &&
    typeof c.title === "string" &&
    typeof c.text === "string" &&
    [c.x, c.y, c.w, c.h, c.opacity].every(Number.isFinite) &&
    c.w >= 240 &&
    c.h >= 150 &&
    c.opacity >= 25 &&
    c.opacity <= 100;
  if (
    doc.version !== 1 ||
    !Array.isArray(doc.spaces) ||
    !doc.spaces.some((s) => s.id === doc.active) ||
    !doc.spaces.every(
      (s) =>
        unique(s.id) &&
        typeof s.name === "string" &&
        s.name.trim() &&
        themes.includes(s.theme) &&
        [s.view.x, s.view.y, s.view.z].every(Number.isFinite) &&
        s.view.z > 0 &&
        Array.isArray(s.cards) &&
        s.cards.every(valid),
    )
  ) {
    throw new Error(
      "Unsupported workspace data. The original has not been overwritten.",
    );
  }
  return doc;
}
export function fit(cards: Rect[], width: number, height: number): View {
  if (!cards.length) return origin;
  const left = Math.min(...cards.map((c) => c.x));
  const top = Math.min(...cards.map((c) => c.y));
  const w = Math.max(...cards.map((c) => c.x + c.w)) - left;
  const h = Math.max(...cards.map((c) => c.y + c.h)) - top;
  const z = Math.min(
    1,
    Math.max(1, width - 48) / w,
    Math.max(1, height - 140) / h,
  );
  return {
    x: (width - w * z) / 2 - left * z,
    y: 80 + (height - 140 - h * z) / 2 - top * z,
    z,
  };
}

export function zoom(view: View, x: number, y: number, target: number): View {
  const z = Math.min(2, Math.max(0.15, target));
  return {
    x: x - ((x - view.x) * z) / view.z,
    y: y - ((y - view.y) * z) / view.z,
    z,
  };
}
