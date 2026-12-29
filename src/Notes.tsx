import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Element, Root } from "hast";
import { useTrackedFile } from "./useTrackedFile";
import "./notes.css";

type TextSelection = { start: number; end: number };
type NoteFile = Pick<File, "name" | "arrayBuffer">;
type PendingImport = { name: string; content: string; path?: string };

export const noteFileAccept = ".md,.markdown,.txt,text/markdown,text/plain";

const noteFilePattern = /\.(md|markdown|txt)$/i;

export async function readNoteFile(file: NoteFile): Promise<string> {
  if (!noteFilePattern.test(file.name)) {
    throw new Error(
      "Unsupported file type. Choose a .md, .markdown or .txt file.",
    );
  }
  let data: ArrayBuffer;
  try {
    data = await file.arrayBuffer();
  } catch {
    throw new Error(`Could not read ${file.name}.`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new Error(`${file.name} is not valid UTF-8 text.`);
  }
}

const scrollTimers = new WeakMap<HTMLElement, number>();

export function noteScrollbar(interactive: boolean) {
  return {
    "data-note-scroll": interactive,
    onScroll({ currentTarget: el }: React.UIEvent<HTMLElement>) {
      el.classList.add("scrolling");
      window.clearTimeout(scrollTimers.get(el));
      scrollTimers.set(
        el,
        window.setTimeout(() => el.classList.remove("scrolling"), 700),
      );
    },
    onPointerMove(event: React.PointerEvent<HTMLElement>) {
      const el = event.currentTarget;
      const rect = el.getBoundingClientRect();
      const edge = ((el.offsetWidth - el.clientWidth) * rect.width) / el.offsetWidth;
      el.classList.toggle("scroll-edge", rect.right - event.clientX <= edge);
    },
    onPointerLeave({ currentTarget: el }: React.PointerEvent<HTMLElement>) {
      el.classList.remove("scroll-edge");
    },
  };
}

const remarkPlugins = [remarkGfm];

function markSourceLines() {
  function visit(parent: Root | Element) {
    for (const child of parent.children) {
      if (child.type !== "element") continue;
      if (
        child.position &&
        /^(p|h[1-6]|pre|li|tr|blockquote|hr)$/.test(child.tagName)
      ) {
        child.properties.dataLine = child.position.start.line - 1;
      }
      visit(child);
    }
  }
  return visit;
}

const rehypePlugins = [markSourceLines];

type Anchor = { line: number; y: number };

function previewAnchors(el: HTMLElement, lines: number) {
  const anchors: Anchor[] = [{ line: 0, y: 0 }];
  const rect = el.getBoundingClientRect();
  const scale = el.offsetHeight / rect.height;
  for (const block of el.querySelectorAll<HTMLElement>("[data-line]")) {
    const line = Number(block.dataset.line);
    const y = (block.getBoundingClientRect().top - rect.top) * scale + el.scrollTop;
    const last = anchors[anchors.length - 1];
    if (line > last.line && y > last.y) anchors.push({ line, y });
  }
  anchors.push({ line: lines, y: el.scrollHeight });
  return anchors;
}

function interpolate(x: number, a: number, b: number, from: number, to: number) {
  return from + ((x - a) / (b - a)) * (to - from);
}

function sourceAnchors(el: HTMLTextAreaElement) {
  const mirror = document.createElement("div");
  mirror.className = "ld-note-source";
  Object.assign(mirror.style, {
    position: "absolute",
    visibility: "hidden",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    width: `${el.clientWidth}px`,
  });
  const rows = el.value.split("\n").map((line) => {
    const row = document.createElement("div");
    row.textContent = line || "\u200b";
    mirror.append(row);
    return row;
  });
  el.after(mirror);
  const anchors = rows.map((row, line) => ({ line, y: row.offsetTop }));
  mirror.remove();
  anchors.push({ line: rows.length, y: el.scrollHeight });
  return anchors;
}

function anchorsFor(el: HTMLElement, lines: number) {
  return el instanceof HTMLTextAreaElement
    ? sourceAnchors(el)
    : previewAnchors(el, lines);
}

function visibleLine(el: HTMLElement, lines: number) {
  if (!el.scrollTop) return 0;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 1) return lines;
  const center = el.scrollTop + el.clientHeight / 2;
  const anchors = anchorsFor(el, lines);
  const i = anchors.findIndex((anchor) => anchor.y >= center);
  if (i <= 0) return 0;
  const a = anchors[i - 1], b = anchors[i];
  return interpolate(center, a.y, b.y, a.line, b.line);
}

function scrollToLine(el: HTMLElement, lines: number, line: number) {
  if (line <= 0) return 0;
  if (line >= lines) return el.scrollHeight;
  const anchors = anchorsFor(el, lines);
  const i = anchors.findIndex((anchor) => anchor.line >= line);
  const a = anchors[i - 1], b = anchors[i];
  return interpolate(line, a.line, b.line, a.y, b.y) - el.clientHeight / 2;
}

