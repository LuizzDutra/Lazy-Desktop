import type { Space } from "./layout";

export type ActiveSessions = { has: (id: string) => boolean };
export type Direction = "undo" | "redo";
export type History = { undo: Space[]; redo: Space[]; batch?: object };
export const emptyHistory: History = { undo: [], redo: [] };

export function record(
  history: History,
  space: Space,
  batch?: object,
): History {
  if (batch && batch === history.batch) return history;
  return { undo: [...history.undo.slice(-49), space], redo: [], batch };
}

export function canTravel(
  history: History,
  direction: Direction,
  space: Space,
  live: ActiveSessions,
) {
  const target = history[direction][history[direction].length - 1];
  // Removing a terminal unmounts its PTY. Require an explicit stop first.
  return (
    !!target &&
    !space.cards.some(
      (c) => live.has(c.id) && !target.cards.some((other) => other.id === c.id),
    )
  );
}

export function travel(
  history: History,
  direction: Direction,
  space: Space,
  live: ActiveSessions,
) {
  const target = history[direction][history[direction].length - 1];
  if (!canTravel(history, direction, space, live)) return;
  const current = new Map(space.cards.map((c) => [c.id, c]));
  const cards = target.cards.map((c) => {
    const existing = current.get(c.id);
    // Text edits have their own native history. Never rewind notes or web navigation.
    if (!existing) return c;
    const restored = { ...c, title: existing.title, text: existing.text };
    if (existing.kind === "markdown")
      restored.trackedFile = existing.trackedFile;
    if (existing.terminal) restored.terminal = existing.terminal;
    return restored;
  });
  const opposite = direction === "undo" ? "redo" : "undo";
  return {
    space: {
      ...target,
      cards,
      groups: target.groups,
      presets: target.presets,
      name: space.name,
      theme: space.theme,
      ...(space.palette && { palette: space.palette }),
      ...(space.motion !== undefined && { motion: space.motion }),
    },
    history: {
      ...history,
      batch: undefined,
      [direction]: history[direction].slice(0, -1),
      [opposite]: [...history[opposite], space],
    },
  };
}
