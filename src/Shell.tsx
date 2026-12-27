import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  shellNames,
  terminalDefaults,
  terminalViewport,
  terminalArgs,
  type TerminalSettings,
  type SessionState,
} from "./layout";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import {
  TerminalPreferences,
  type PreferenceProps,
} from "./TerminalPreferences";
import "@xterm/xterm/css/xterm.css";
import "./shell.css";

type Session = {
  terminal: Terminal;
  search: SearchAddon;
  id?: number;
  disposed: boolean;
  observer?: ResizeObserver;
  scrollTimer?: number;
  refit?: () => void;
};
function dispose(session: Session) {
  session.disposed = true;
  session.observer?.disconnect();
  window.clearTimeout(session.scrollTimer);
  session.terminal.dispose();
  if (session.id !== undefined) void invoke("term_stop", { id: session.id });
}
function appearance(t: TerminalSettings, fontSize: number) {
  return {
    fontSize,
    fontFamily: t.fontFamily.trim() || terminalDefaults.fontFamily,
    scrollback: t.scrollback,
    cursorBlink: t.cursorBlink,
    cursorStyle: t.cursorStyle,
    theme: {
      background: `${t.background}00`,
      foreground: t.foreground,
      cursor: t.cursor,
    },
  };
}
export default function Shell({
  interactive,
  zoom,
  id,
  onLive,
  settings = terminalDefaults,
  visible,
  ...preferences
}: PreferenceProps & {
  visible: boolean;
  id: string;
  onLive: (id: string, state?: SessionState) => void;
  interactive: boolean;
  zoom: number;
}) {
  const { scale, size, fontSize } = terminalViewport(zoom, settings.fontSize);
  const [configuring, configure] = useState(false);
  const [finding, find] = useState(false);
  const [query, setQuery] = useState("");
  const [miss, setMiss] = useState(false);
  const [unread, setUnread] = useState(false);
  const shown = useRef(visible);
  useLayoutEffect(() => {
    shown.current = visible;
    if (visible) setUnread(false);
  }, [visible]);
  const host = useRef<HTMLDivElement>(null);
  const current = useRef<Session | null>(null);
  const [status, setStatus] = useState<
    "idle" | "starting" | "running" | "ended"
  >("idle");
  useLayoutEffect(() => {
    onLive(
      id,
      status === "idle" ? undefined : { status, unread: unread && !visible },
    );
  }, [id, status, onLive, unread, visible]);
  useLayoutEffect(() => () => onLive(id), [id, onLive]);
  const [confirm, setConfirm] = useState(false);
  const [problem, report] = useState("");
  useEffect(
    () => () => {
      if (current.current) dispose(current.current);
    },
    [],
  );
  useEffect(() => {
    setConfirm(false);
    if (!interactive) {
      configure(false);
      find(false);
      current.current?.terminal.blur();
    }
  }, [interactive]);
  useLayoutEffect(() => {
    const session = current.current;
    if (session) {
      session.terminal.options = appearance(settings, fontSize);
      session.refit?.();
    }
  }, [fontSize, settings]);
  function search(reverse = false) {
    const addon = current.current?.search;
    if (!addon || !query) return;
    setMiss(!(reverse ? addon.findPrevious(query) : addon.findNext(query)));
  }
  function closeSearch() {
    find(false);
    current.current?.terminal.clearSelection();
    current.current?.terminal.focus();
  }
  async function paste(session: Session) {
    try {
      const text = await navigator.clipboard.readText();
      if (!session.disposed && host.current?.closest("[inert]") === null) {
        session.terminal.focus();
        session.terminal.paste(text);
      }
    } catch (error) {
      report(String(error));
    }
  }
  useEffect(() => {
    const element = host.current;
    if (!interactive || !settings.copyOnSelection || !element) return;
    // Search also selects text. Only copy a selection made with the mouse.
    const copy = () => {
      const text = current.current?.terminal.getSelection();
      if (text)
        void navigator.clipboard
          .writeText(text)
          .catch((e) => report(String(e)));
    };
    const begin = (e: MouseEvent) => {
      if (e.button === 0)
        window.addEventListener("mouseup", copy, { once: true });
    };
    element.addEventListener("mousedown", begin, true);
    return () => {
      element.removeEventListener("mousedown", begin, true);
      window.removeEventListener("mouseup", copy);
    };
  }, [interactive, settings.copyOnSelection]);
  async function start() {
    if (!host.current || !interactive) return;
    if (current.current) dispose(current.current);
    configure(false);
    find(false);
    setMiss(false);
    setUnread(false);
    setStatus("starting");
    report("");
    const terminal = new Terminal({
      ...appearance(settings, fontSize),
      allowTransparency: true,
      linkHandler: { activate: () => {} },
    });
    const session: Session = {
      terminal,
      search: new SearchAddon(),
      disposed: false,
    };
    terminal.loadAddon(session.search);
    terminal.attachCustomKeyEventHandler((e) => {
      if (e.key === "Escape" && !session.disposed) e.stopPropagation();
      if (e.ctrlKey && e.shiftKey && e.code === "KeyF") {
        if (e.type === "keydown") {
          e.preventDefault();
          configure(false);
          find(true);
        }
        return false;
      }
      return true;
    });
    current.current = session;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host.current);
    terminal.onScroll(() => {
      const root = terminal.element;
      if (!root || root.closest("[inert]")) return;
      root.classList.add("scrolling");
      window.clearTimeout(session.scrollTimer);
      session.scrollTimer = window.setTimeout(() => {
        root.classList.remove("scrolling");
      }, 700);
    });
    const resize = () => {
      if (host.current?.clientWidth && host.current.clientHeight) fit.fit();
    };
    session.refit = resize;
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host.current);
    session.observer = observer;
    const fail = (e: unknown) => {
      if (!session.disposed) report(String(e));
    };
    const output = new Channel<ArrayBuffer>();
    output.onmessage = (bytes) => {
      if (session.disposed) return;
      if (bytes.byteLength) {
        if (!shown.current) setUnread(true);
        terminal.write(new Uint8Array(bytes));
        return;
      }
      session.id = undefined;
      session.disposed = true;
      terminal.options.disableStdin = true;
      setStatus("ended");
      setConfirm(false);
    };

    const syncSize = () => {
      if (session.id !== undefined)
        void invoke("term_resize", {
          id: session.id,
          cols: terminal.cols,
          rows: terminal.rows,
        }).catch(fail);
    };
    terminal.onResize(syncSize);
    const pending: string[] = [];
    const send = (data: string) => {
      if (session.disposed) return;
      if (session.id === undefined) {
        pending.push(data);
        return;
      }
      void invoke("term_input", { id: session.id, data }).catch(fail);
    };
    terminal.onData(send);
    try {
      const { cols, rows } = terminal;
      const id = await invoke<number>("term_start", {
        launch: {
          shell: settings.shell,
          executable: settings.executable,
          directory: settings.directory,
          args: terminalArgs(settings.args),
        },
        cols,
        rows,
        output,
      });
      if (session.disposed) {
        await invoke("term_stop", { id });
        return;
      }
      session.id = id;
      // Closing settings can resize the grid while the PTY is starting.
      if (cols !== terminal.cols || rows !== terminal.rows) syncSize();
      pending.forEach(send);
      setStatus("running");
      resize();
      if (
        host.current?.closest("main:not(.editing)") &&
        host.current.offsetWidth
      )
        terminal.focus();
    } catch (e) {
      if (!session.disposed) {
        fail(e);
        dispose(session);
        current.current = null;
        setStatus("idle");
      }
    }
  }
  function stop() {
    if (!confirm) {
      setConfirm(true);
      return;
    }
    const id = current.current?.id;
    if (id !== undefined)
      void invoke("term_stop", { id }).catch((e) => report(String(e)));
  }
  return (
    <div
      className="shell"
      data-live={status === "starting" || status === "running"}
      inert={!interactive}
    >
      <div className="shell-tools">
        <span>
          {status === "ended"
            ? "Session ended"
            : status === "running"
              ? "Live"
              : status === "starting"
                ? "Starting…"
                : shellNames[settings.shell]}
        </span>
        {(status === "running" || status === "ended") && (
          <button
            title="Find in scrollback (Ctrl+Shift+F)"
            aria-expanded={finding}
            onClick={() => {
              configure(false);
              if (finding) closeSearch();
              else find(true);
            }}
          >
            Find
          </button>
        )}
        <button
          aria-expanded={configuring}
          aria-label="Terminal settings"
          onClick={() => {
            find(false);
            configure(!configuring);
          }}
        >
          {configuring ? "Done" : "Settings"}
        </button>
        {status === "running" ? (
          <>
            <button onClick={stop}>{confirm ? "Confirm stop" : "Stop"}</button>
            {confirm && (
              <button onClick={() => setConfirm(false)}>Cancel</button>
            )}
          </>
        ) : (
          <button
            disabled={!interactive || status === "starting"}
            onClick={start}
          >
            Start shell
          </button>
        )}
      </div>
      {configuring && (
        <TerminalPreferences settings={settings} {...preferences} />
      )}
      {finding && (
        <div className="shell-tools shell-find">
          <input
            autoFocus
            aria-label="Find in scrollback"
            placeholder="Find in scrollback"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setMiss(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") search(e.shiftKey);
              if (e.key === "Escape") {
                e.stopPropagation();
                closeSearch();
              }
            }}
          />
          {miss && <span role="status">No match</span>}
          <button disabled={!query} onClick={() => search(true)}>
            Prev
          </button>
          <button disabled={!query} onClick={() => search()}>
            Next
          </button>
          <button aria-label="Close search" onClick={closeSearch}>
            ×
          </button>
        </div>
      )}
      {interactive && problem && (
        <div role="alert">
          {problem}
          {status === "idle" && (
            <button onClick={() => configure(true)}>Review settings</button>
          )}
          <button onClick={() => report("")}>Dismiss</button>
        </div>
      )}
      <div className="shell-viewport">
        <div
          ref={host}
          className="shell-host"
          onContextMenuCapture={(e) => {
            if (
              !interactive ||
              !settings.rightClickPaste ||
              !current.current?.id
            )
              return;
            e.preventDefault();
            e.stopPropagation();
            void paste(current.current);
          }}
          style={{ width: size, height: size, transform: `scale(${scale})` }}
        />
      </div>
    </div>
  );
}
