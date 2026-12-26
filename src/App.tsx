import { snap } from "./geometry";
import { useLayoutHistory } from "./useLayoutHistory";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  canDrag,
  withoutCard,
  type DragSource,
  cardVisible,
  createSpace,
  type Point,
  minimum,
  isAction,
  targets,
  decode,
  fit,
  note,
  zoom,
  type Layout,
  type Space,
  type Card,
  type Kind,
  type View,
} from "./layout";
import "./App.css";
import { lazy, Suspense } from "react";
import { Toolbar } from "./Toolbar";
import type { Panel } from "./Commands";
import { Visibility, WidgetFrame } from "./WidgetFrame";
import { Icon } from "./Icon";
import { Web, restorePageFocus } from "./Web";
import { Clock, MarkdownNote } from "./Notes";
import type { SessionState } from "./layout";
const Shell = lazy(() => import("./Shell"));

const win = getCurrentWindow();
const release = () => invoke("passive");
const widgetInput =
  'article > textarea, .ld-note-source, .web-bar input, .shell[data-live="true"] .xterm textarea';
function useNativeValue<T>(event: string, command: string | null, initial: T) {
  const [value, set] = useState(initial);
  useEffect(() => {
    if (!command) return;
    let stale = false;
    const sub = win.listen<T>(event, (e) => {
      stale = true;
      set(e.payload);
    });
    sub
      .then(() => invoke<T>(command))
      .then((v) => {
        if (!stale) set(v);
      })
      .catch(console.error);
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
        (!import.meta.env.WINDOWED || document.querySelector("main[data-overlay]")) &&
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
        <button onClick={release}>{import.meta.env.WINDOWED ? "Minimize" : "Release"}</button>
      </aside>
    );
  return (
    initial && (
      <Workspace initial={initial} mode={mode} keys={keys} focused={focused} />
    )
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
  const [doc, setDoc] = useState(initial);
  const [live, setLive] = useState(new Map<string, SessionState>());
  const onLive = useCallback(
    (id: string, state?: SessionState) =>
      setLive((existing) => {
        const prior = existing.get(id);
        if (prior?.status === state?.status && prior?.unread === state?.unread)
          return existing;
        const next = new Map(existing);
        if (state) next.set(id, state);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const [guides, setGuides] = useState<Partial<Point>>({});
  const wheel = useRef({ time: -Infinity });
  const [status, setStatus] = useState("");
  const [panel, open] = useState<Panel | null>(null);
  const [maximized, maximize] = useState<string | null>(null);
  const [remove, confirmRemove] = useState("");
  const [revision, refresh] = useState(0);
  const [inputFailed, setInputFailed] = useState(false);
  const overlay = useNativeValue<{ pinned: boolean; layer: boolean } | null>(
    "overlay-state",
    import.meta.env.WINDOWED ? "overlay_state" : null,
    null,
  );
  const pinned = inputFailed ? null : overlay?.pinned ?? null;
  const layer = overlay?.layer ?? false;
  const overlayControls = layer || pinned === true;
  const selectiveInput = !import.meta.env.WINDOWED || pinned !== null;
  const [fitRequest, requestFit] = useState(0);
  const drag = useRef<Gesture | null>(null);
  const saving = useRef(Promise.resolve());
  const editing = mode === "Editing",
    active = editing || mode === "Interactive";
  const space = doc.spaces.find((s) => s.id === doc.active)!;
  const { view, cards } = space;
  const patch = (delta: Partial<Space>) =>
    setDoc((d) => ({
      ...d,
      spaces: d.spaces.map((s) => (s.id === space.id ? { ...s, ...delta } : s)),
    }));
  const { change, undo, redo, slider, forget } = useLayoutHistory(
    space,
    patch,
    { has: (id) => live.has(id) && live.get(id)?.status !== "ended" },
    drag,
    editing && !panel,
    () => {
      maximize(null);
      confirmRemove("");
      open(null);
    },
  );
  const update = (id: string, delta: Partial<Card>) => {
    const apply =
      "text" in delta || "title" in delta || "terminal" in delta
        ? patch
        : change;
    apply({ cards: cards.map((c) => (c.id === id ? { ...c, ...delta } : c)) });
  };
  const full = mode === "Interactive" ? maximized : null;
  const visible = (s: Space, c: Card) =>
    s === space && cardVisible(c, mode) && (!full || full === c.id);
  const interactive = (s: Space, c: Card) =>
    visible(s, c) && mode === "Interactive";
  // Keep the typing destination separate from the toolbar/action button that
  // releases focus. Markdown replaces its editor with a preview while passive.
  const lastInput = useRef<{ id: string; page: boolean } | null>(null);
  const previousMode = useRef(mode);
  useEffect(() => {
    const sub = win.listen<string>("page-focused", ({ payload }) => {
      lastInput.current = { id: payload, page: true };
    });
    return () => {
      void sub.then((off) => off());
    };
  }, []);
  useLayoutEffect(() => {
    const before = previousMode.current;
    previousMode.current = mode;
    const saved = lastInput.current;
    if (!saved) return;
    const card = cards.find((c) => c.id === saved.id);
    if (!card || card.hidden || editing) {
      lastInput.current = null;
      return;
    }
    if (mode !== "Interactive" || (before !== "Passive" && before !== "Hidden"))
      return;
    if (saved.page)
      return restorePageFocus(saved.id, () => lastInput.current === saved);
    const widget = document.getElementById(`widget-${saved.id}`);
    widget
      ?.querySelector<HTMLElement>(widgetInput)
      ?.focus({ preventScroll: true });
  }, [mode, cards, editing]);
  const toggle = (id: string) => {
    maximize(null);
    const card = cards.find((c) => c.id === id);
    if (card) update(id, { hidden: !card.hidden });
  };
  const frame = () => fit(cards, innerWidth, innerHeight);
  const fitAll = () => change({ view: frame() });
  const adjust = (
    factor: number,
    x = innerWidth / 2,
    y = innerHeight / 2,
    batch?: object,
  ) => change({ view: zoom(view, x, y, view.z * factor) }, batch);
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
  useLayoutEffect(() => {
    drag.current = null;
    slider.current = undefined;
    setGuides({});
    confirmRemove("");
    open(null);
    maximize(null);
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
    if (!selectiveInput) return;
    const failed = (error: unknown) => {
      if (!import.meta.env.WINDOWED) return void release();
      console.error("Selective input disabled", error);
      if (layer) return;
      setInputFailed(true);
      void invoke("set_overlay_pinned", { pinned: false }).catch(console.error);
    };
    if (mode === "Passive") {
      const bounds = cards
        .filter((c) => cardVisible(c, mode))
        .map((c) => ({
          kind: c.kind,
          x: view.x + c.x * view.z,
          y: view.y + c.y * view.z,
          w: c.w * view.z,
          h: c.h * view.z,
        }));
      const buttons = targets(bounds, innerWidth, innerHeight);
      if (overlayControls) {
        void invoke("hit_regions", {
          rects: buttons.map(([x, y, w, h]) => [x, y, w, h]),
          viewportWidth: innerWidth,
          passiveTargets: true,
        }).catch(failed);
        return;
      }
      void invoke("passive_buttons", { buttons }).catch(console.error);
    }
    if (mode !== "Interactive") {
      void invoke("hit_regions", { rects: null }).catch(failed);
      return;
    }
    const rects = Array.from(
      document.querySelectorAll(
        "nav, section:not([hidden]) article:not([hidden]), aside",
      ),
    ).map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y, width, height];
    });
    // With only the toolbar visible, match its rounded outline in Windows too.
    const cornerRadius =
      rects.length === 1 && nav.current
        ? parseFloat(getComputedStyle(nav.current).borderTopLeftRadius)
        : null;
    void invoke("hit_regions", { rects, cornerRadius, viewportWidth: innerWidth }).catch(failed);
  }, [
    overlay,
    selectiveInput,
    mode,
    position,
    panel,
    full,
    space.name,
    doc.active,
    revision,
    keys,
    status.startsWith("Save failed"),
    view,
    cards
      .map((c) => [c.kind, c.hidden, c.x, c.y, c.w, c.h].join(","))
      .join(";"),
  ]);
  function begin(e: React.PointerEvent, source: DragSource, card?: Card) {
    if (full || !canDrag(mode, source, card) || e.button !== 0 || !e.isPrimary)
      return;
    e.stopPropagation();
    e.preventDefault();
    const pendingClick = source === "action" && !editing;
    const target = pendingClick
      ? e.currentTarget
      : e.currentTarget.closest("main")!;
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
    if (card && !pendingClick && cards[cards.length - 1] !== card)
      change({ cards: [...cards.filter((c) => c !== card), card] });
  }
  function move(e: React.PointerEvent) {
    const g = drag.current;
    if (
      !g ||
      g.pointer !== e.pointerId ||
      full ||
      !canDrag(mode, g.source, g.card)
    )
      return;
    const dx = e.clientX - g.x,
      dy = e.clientY - g.y,
      c = g.card;
    if (g.pendingClick && c) {
      if (Math.hypot(dx, dy) < 5) return;
      g.pendingClick = false;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (!c)
      return change({
        view: { ...g.view, x: g.view.x + dx, y: g.view.y + dy },
      });
    const resizing = g.source === "resize";
    const min = minimum(c.kind);
    const rect = resizing
      ? {
          x: c.x,
          y: c.y,
          w: Math.max(min.w, c.w + dx / view.z),
          h: Math.max(min.h, c.h + dy / view.z),
        }
      : { x: c.x + dx / view.z, y: c.y + dy / view.z, w: c.w, h: c.h };
    const others = cards.filter((card) => card.id !== c.id);
    const result = e.altKey
      ? { rect, guides: {} }
      : snap(
          rect,
          others.filter((card) => cardVisible(card, mode)),
          view,
          innerWidth,
          innerHeight,
          resizing,
          min,
        );
    setGuides(result.guides);
    change({
      cards: [
        ...others,
        { ...cards.find((card) => card.id === c.id)!, ...result.rect },
      ],
    });
  }
  const end = (e: React.PointerEvent) => {
    slider.current = undefined;
    const g = drag.current;
    if (g && g.pointer === e.pointerId) {
      drag.current = null;
      setGuides({});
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
      data-overlay={overlayControls || undefined}
      data-windowed={(import.meta.env.WINDOWED && !selectiveInput) || undefined}
      data-theme={space.theme}
      className={`${editing ? "editing" : ""} ${active && focused ? "focused" : ""}`}
      onPointerDownCapture={(e) => {
        if (layer && active && e.isPrimary && !document.hasFocus())
          void invoke("request_layer_keyboard").catch(console.error);
        if ((e.target as Element).matches("footer input[type=range]"))
          slider.current = {};
      }}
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
          if (editing) {
            if (e.timeStamp - wheel.current.time > 250)
              wheel.current = { time: e.timeStamp };
            wheel.current.time = e.timeStamp;
            adjust(
              Math.exp(-e.deltaY * 0.001),
              e.clientX,
              e.clientY,
              wheel.current,
            );
          }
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
            transform:
              full && s === space
                ? "none"
                : `translate(${s.view.x}px,${s.view.y}px) scale(${s.view.z})`,
          }}
        >
          {s.cards.map((c, index) => (
            <article
              hidden={!visible(s, c)}
              id={`widget-${c.id}`}
              onFocusCapture={(event) => {
                if (interactive(s, c) && event.target.matches(widgetInput)) {
                  lastInput.current = { id: c.id, page: false };
                }
              }}
              data-frame={
                isAction(c.kind) ? undefined : (c.frame ?? "Standard")
              }
              data-muted={editing && c.hidden}
              data-locked={c.locked}
              className={full === c.id ? "full" : undefined}
              aria-label={c.title || "Untitled"}
              data-kind={c.kind ?? "note"}
              key={c.id}
              style={
                full === c.id
                  ? { opacity: c.opacity / 100 }
                  : {
                      left: c.x,
                      top: c.y,
                      width: c.w,
                      height: c.h,
                      zIndex: index,
                      opacity: c.opacity / 100,
                    }
              }
            >
              {isAction(c.kind) ? (
                <>
                  <button
                    className="action-face"
                    onPointerDown={(e) => begin(e, "action", c)}
                    onClick={() => {
                      if (overlayControls && mode === "Passive")
                        void invoke(c.kind === "hide" ? "toggle_visibility" : "interact");
                      else if (mode === "Interactive")
                        void (c.kind === "hide"
                          ? invoke("toggle_visibility")
                          : release());
                    }}
                  >
                    {import.meta.env.WINDOWED && !overlayControls && !editing
                      ? "Minimize"
                      : c.kind === "hide"
                        ? "Hide"
                        : editing
                          ? "Interact / Release"
                          : active
                            ? "Release"
                            : "Interact"}
                  </button>
                  {editing && (
                    <Visibility card={c} toggle={() => toggle(c.id)} />
                  )}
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
                            ? change(withoutCard(space, c.id))
                            : confirmRemove(c.id)
                        }
                      >
                        <Icon name={remove === c.id ? "check" : "close"} />
                      </button>
                      {!c.locked && (
                        <button
                          className="resize"
                          aria-label="Resize"
                          onPointerDown={(e) => begin(e, "resize", c)}
                        >
                          <Icon name="resize" />
                        </button>
                      )}
                    </>
                  )}
                </>
              ) : (
                <WidgetFrame
                  card={c}
                  mode={mode}
                  full={full === c.id}
                  removing={remove === c.id}
                  begin={begin}
                  toggle={() => toggle(c.id)}
                  update={(delta) => update(c.id, delta)}
                  maximize={() => maximize(full ? null : c.id)}
                  remove={() =>
                    remove === c.id
                      ? change(withoutCard(space, c.id))
                      : confirmRemove(c.id)
                  }
                  back={() =>
                    change({ cards: [c, ...cards.filter((a) => a !== c)] })
                  }
                >
                  {c.kind === "clock" ? (
                    <Clock visible={visible(s, c)} />
                  ) : c.kind === "terminal" ? (
                    <Suspense fallback={<small>Loading terminal…</small>}>
                      <Shell
                        id={c.id}
                        settings={c.terminal}
                        profiles={doc.profiles ?? []}
                        onProfiles={(profiles) =>
                          setDoc((d) => ({ ...d, profiles }))
                        }
                        visible={visible(s, c) && !editing}
                        onSettings={(terminal) => update(c.id, { terminal })}
                        onLive={onLive}
                        zoom={full === c.id ? 1 : s.view.z}
                        interactive={interactive(s, c)}
                      />
                    </Suspense>
                  ) : c.kind === "web" ? (
                    <Web
                      id={c.id}
                      zoom={full === c.id ? 1 : s.view.z}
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
                </WidgetFrame>
              )}
            </article>
          ))}
        </section>
      ))}
      {guides.x !== undefined && (
        <div
          className="guide"
          style={{ left: guides.x, top: 0, width: 1, height: "100%" }}
        />
      )}
      {guides.y !== undefined && (
        <div
          className="guide"
          style={{ top: guides.y, left: 0, height: 1, width: "100%" }}
        />
      )}
      {active && (
        <Toolbar
          pinned={pinned}
          layer={layer}
          live={live}
          full={full}
          maximize={maximize}
          undo={undo}
          redo={redo}
          key={mode}
          nav={nav}
          panel={panel}
          open={open}
          position={position}
          place={place}
          remember={remember}
          refresh={() => refresh((n) => n + 1)}
          doc={doc}
          space={space}
          editing={editing}
          keys={keys}
          status={status}
          adjust={adjust}
          fitAll={fitAll}
          change={change}
          add={add}
          toggle={toggle}
          commit={(next) => {
            maximize(null);
            if (!next.spaces.some((s) => s.id === space.id)) forget(space.id);
            setDoc(next);
            open(null);
          }}
        />
      )}
      {problem && (
        <aside>
          {status} <button onClick={() => setDoc({ ...doc })}>Retry</button>
        </aside>
      )}
    </main>
  );
}
