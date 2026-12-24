import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  canDrag,
  type DragSource,
  cardVisible,
  createSpace,
  deleteWorkspace,
  toolbarPosition,
  type Point,
  minimum,
  isAction,
  targets,
  decode,
  fit,
  note,
  themes,
  zoom,
  type Layout,
  type Space,
  type Card,
  type Kind,
  type View,
} from "./layout";
import "./App.css";
import { lazy, Suspense } from "react";
import { ShortcutSettings } from "./ShortcutSettings";
import { Web } from "./Web";
import { Clock, MarkdownNote } from "./Notes";
const Shell = lazy(() => import("./Shell"));

const win = getCurrentWindow();
const release = () => invoke("passive");
function useNativeValue(event: string, command: string, initial: string) {
  const [value, set] = useState(initial);
  useEffect(() => {
    let stale = false;
    const sub = win.listen<string>(event, (e) => {
      stale = true;
      set(e.payload);
    });
    sub
      .then(() => invoke<string>(command))
      .then((v) => {
        if (!stale) set(v);
      });
    return () => {
      stale = true;
      sub.then((off) => off());
    };
  }, [event, command]);
  return value;
}

export default function App() {
  const mode = useNativeValue("mode", "current_mode", "Passive");
  const keys = useNativeValue("shortcuts", "shortcuts", "Tray");
  const [initial, set] = useState<Layout>();
  const [error, fail] = useState("");
  const [focused, focus] = useState(document.hasFocus());
  useEffect(() => {
    let live = true;
    invoke<string | null>("load_layout")
      .then((raw) => {
        if (!live) return;
        if (raw !== null) set(decode(raw));
        else {
          const s = createSpace("Main");
          set({ version: 1, spaces: [s], active: s.id });
        }
      })
      .catch((e) => fail(String(e)));
    const sync = () => focus(document.hasFocus());
    const escape = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !(e.target instanceof Element && e.target.closest(".xterm"))
      )
        void release();
    };
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    window.addEventListener("keydown", escape);
    return () => {
      live = false;
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
      window.removeEventListener("keydown", escape);
    };
  }, []);
  if (error)
    return (
      <aside>
        Could not load workspace: {error}{" "}
        <button onClick={release}>Release</button>
      </aside>
    );
  return (
    initial && (
      <Workspace initial={initial} mode={mode} keys={keys} focused={focused} />
    )
  );
}

function Visibility({ card, toggle }: { card: Card; toggle: () => void }) {
  const label = card.hidden ? "Show widget" : "Hide widget";
  return (
    <button
      className="visibility"
      aria-label={label}
      title={label}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={toggle}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
        <circle cx="12" cy="12" r="3" />
        {card.hidden && <path d="M2 2L22 22" />}
      </svg>
    </button>
  );
}

