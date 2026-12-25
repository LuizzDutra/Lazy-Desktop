import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  shellNames,
  terminalDefaults,
  terminalViewport,
  type TerminalSettings,
} from "./layout";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import "./shell.css";

type Session = {
  terminal: Terminal;
  id?: number;
  disposed: boolean;
  observer?: ResizeObserver;
  refit?: () => void;
};
function dispose(session: Session) {
  session.disposed = true;
  session.observer?.disconnect();
  session.terminal.dispose();
  if (session.id !== undefined) void invoke("term_stop", { id: session.id });
}
export type SessionState = "running" | "starting";
export default function Shell({
  interactive,
  zoom,
  id,
  onLive,
  settings = terminalDefaults,
  onSettings,
}: {
  settings?: TerminalSettings;
  onSettings: (settings: TerminalSettings) => void;
  id: string;
  onLive: (id: string, state?: SessionState) => void;
  interactive: boolean;
  zoom: number;
}) {
  const { scale, size, fontSize } = terminalViewport(zoom, settings.fontSize);
  const [configuring, configure] = useState(false);
  const [shells, setShells] = useState<string[]>([]);
  const host = useRef<HTMLDivElement>(null);
  const current = useRef<Session | null>(null);
  const [status, setStatus] = useState<
    "idle" | "starting" | "running" | "ended"
  >("idle");
  useLayoutEffect(() => {
    if (status !== "running" && status !== "starting") return;
    onLive(id, status);
    return () => onLive(id);
  }, [id, status, onLive]);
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
      current.current?.terminal.blur();
    }
  }, [interactive]);
  useLayoutEffect(() => {
    const session = current.current;
    if (session) {
      session.terminal.options.fontSize = fontSize;
      session.refit?.();
    }
  }, [fontSize]);
  async function start() {
    if (!host.current || !interactive) return;
    if (current.current) dispose(current.current);
    configure(false);
    setStatus("starting");
    report("");
    const terminal = new Terminal({
      fontFamily: "Consolas, monospace",
      fontSize,
      scrollback: 3000,
      cursorBlink: false,
      theme: {
        background: "#10161d",
        foreground: "#e1edf6",
        cursor: "#8ce9ca",
      },
      linkHandler: { activate: () => {} },
    });
    const session: Session = { terminal, disposed: false };
    current.current = session;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host.current);
    const resize = () => {
      if (
        !session.disposed &&
        host.current?.clientWidth &&
        host.current.clientHeight
      )
        fit.fit();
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
        terminal.write(new Uint8Array(bytes));
        return;
      }
      session.id = undefined;
      session.disposed = true;
      observer.disconnect();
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
        shell: settings.shell,
        executable: settings.executable,
        directory: settings.directory,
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
    <div className="shell" inert={!interactive}>
      <div className="shell-tools">
        <span>
          {status === "ended"
            ? "Session ended"
            : status === "running"
              ? "Live · Esc goes to shell"
              : status === "starting"
                ? "Starting…"
                : shellNames[settings.shell]}
        </span>
        <button
          aria-expanded={configuring}
          aria-label="Terminal settings"
          onClick={() => {
            if (!configuring)
              void invoke<string[]>("term_shells")
                .then(setShells)
                .catch((e) => report(String(e)));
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
        <div className="shell-settings">
          <label>
            Shell · next start
            <select
              value={settings.shell}
              onChange={(e) =>
                onSettings({
                  ...settings,
                  shell: e.target.value as TerminalSettings["shell"],
                })
              }
            >
              {Object.entries(shellNames).map(([key, label]) => {
                const available =
                  key === "default" || key === "custom" || shells.includes(key);
                return (
                  (available || key === settings.shell) && (
                    <option key={key} value={key} disabled={!available}>
                      {label}
                      {!available && " (unavailable)"}
                    </option>
                  )
                );
              })}
            </select>
          </label>
          {settings.shell === "custom" && (
            <label>
              Executable
              <input
                spellCheck={false}
                placeholder="Absolute path, no arguments"
                value={settings.executable}
                onChange={(e) =>
                  onSettings({ ...settings, executable: e.target.value })
                }
              />
            </label>
          )}
          <label>
            Working directory · next start
            <input
              spellCheck={false}
              placeholder={
                settings.shell === "wsl"
                  ? "Linux path (default: ~)"
                  : "Absolute path (default: home)"
              }
              value={settings.directory}
              onChange={(e) =>
                onSettings({ ...settings, directory: e.target.value })
              }
            />
          </label>
          <label>
            Base font · {settings.fontSize} px
            <input
              type="range"
              min={8}
              max={32}
              value={settings.fontSize}
              onChange={(e) =>
                onSettings({ ...settings, fontSize: e.target.valueAsNumber })
              }
            />
          </label>
        </div>
      )}
      {problem && <div role="alert">{problem}</div>}
      <div className="shell-viewport">
        <div
          ref={host}
          className="shell-host"
          style={{ width: size, height: size, transform: `scale(${scale})` }}
        />
      </div>
    </div>
  );
}
