import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { terminalViewport } from "./layout";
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
}: {
  id: string;
  onLive: (id: string, state?: SessionState) => void;
  interactive: boolean;
  zoom: number;
}) {
  const { scale, size, fontSize } = terminalViewport(zoom);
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
    if (!interactive) current.current?.terminal.blur();
  }, [interactive]);
  useLayoutEffect(() => {
    const session = current.current;
    if (session) session.terminal.options.fontSize = fontSize;
  }, [fontSize]);
  async function start() {
    if (!host.current || !interactive) return;
    if (current.current) dispose(current.current);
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

    terminal.onResize(({ cols, rows }) => {
      if (session.id !== undefined)
        void invoke("term_resize", { id: session.id, cols, rows }).catch(fail);
    });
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
      const id = await invoke<number>("term_start", {
        cols: terminal.cols,
        rows: terminal.rows,
        output,
      });
      if (session.disposed) {
        await invoke("term_stop", { id });
        return;
      }
      session.id = id;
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
                : "Local terminal"}
        </span>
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
