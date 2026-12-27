import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import "./notes.css";

type TextSelection = { start: number; end: number };
type NoteFile = Pick<File, "name" | "arrayBuffer">;
type PendingImport = { name: string; content: string };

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

const remarkPlugins = [remarkGfm];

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
  text,
  interactive,
  onChange,
}: {
  text: string;
  interactive: boolean;
  onChange: (value: string) => void;
}) {
  const [source, setSource] = useState(false);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [problem, setProblem] = useState("");
  const [reading, setReading] = useState(false);
  const editing = interactive && source;
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const selection = useRef<TextSelection | null>(null);
  const restore = useRef(false);
  const composing = useRef(false);
  const latest = useRef(text);
  const request = useRef(0);

  useLayoutEffect(() => {
    latest.current = text;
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

  const remember = (el: HTMLTextAreaElement) => {
    selection.current = { start: el.selectionStart, end: el.selectionEnd };
  };

  const toggle = () => {
    if (editing) {
      setSource(false);
    } else {
      restore.current = true;
      setSource(true);
    }
  };

  const openFile = () => {
    setProblem("");
    picker.current?.click();
  };

  const choose = async (file: File) => {
    const ticket = ++request.current;
    setReading(true);
    setProblem("");
    setPending(null);
    try {
      const content = await readNoteFile(file);
      if (ticket !== request.current) return;
      if (latest.current.length > 0) {
        setPending({ name: file.name, content });
      } else {
        onChange(content);
      }
    } catch (e) {
      if (ticket !== request.current) return;
      setProblem(
        e instanceof Error && e.message
          ? e.message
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
    const { content } = pending;
    setPending(null);
    setProblem("");
    onChange(content);
  };

  return (
    <div
      className={`ld-note ${
        interactive ? "ld-note--interactive" : "ld-note--passive"
      }${editing ? " ld-note--editing" : ""}`}
    >
      {interactive && (
        <div className="ld-note-bar">
          <button
            type="button"
            className="ld-note-action"
            title="Import a local Markdown or text file"
            disabled={reading}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={openFile}
          >
            {reading ? "Reading…" : "Open file"}
          </button>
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
            Replace current note with <strong>{pending.name}</strong>?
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
      {interactive && problem && (
        <p className="ld-note-error" role="alert">
          {problem} <button onClick={openFile}>Choose another file</button>
        </p>
      )}
      {editing ? (
        <textarea
          ref={area}
          className="ld-note-source"
          aria-label="Markdown source"
          placeholder="Write Markdown…"
          spellCheck
          value={text}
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
            onChange(el.value);
          }}
        />
      ) : (
        <div className="ld-note-preview">
          <Markdown
            remarkPlugins={remarkPlugins}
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
