import { type ReactNode, type PointerEvent } from "react";
import { canDrag, frames, type Card, type DragSource } from "./layout";
import { Icon } from "./Icon";

type Props = {
  card: Card;
  mode: string;
  full: boolean;
  removing: boolean;
  begin: (event: PointerEvent, source: DragSource, card: Card) => void;
  update: (delta: Partial<Card>) => void;
  toggle: () => void;
  maximize: () => void;
  remove: () => void;
  appearance: () => void;
  back: () => void;
  children: ReactNode;
};

export function WidgetFrame({
  card,
  mode,
  full,
  removing,
  begin,
  update,
  toggle,
  maximize,
  remove,
  appearance,
  back,
  children,
}: Props) {
  const editing = mode === "Editing";
  const interactive = mode === "Interactive";
  const title = card.title || "Untitled";
  const frame = card.frame ?? "Standard";
  const filename =
    frame === "Standard" && card.kind === "markdown"
      ? card.trackedFile?.split(/[\\/]/).pop()
      : undefined;
  const resize = !full && canDrag(mode, "resize", card) && (
    <button
      className="resize"
      aria-label="Resize"
      title="Drag to resize"
      onPointerDown={(e) => begin(e, "resize", card)}
    >
      <Icon name="resize" />
    </button>
  );
  return (
    <>
      {(editing || frame !== "Borderless") && (
        <header
          onPointerDown={(e) => {
            if (!(e.target as Element).closest("button,input,select"))
              begin(e, "header", card);
          }}
          onDoubleClick={(e) => {
            if (interactive && !(e.target as Element).closest("button,.grip"))
              maximize();
          }}
        >
          {interactive && !full && !card.locked && (
            <span
              className="grip"
              title="Drag to move"
              onPointerDown={(e) => begin(e, "grip", card)}
            >
              <Icon name="grip" />
            </span>
          )}
          <Icon name={card.kind ?? "note"} />
          {editing ? (
            <>
              <input
                aria-label="Widget title"
                maxLength={48}
                value={card.title}
                onChange={(e) => update({ title: e.target.value })}
              />
              {!removing && (
                <select
                  aria-label="Frame style"
                  value={frame}
                  onChange={(e) =>
                    update({ frame: e.target.value as Card["frame"] })
                  }
                >
                  {frames.map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </select>
              )}
              <Visibility card={card} toggle={toggle} />
              <button
                aria-label={removing ? "Confirm remove" : "Remove widget"}
                title="Remove widget"
                onClick={remove}
              >
                {removing ? (
                  card.kind === "terminal" ? (
                    "End & remove"
                  ) : (
                    "Confirm remove"
                  )
                ) : (
                  <Icon name="close" />
                )}
              </button>
            </>
          ) : (
            <>
              <strong>{title}</strong>
              {filename && (
                <span className="tracked-filename" title={filename}>
                  {filename}
                </span>
              )}
              {interactive && (
                <>
                  <button
                    title={full ? "Restore" : "Maximize"}
                    aria-label={`${full ? "Restore" : "Maximize"} ${title}`}
                    onClick={maximize}
                  >
                    <Icon name={full ? "restore" : "max"} />
                  </button>
                  <Visibility card={card} toggle={toggle} />
                </>
              )}
            </>
          )}
        </header>
      )}
      {children}
      {editing ? (
        <footer>
          <button title="Send to back" onClick={back}>
            Back
          </button>
          <button onClick={appearance}>Opacity</button>
          {resize}
        </footer>
      ) : (
        resize
      )}
    </>
  );
}

export function Visibility({
  card,
  toggle,
}: {
  card: Card;
  toggle: () => void;
}) {
  const label = card.hidden ? "Show widget" : "Hide widget";
  return (
    <button
      className="visibility"
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      <Icon name={card.hidden ? "off" : "eye"} />
    </button>
  );
}
