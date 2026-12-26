import {
  useEffect,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type PointerEvent,
  type RefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { Commands, type Panel } from "./Commands";
import { Icon } from "./Icon";
import { toolbarPosition, type Point } from "./layout";

type Props = Omit<
  ComponentProps<typeof Commands>,
  "panel" | "close" | "shortcuts"
> & {
  pinned: boolean | null;
  panel: Panel | null;
  open: (panel: Panel | null) => void;
  undo?: () => void;
  redo?: () => void;
  keys: string;
  status: string;
  adjust: (factor: number) => void;
  fitAll: () => void;
  nav: RefObject<HTMLElement | null>;
  position: Point | null;
  place: (point: Point) => void;
  remember: (point: Point | null) => void;
  refresh: () => void;
};

export function Toolbar({
  pinned,
  panel,
  open,
  editing,
  undo,
  redo,
  keys,
  status,
  adjust,
  fitAll,
  nav,
  position,
  place,
  remember,
  refresh,
  ...commands
}: Props) {
  const grip = useRef<(Point & { id: number }) | null>(null);
  const popup = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const { space } = commands;
  const minimize = import.meta.env.WINDOWED && !pinned;
  const close = () => {
    open(null);
    opener.current?.focus();
  };
  function moveBar(e: PointerEvent) {
    const g = grip.current,
      bar = nav.current;
    if (!g || g.id !== e.pointerId || !bar) return;
    const point = toolbarPosition(
      { x: e.clientX - g.x, y: e.clientY - g.y },
      bar.offsetWidth,
      bar.offsetHeight,
      innerWidth,
      innerHeight,
    );
    if (e.type === "pointerup") {
      grip.current = null;
      remember(point);
    } else place(point);
  }
  useLayoutEffect(() => {
    const bar = nav.current!;
    const { x, y } = toolbarPosition(
      position,
      bar.offsetWidth,
      bar.offsetHeight,
      innerWidth,
      innerHeight,
    );
    bar.style.left = `${x}px`;
    bar.style.top = `${y}px`;
    const box = popup.current;
    if (!box) return;
    const left = opener.current?.getBoundingClientRect().left ?? x;
    const bottom = y + bar.offsetHeight + 8,
      below = innerHeight - bottom >= y;
    box.style.left = `${Math.max(8, Math.min(left, innerWidth - box.offsetWidth - 8))}px`;
    box.style.maxHeight = `${Math.max(70, below ? innerHeight - bottom - 8 : y - 16)}px`;
    box.style.top = `${below ? bottom : y - box.offsetHeight - 8}px`;
    // A nested form can change both the native hit region and the WebView cutout.
    const height = box.offsetHeight;
    const observer = new ResizeObserver(() => {
      if (box.offsetHeight !== height) refresh();
    });
    observer.observe(box);
    return () => observer.disconnect();
  });
  useLayoutEffect(() => {
    if (!panel) return;
    popup.current
      ?.querySelector<HTMLElement>(
        "button:enabled,select:enabled,input:enabled",
      )
      ?.focus();
  }, [panel]);
  useEffect(() => {
    if (!panel) return;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (!(event.target as Element).closest(".commands,nav [aria-expanded]"))
        open(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.stopPropagation();
        close();
      }
    };
    const blur = () => open(null);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", escape);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("blur", blur);
    };
  }, [panel, open]);
  function menu(
    id: Panel,
    icon: ComponentProps<typeof Icon>["name"],
    label: string,
  ) {
    const expanded =
      panel === id || (id === "settings" && panel === "shortcuts");
    return (
      <button
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={expanded}
        onClick={(e) => {
          opener.current = e.currentTarget;
          open(expanded ? null : id);
        }}
      >
        <Icon name={icon} />
        <span className={id === "spaces" ? "name" : "label"}>{label}</span>
        {id === "spaces" && <Icon name="down" />}
      </button>
    );
  }
  return (
    <>
      <nav aria-label="Workspace controls" ref={nav}>
        <div className="toolbar-row">
          <button
            className="grip logo"
            aria-label="Move toolbar"
            title={`Drag to move · Double-click to reset · ${keys} · ${status}`}
            onPointerDown={(e) => {
              if (e.button !== 0 || !e.isPrimary) return;
              const rect = nav.current!.getBoundingClientRect();
              grip.current = {
                id: e.pointerId,
                x: e.clientX - rect.x,
                y: e.clientY - rect.y,
              };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={moveBar}
            onPointerUp={moveBar}
            onLostPointerCapture={() => (grip.current = null)}
            onDoubleClick={() => remember(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") remember(null);
            }}
          >
            <Icon name="grip" />
            LD
          </button>
          {menu("spaces", "stack", space.name)}
          <i />
          {editing && menu("add", "plus", "Add widget")}
          {menu("widgets", "grid", "Widgets")}
          {editing && menu("settings", "settings", "Settings")}
        </div>
        <div className="toolbar-row">
          {editing && (
            <>
              <button
                title="Undo layout (Ctrl+Z)"
                aria-label="Undo layout"
                disabled={!undo}
                onClick={undo}
              >
                ↶
              </button>
              <button
                title="Redo layout (Ctrl+Y)"
                aria-label="Redo layout"
                disabled={!redo}
                onClick={redo}
              >
                ↷
              </button>
              <div className="zoom">
                <button aria-label="Zoom out" onClick={() => adjust(0.8)}>
                  <Icon name="minus" />
                </button>
                <button
                  title="Reset zoom"
                  onClick={() => adjust(1 / space.view.z)}
                >
                  {Math.round(space.view.z * 100)}%
                </button>
                <button aria-label="Zoom in" onClick={() => adjust(1.25)}>
                  <Icon name="plus" />
                </button>
              </div>
              <button title="Fit" aria-label="Fit" onClick={fitAll}>
                <Icon name="max" />
              </button>
            </>
          )}
          <button className="primary" onClick={() => invoke("edit")}>
            <Icon name={editing ? "check" : "edit"} />
            {editing ? "Done" : "Edit"}
          </button>
          {pinned !== null && (
            <button
              aria-pressed={pinned}
              title={pinned ? "Restore window" : "Pin workspace across this monitor"}
              onClick={() => void invoke("set_x11_pinned", { pinned: !pinned }).catch(console.error)}
            >
              {pinned ? "Unpin" : "Pin"}
            </button>
          )}
          {!editing && !minimize && (
            <button
              aria-label="Hide"
              title="Hide"
              onClick={() => invoke("toggle_visibility")}
            >
              <Icon name="off" />
              <span className="label">Hide</span>
            </button>
          )}
          <button
            title={minimize ? "Minimize" : keys}
            aria-label={minimize ? "Minimize" : "Release"}
            onClick={() => invoke("passive")}
          >
            <Icon name="release" />
            <span className="label">{minimize ? "Minimize" : "Release"}</span>
          </button>
        </div>
      </nav>
      {panel && (
        <aside
          role="dialog"
          className="commands"
          aria-label={panel}
          ref={popup}
          key={panel}
          onKeyDown={(e) => {
            if (
              !["ArrowDown", "ArrowUp"].includes(e.key) ||
              (e.target as Element).matches("select,input:not([type=checkbox])")
            )
              return;
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>(
                "button:enabled,input:enabled,select:enabled",
              ),
            );
            e.preventDefault();
            items[
              (items.indexOf(e.target as HTMLElement) +
                (e.key === "ArrowDown" ? 1 : -1) +
                items.length) %
                items.length
            ]?.focus();
          }}
        >
          <Commands
            {...commands}
            editing={editing}
            panel={panel}
            close={close}
            shortcuts={() => open("shortcuts")}
          />
        </aside>
      )}
    </>
  );
}
