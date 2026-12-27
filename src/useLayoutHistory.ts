import { useEffect, useRef, type RefObject } from "react";
import {
  canTravel,
  emptyHistory,
  record,
  travel,
  type ActiveSessions,
  type History,
  type Direction,
} from "./history";
import type { Space } from "./layout";

export function useLayoutHistory(
  space: Space,
  patch: (delta: Partial<Space>) => void,
  live: ActiveSessions,
  drag: RefObject<object | null>,
  shortcuts: boolean,
  reset: () => void,
) {
  const histories = useRef(new Map<string, History>());
  const slider = useRef<object | undefined>(undefined);
  const history = histories.current.get(space.id) ?? emptyHistory;
  function change(delta: Partial<Space>, batch?: object) {
    if (
      !(
        "name" in delta ||
        "theme" in delta ||
        "motion" in delta ||
        "palette" in delta
      )
    ) {
      histories.current.set(
        space.id,
        record(
          histories.current.get(space.id) ?? emptyHistory,
          space,
          batch ?? drag.current ?? slider.current,
        ),
      );
    }
    patch(delta);
  }
  function action(direction: Direction) {
    if (!canTravel(history, direction, space, live)) return;
    return () => {
      if (drag.current || slider.current) return;
      const next = travel(history, direction, space, live);
      if (!next) return;
      histories.current.set(space.id, next.history);
      reset();
      patch(next.space);
    };
  }
  const undo = action("undo"),
    redo = action("redo");
  useEffect(() => {
    if (!shortcuts) return;
    function shortcut(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        !e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        e.isComposing ||
        (e.target instanceof Element &&
          e.target.closest(
            "input,textarea,select,[contenteditable],.xterm,.shell",
          ))
      )
        return;
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      e.preventDefault();
      (key === "y" || e.shiftKey ? redo : undo)?.();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [shortcuts, undo, redo]);
  return {
    change,
    undo,
    redo,
    slider,
    forget: (id: string) => histories.current.delete(id),
  };
}