// Links and images are rendered as inert text placeholders. Dropping the URL
// transform as well keeps references out of the DOM even if a renderer slips.
const dropUrl = () => "";

const markdownComponents: Components = {
  a({ children, href }) {
    return (
      <span className="ld-note-link" title={href || undefined}>
        {children}
      </span>
    );
  },
  img({ alt }) {
    return (
      <span className="ld-note-image">
        {alt ? `[Image: ${alt}]` : "[Image omitted]"}
      </span>
    );
  },
};

export function MarkdownNote({
  text: savedText,
  trackedFile,
  onTrack,
  interactive,
  onChange,
}: {
  text: string;
  trackedFile?: string;
  onTrack: (path: string | undefined, content: string) => void;
  interactive: boolean;
  onChange: (value: string) => void;
}) {
  const session = useTrackedFile(trackedFile, savedText, onChange);
  const text = session?.draft ?? session?.base ?? savedText;
  const [source, setSource] = useState(false);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [problem, setProblem] = useState("");
  const [reading, setReading] = useState(false);
  const editing = interactive && source;
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const selection = useRef<TextSelection | null>(null);
  const restore = useRef(false);
  const preview = useRef<HTMLDivElement>(null);
  const scroll = useRef<{
    line: number;
    lines: number;
    restoredTop?: number;
  } | null>(null);
  const composing = useRef(false);
  const latest = useRef(text);
  const request = useRef(0);

  useLayoutEffect(() => {
    latest.current = text;
    scroll.current = null;
  }, [text]);

  useEffect(() => {
    if (interactive) return;
    request.current += 1;
    setReading(false);
    setPending(null);
    setProblem("");
  }, [interactive]);

  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );

  useLayoutEffect(() => {
    if (!editing) {
      restore.current = false;
      return;
    }
    const el = area.current;
    if (!el) return;
    const saved = selection.current;
    if (restore.current) {
      restore.current = false;
      if (saved) {
        el.setSelectionRange(
          Math.min(saved.start, el.value.length),
          Math.min(saved.end, el.value.length),
        );
      }
      el.focus({ preventScroll: true });
      return;
    }
    if (saved && !composing.current) {
      const start = Math.min(saved.start, el.value.length);
      const end = Math.min(saved.end, el.value.length);
      if (el.selectionStart !== start || el.selectionEnd !== end) {
        el.setSelectionRange(start, end);
      }
    }
  }, [editing, text]);

  useLayoutEffect(() => {
    const el = editing ? area.current : preview.current;
    const saved = scroll.current;
    if (!el || !saved) return;
    el.scrollTop = scrollToLine(el, saved.lines, saved.line);
    saved.restoredTop = el.scrollTop;
  }, [editing]);

  const remember = (el: HTMLTextAreaElement) => {
    selection.current = { start: el.selectionStart, end: el.selectionEnd };
  };

  const toggle = () => {
    const el = editing ? area.current : preview.current;
    if (el && el.scrollTop !== scroll.current?.restoredTop) {
      const lines = text.split(/\r\n?|\n/).length;
      scroll.current = { line: visibleLine(el, lines), lines };
    }
    restore.current = !editing;
    setSource(!editing);
  };

  const openFile = () => {
    setProblem("");
    picker.current?.click();
  };

  const apply = (selection: PendingImport) => {
    if (selection.path) onTrack(selection.path, selection.content);
    else onChange(selection.content);
  };

  const [trackingRequest, setTrackingRequest] = useState(false);
  const choose = async (file?: File) => {
    setTrackingRequest(!file);
    const ticket = ++request.current;
    setReading(true);
    setProblem("");
    setPending(null);
    try {
      let selection: PendingImport;
      if (file) {
        selection = { name: file.name, content: await readNoteFile(file) };
      } else {
        const result = await invoke<{ path: string; content: string } | null>(
          "markdown_pick",
        );
        if (!result) return;
        const name = result.path.split(/[\\/]/).pop()!;
        if (!noteFilePattern.test(name)) {
          throw new Error(
            "Unsupported file type. Choose a .md, .markdown or .txt file.",
          );
        }
        selection = { ...result, name };
      }
      if (ticket !== request.current) return;
      if (latest.current.length > 0) setPending(selection);
      else apply(selection);
    } catch (e) {
      if (ticket !== request.current) return;
      setProblem(
        e instanceof Error
          ? e.message
          : typeof e === "string"
            ? e
            : "Could not open that file.",
      );
    } finally {
      if (ticket === request.current) setReading(false);
    }
  };

  const pick = (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = "";
    if (file) void choose(file);
  };

  const accept = () => {
    if (!pending) return;
    setPending(null);
    setProblem("");
    apply(pending);
  };

  return (
    <div
      className={`ld-note ${
        interactive ? "ld-note--interactive" : "ld-note--passive"
      }${editing ? " ld-note--editing" : ""}`}
    >
      {interactive && (
        <div className="ld-note-bar">
          {session?.timer !== undefined && <small>Unsaved</small>}
          {session &&
            [-1, 1].map((delta) => (
              <button
                key={delta}
                type="button"
                className="ld-note-action"
                disabled={!session.canMove(delta)}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => void session.save(delta)}
              >
                {delta < 0 ? "Undo" : "Redo"}
              </button>
            ))}
          {trackedFile ? (
            <button
              type="button"
              className="ld-note-action"
              onPointerDown={(e) => e.stopPropagation()}
              disabled={session?.saving}
              onClick={() => onTrack(undefined, text)}
            >
              Untrack
            </button>
          ) : (
            <>
              <button
                type="button"
                className="ld-note-action"
                title="Import a local Markdown or text file"
                disabled={reading}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={openFile}
              >
                {reading && !trackingRequest ? "Reading…" : "Open file"}
              </button>
              <button
                type="button"
                className="ld-note-action"
                disabled={reading}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => void choose()}
              >
                {reading && trackingRequest ? "Reading…" : "Track file"}
              </button>
            </>
          )}
          <button
            type="button"
            className="ld-note-toggle"
            title={editing ? "Show rendered preview" : "Edit Markdown source"}
            aria-pressed={editing}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={toggle}
          >
            {editing ? "Preview" : "Edit"}
          </button>
          <input
            ref={picker}
            className="ld-note-file"
            type="file"
            accept={noteFileAccept}
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => pick(e.currentTarget)}
          />
        </div>
      )}
      {interactive && pending && (
        <div
          className="ld-note-confirm"
          role="group"
          aria-label="Confirm file import"
        >
          <span>
            {pending.path
              ? "Replace current note and track "
              : "Replace current note with "}
            <strong>{pending.name}</strong>?
          </span>
          <button
            type="button"
            className="ld-note-action"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={accept}
          >
            Replace
          </button>
          <button
            type="button"
            className="ld-note-action"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setPending(null)}
          >
            Cancel
          </button>
        </div>
      )}
      {(session?.error || session?.readError) && (
        <p className="ld-note-error" role="alert">
          {session.error || session.readError}
        </p>
      )}
      {interactive && problem && (
        <p className="ld-note-error" role="alert">
          {problem}{" "}
          <button onClick={trackingRequest ? () => void choose() : openFile}>
            Choose another file
          </button>
        </p>
      )}
      {editing ? (
        <textarea
          {...noteScrollbar(interactive)}
          ref={area}
          className="ld-note-source"
          aria-label="Markdown source"
          placeholder="Write Markdown…"
          readOnly={!!trackedFile && session?.base === undefined}
          spellCheck
          value={text}
          onKeyDown={(e) => {
            if (!session || !(e.ctrlKey || e.metaKey) || e.altKey) return;
            const key = e.key.toLowerCase();
            if (key !== "z" && key !== "y") return;
            e.preventDefault();
            void session.save(key === "y" || e.shiftKey ? 1 : -1);
          }}
          onSelect={(e) => remember(e.currentTarget)}
          onClick={(e) => remember(e.currentTarget)}
          onKeyUp={(e) => remember(e.currentTarget)}
          onBlur={(e) => remember(e.currentTarget)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(e) => {
            composing.current = false;
            remember(e.currentTarget);
          }}
          onChange={(e) => {
            const el = e.currentTarget;
            remember(el);
            if (session) session.edit(el.value);
            else onChange(el.value);
          }}
        />
      ) : (
        <div
          ref={preview}
          className="ld-note-preview"
          {...noteScrollbar(interactive)}
        >
          <Markdown
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            skipHtml
            urlTransform={dropUrl}
            components={markdownComponents}
          >
            {text}
          </Markdown>
        </div>
      )}
    </div>
  );
}

const pad = (value: number) => String(value).padStart(2, "0");

const dateFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
});

const nextMinuteDelay = () => 60000 - (Date.now() % 60000);

export function Clock({ visible }: { visible: boolean }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!visible) return;
    let timer = 0;
    const arm = () => {
      timer = window.setTimeout(() => {
        setNow(new Date());
        arm();
      }, nextMinuteDelay());
    };
    setNow(new Date());
    arm();
    return () => window.clearTimeout(timer);
  }, [visible]);

  if (!visible) return null;
  return (
    <div className="ld-clock" role="timer" aria-live="off">
      <span className="ld-clock-time">
        {pad(now.getHours())}:{pad(now.getMinutes())}
      </span>
      <span className="ld-clock-date">{dateFormat.format(now)}</span>
    </div>
  );
}