type Gesture = {
  pointer: number;
  x: number;
  y: number;
  view: View;
  card?: Card;
  source: DragSource;
  pendingClick: boolean;
};
function Workspace({
  initial,
  mode,
  keys,
  focused,
}: {
  initial: Layout;
  mode: string;
  keys: string;
  focused: boolean;
}) {
  const nav = useRef<HTMLElement>(null);
  const grip = useRef<(Point & { id: number }) | null>(null);
  const positionKey = "lazy.toolbar.position";
  const [position, place] = useState<Point | null>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(positionKey) ?? "null");
      return Number.isFinite(value?.x) && Number.isFinite(value?.y)
        ? value
        : null;
    } catch {
      return null;
    }
  });
  function remember(point: Point | null) {
    place(point);
    try {
      localStorage.setItem(positionKey, JSON.stringify(point));
    } catch {
      /* Keep the in-memory position. */
    }
  }
  function moveBar(e: React.PointerEvent) {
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
    grip.current = null;
  }, [mode]);
  const [doc, setDoc] = useState(initial);
  const [status, setStatus] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [remove, confirmRemove] = useState("");
  const [revision, refresh] = useState(0);
  const [fitRequest, requestFit] = useState(0);
  const drag = useRef<Gesture | null>(null);
  const saving = useRef(Promise.resolve());
  const editing = mode === "Editing",
    active = editing || mode === "Interactive";
  const space = doc.spaces.find((s) => s.id === doc.active)!;
  const { view, cards } = space;
  const change = (delta: Partial<Space>) =>
    setDoc((d) => ({
      ...d,
      spaces: d.spaces.map((s) => (s.id === space.id ? { ...s, ...delta } : s)),
    }));
  const update = (id: string, delta: Partial<Card>) =>
    change({ cards: cards.map((c) => (c.id === id ? { ...c, ...delta } : c)) });
  const visible = (s: Space, c: Card) => s === space && cardVisible(c, mode);
  const interactive = (s: Space, c: Card) => visible(s, c) && mode === "Interactive";
  const visibility = (c: Card) => editing && (
    <Visibility card={c} toggle={() => update(c.id, { hidden: !c.hidden })} />
  );
  const handle = (c: Card) => (
    <i
      className="widget-grip"
      title="Drag to move"
      onPointerDown={(e) => begin(e, "grip", c)}
    />
  );
  const frame = () => fit(cards, innerWidth, innerHeight);
  const fitAll = () => change({ view: frame() });
  const adjust = (factor: number, x = innerWidth / 2, y = innerHeight / 2) =>
    change({ view: zoom(view, x, y, view.z * factor) });
  const save = useRef(0);
  useEffect(() => {
    if (doc === initial) return;
    const id = ++save.current;
    setStatus("Saving…");
    const persist = () => {
      saving.current = saving.current.then(async () => {
        if (id !== save.current) return;
        try {
          await invoke("save_layout", { document: JSON.stringify(doc) });
          if (id === save.current) setStatus("Saved");
        } catch (e) {
          setStatus(`Save failed: ${e}`);
        }
      });
    };
    if (!drag.current) {
      persist();
      return;
    }
    const timeout = setTimeout(persist, 100);
    return () => clearTimeout(timeout);
  }, [doc, initial]);
  useEffect(() => {
    drag.current = null;
    confirmRemove("");
    setName(null);
    setDeleting(null);
    setShowShortcuts(false);
  }, [mode, doc.active]);
  useEffect(() => {
    const resized = () => refresh((n) => n + 1);
    window.addEventListener("resize", resized);
    const sub = win.listen("fit-workspace", () => requestFit((n) => n + 1));
    return () => {
      window.removeEventListener("resize", resized);
      sub.then((off) => off());
    };
  }, []);
  useLayoutEffect(() => {
    if (fitRequest && innerWidth > 0 && innerHeight > 0) fitAll();
  }, [fitRequest]);
  useLayoutEffect(() => {
    const bar = nav.current;
    if (bar) {
      const { x, y } = toolbarPosition(
        position,
        bar.offsetWidth,
        bar.offsetHeight,
        innerWidth,
        innerHeight,
      );
      bar.style.left = `${x}px`;
      bar.style.top = `${y}px`;
    }
    if (mode === "Passive") {
      const bounds = cards.filter((c) => cardVisible(c, mode)).map((c) => ({
        kind: c.kind,
        x: view.x + c.x * view.z,
        y: view.y + c.y * view.z,
        w: c.w * view.z,
        h: c.h * view.z,
      }));
      void invoke("passive_buttons", {
        buttons: targets(bounds, innerWidth, innerHeight),
      }).catch(console.error);
    }
    if (mode !== "Interactive") {
      void invoke("hit_regions", { rects: null });
      return;
    }
    const rects = Array.from(
      document.querySelectorAll("nav, section:not([hidden]) article:not([hidden]), aside"),
    ).map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y, width, height];
    });
    invoke("hit_regions", { rects }).catch(() => void release());
  }, [
    mode,
    position,
    doc.active,
    revision,
    keys,
    status.startsWith("Save failed"),
    view,
    cards.map((c) => [c.kind, c.hidden, c.x, c.y, c.w, c.h].join(",")).join(";"),
  ]);
  function begin(e: React.PointerEvent, source: DragSource, card?: Card) {
    if (!canDrag(mode, source) || e.button !== 0 || !e.isPrimary) return;
    e.stopPropagation();
    e.preventDefault();
    const pendingClick = source === "action" && !editing;
    const target = pendingClick ? e.currentTarget : e.currentTarget.closest("main")!;
    target.setPointerCapture(e.pointerId);
    drag.current = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      card,
      source,
      pendingClick,
      view,
    };
    if (card && !pendingClick) change({ cards: [...cards.filter((c) => c !== card), card] });
  }
  function move(e: React.PointerEvent) {
    const g = drag.current;
    if (!g || g.pointer !== e.pointerId || !canDrag(mode, g.source)) return;
    const dx = e.clientX - g.x,
      dy = e.clientY - g.y,
      c = g.card;
    if (g.pendingClick && c) {
      if (Math.hypot(dx, dy) < 5) return;
      g.pendingClick = false;
      e.currentTarget.setPointerCapture(e.pointerId);
      const moved = { ...c, x: c.x + dx / view.z, y: c.y + dy / view.z };
      change({ cards: [...cards.filter((card) => card.id !== c.id), moved] });
      return;
    }
    if (!c) change({ view: { ...g.view, x: g.view.x + dx, y: g.view.y + dy } });
    else
      update(
        c.id,
        g.source === "resize"
          ? {
              w: Math.max(minimum(c.kind).w, c.w + dx / view.z),
              h: Math.max(minimum(c.kind).h, c.h + dy / view.z),
            }
          : { x: c.x + dx / view.z, y: c.y + dy / view.z },
      );
  }
  const end = (e: React.PointerEvent) => {
    const g = drag.current;
    if (g && g.pointer === e.pointerId) {
      drag.current = null;
      if (!g.pendingClick) setDoc((d) => ({ ...d }));
    }
  };
  function add(kind: Kind) {
    const offset = (cards.length % 5) * 26;
    const card = note(
      (innerWidth / 2 - view.x) / view.z - 168 + offset,
      (innerHeight / 2 - view.y) / view.z - 110 + offset,
      cards.length + 1,
    );
    const spec = {
      note: [336, 220, "Note"],
      web: [760, 560, "Web"],
      markdown: [440, 340, "Markdown"],
      terminal: [800, 480, "Terminal"],
      interaction: [132, 46, "Interact"],
      hide: [108, 46, "Hide"],
      clock: [280, 170, "Clock"],
    } as const;
    const [w, h, label] = spec[kind];
    card.kind = kind;
    card.title = `${label} ${cards.filter((c) => (c.kind ?? "note") === kind).length + 1}`;
    card.w = Math.max(minimum(kind).w, Math.min(w, (innerWidth - 48) / view.z));
    card.h = Math.max(
      minimum(kind).h,
      Math.min(h, (innerHeight - 148) / view.z),
    );
    card.x = (innerWidth / 2 - view.x) / view.z - card.w / 2 + offset;
    card.y =
      (innerHeight / 2 - view.y) / view.z - card.h / 2 + Math.min(offset, 40);
    change({ cards: [...cards, card] });
  }
  const problem = status.startsWith("Save failed");
  return (
    <main
      data-theme={space.theme}
      className={`${editing ? "editing" : ""} ${active && focused ? "focused" : ""}`}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={(e) => {
        if (e.target === e.currentTarget || drag.current?.pendingClick) end(e);
      }}
    >
      <div
        className="backdrop"
        onPointerDown={(e) => begin(e, "canvas")}
        onWheel={(e) => {
          if (editing)
            adjust(Math.exp(-e.deltaY * 0.001), e.clientX, e.clientY);
        }}
        style={{
          backgroundPosition: `${view.x}px ${view.y}px`,
          backgroundSize: `${Math.max(12, 24 * view.z)}px ${Math.max(12, 24 * view.z)}px`,
        }}
      />
      {doc.spaces.map((s) => (
        <section
          hidden={s !== space}
          key={s.id}
          style={{
            transform: `translate(${s.view.x}px,${s.view.y}px) scale(${s.view.z})`,
          }}
        >
          {s.cards.map((c, index) => (
            <article
              hidden={!cardVisible(c, mode)}
              data-kind={c.kind ?? "note"}
              key={c.id}
              style={{
                left: c.x,
                top: c.y,
                width: c.w,
                height: c.h,
                zIndex: index,
                opacity: c.opacity / 100,
              }}
            >
              {isAction(c.kind) ? (
                <>
                  <button
                    className="action-face"
                    onPointerDown={(e) => begin(e, "action", c)}
                    onClick={() => {
                      if (mode === "Interactive")
                        void (c.kind === "hide"
                          ? invoke("toggle_visibility")
                          : release());
                    }}
                  >
                    {c.kind === "hide"
                      ? "Hide"
                      : editing
                        ? "Interact / Release"
                        : active
                          ? "Release"
                          : "Interact"}
                  </button>
                  {visibility(c)}
                  {editing && (
                    <>
                      <button
                        className="action-remove"
                        aria-label={
                          remove === c.id ? "Confirm remove" : "Remove button"
                        }
                        title={
                          remove === c.id ? "Confirm remove" : "Remove button"
                        }
                        onClick={() =>
                          remove === c.id
                            ? change({ cards: cards.filter((a) => a !== c) })
                            : confirmRemove(c.id)
                        }
                      >
                        {remove === c.id ? "✓" : "×"}
                      </button>
                      <button
                        className="resize"
                        aria-label="Resize"
                        onPointerDown={(e) => begin(e, "resize", c)}
                      >
                        ◢
                      </button>
                    </>
                  )}
                </>
              ) : (
                <>
                  <header onPointerDown={(e) => begin(e, "header", c)}>
                    {mode === "Interactive" ? handle(c) : <i />}
                    {editing ? (
                      <input
                        aria-label="Widget title"
                        maxLength={48}
                        value={c.title}
                        onPointerDown={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          update(c.id, { title: e.target.value })
                        }
                      />
                    ) : (
                      <strong>{c.title || "Untitled"}</strong>
                    )}
                    {visibility(c)}
                    {editing && (
                      <button
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() =>
                          remove === c.id
                            ? change({ cards: cards.filter((a) => a !== c) })
                            : confirmRemove(c.id)
                        }
                      >
                        {remove === c.id
                          ? c.kind === "terminal"
                            ? "End & remove"
                            : "Confirm remove"
                          : "×"}
                      </button>
                    )}
                  </header>
                  {c.kind === "clock" ? (
                    <Clock visible={visible(s, c)} />
                  ) : c.kind === "terminal" ? (
                    <Suspense fallback={<small>Loading terminal…</small>}>
                      <Shell
                        zoom={s.view.z}
                        interactive={interactive(s, c)}
                      />
                    </Suspense>
                  ) : c.kind === "web" ? (
                    <Web
                      id={c.id}
                      zoom={s.view.z}
                      visible={visible(s, c)}
                      address={c.text}
                      interactive={interactive(s, c)}
                      onChange={(text) =>
                        setDoc((d) => ({
                          ...d,
                          spaces: d.spaces.map((space) =>
                            space.id !== s.id
                              ? space
                              : {
                                  ...space,
                                  cards: space.cards.map((card) =>
                                    card.id === c.id ? { ...card, text } : card,
                                  ),
                                },
                          ),
                        }))
                      }
                    />
                  ) : c.kind === "markdown" ? (
                    <MarkdownNote
                      text={c.text}
                      interactive={interactive(s, c)}
                      onChange={(text) => update(c.id, { text })}
                    />
                  ) : (
                    <textarea
                      aria-label={c.title || "Note"}
                      readOnly={mode !== "Interactive"}
                      placeholder="Write a note…"
                      value={c.text}
                      onChange={(e) => update(c.id, { text: e.target.value })}
                    />
                  )}
                  {editing && (
                    <footer>
                      <button
                        title="Send to back"
                        onClick={() =>
                          change({
                            cards: [c, ...cards.filter((a) => a !== c)],
                          })
                        }
                      >
                        Back
                      </button>
                      <input
                        aria-label="Opacity"
                        type="range"
                        min="25"
                        max="100"
                        value={c.opacity}
                        onChange={(e) =>
                          update(c.id, { opacity: Number(e.target.value) })
                        }
                      />
                      {c.opacity}%
                      <button
                        className="resize"
                        aria-label="Resize"
                        onPointerDown={(e) => begin(e, "resize", c)}
                      >
                        ◢
                      </button>
                    </footer>
                  )}
                </>
              )}
            </article>
          ))}
        </section>
      ))}
      {active && (
        <nav ref={nav}>
          <button
            className="bar-grip"
            aria-label="Move toolbar"
            title={`Drag to move · Double-click to reset · ${keys}`}
            onPointerDown={(e) => {
              if (e.button !== 0 || !e.isPrimary || !nav.current) return;
              const rect = nav.current.getBoundingClientRect();
              grip.current = {
                id: e.pointerId,
                x: e.clientX - rect.left,
                y: e.clientY - rect.top,
              };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={moveBar}
            onPointerUp={moveBar}
            onLostPointerCapture={() => {
              grip.current = null;
            }}
            onDoubleClick={() => remember(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") remember(null);
            }}
          >
            ⠿ LD
          </button>
          <select
            aria-label="Workspace"
            value={space.id}
            onChange={(e) => setDoc({ ...doc, active: e.target.value })}
          >
            {doc.spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {editing && (
            <>
              <button
                onClick={() => {
                  setDeleting(null);
                  setShowShortcuts(false);
                  setName("");
                }}
              >
                New workspace
              </button>
              <button
                disabled={doc.spaces.length < 2}
                title={
                  doc.spaces.length < 2
                    ? "Keep at least one workspace"
                    : "Delete current workspace"
                }
                onClick={() => {
                  setName(null);
                  setShowShortcuts(false);
                  setDeleting(space.id);
                }}
              >
                Delete workspace
              </button>
              <select
                value=""
                aria-label="Add widget"
                onChange={(e) => add(e.target.value as Kind)}
              >
                <option value="" disabled>
                  + Add widget
                </option>
                <option value="note">Note</option>
                <option value="markdown">Markdown</option>
                <option value="terminal">Terminal</option>
                <option value="web">Web</option>
                <option value="clock">Clock</option>
                <option value="interaction">Interact / Release button</option>
                <option value="hide">Hide button</option>
              </select>
              <select
                aria-label="Theme"
                value={space.theme}
                onChange={(e) =>
                  change({ theme: e.target.value as Space["theme"] })
                }
              >
                {themes.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              <button
                title={keys}
                onClick={() => {
                  setDeleting(null);
                  setName(null);
                  setShowShortcuts(!showShortcuts);
                }}
              >
                Shortcuts
              </button>
              <button aria-label="Zoom out" onClick={() => adjust(0.8)}>
                −
              </button>
              <button title="Reset zoom" onClick={() => adjust(1 / view.z)}>
                {Math.round(view.z * 100)}%
              </button>
              <button aria-label="Zoom in" onClick={() => adjust(1.25)}>
                +
              </button>
            </>
          )}
          <button onClick={fitAll}>Fit</button>
          <button className="primary" onClick={() => invoke("edit")}>
            {editing ? "Done" : "Edit"}
          </button>
          <button onClick={() => invoke("toggle_visibility")}>Hide</button>
          <button title={keys} onClick={release}>
            Release
          </button>
          {editing && !problem && <small>{status}</small>}
        </nav>
      )}
      {editing && showShortcuts && (
        <ShortcutSettings key={keys} close={() => setShowShortcuts(false)} />
      )}
      {editing && deleting === space.id && (
        <form
          className="delete-workspace"
          aria-label="Delete workspace"
          onSubmit={(e) => e.preventDefault()}
        >
          <span>
            Delete <b>{space.name}</b> and all its widgets? Running terminals in
            this workspace will stop. This cannot be undone.
          </span>
          <button type="button" autoFocus onClick={() => setDeleting(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="danger"
            onClick={() => {
              setDoc((current) => deleteWorkspace(current, deleting));
              setDeleting(null);
            }}
          >
            Confirm delete
          </button>
        </form>
      )}
      {editing && name !== null && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const s = createSpace(name.trim());
            setDoc({ ...doc, active: s.id, spaces: [...doc.spaces, s] });
            setName(null);
          }}
        >
          <input
            autoFocus
            aria-label="Workspace name"
            placeholder="Workspace name"
            maxLength={32}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            className="primary"
            disabled={
              !name.trim() ||
              doc.spaces.some(
                (s) => s.name.toLowerCase() === name.trim().toLowerCase(),
              )
            }
          >
            Create
          </button>
          <button type="button" onClick={() => setName(null)}>
            Cancel
          </button>
        </form>
      )}
      {problem && (
        <aside>
          {status} <button onClick={() => setDoc({ ...doc })}>Retry</button>
        </aside>
      )}
    </main>
  );
}
