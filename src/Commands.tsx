import { useState } from "react";
import {
  createSpace,
  deleteWorkspace,
  duplicateSpace,
  kinds,
  themes,
  type Kind,
  type Layout,
  type Space,
} from "./layout";
import { Icon } from "./Icon";
import { ShortcutSettings } from "./ShortcutSettings";

export type Panel = "spaces" | "widgets" | "add" | "settings" | "shortcuts";
const widgets: Record<Kind, [string, string]> = {
  note: ["Note", "Jot down plain text."],
  markdown: ["Markdown", "Write, import or preview a formatted guide."],
  terminal: ["Terminal", "Start a local PowerShell session."],
  web: ["Web", "Browse an HTTPS site in an isolated view."],
  clock: ["Clock", "Show the local time and date."],
  interaction: [
    "Interact / Release button",
    "Switch between the overlay and the app below.",
  ],
  hide: ["Hide button", "Hide the overlay until restored by shortcut or tray."],
};

type Props = {
  panel: Panel;
  doc: Layout;
  space: Space;
  commit: (next: Layout) => void;
  change: (patch: Partial<Space>) => void;
  close: () => void;
  shortcuts: () => void;
  add: (kind: Kind) => void;
  toggle: (id: string) => void;
};

function Workspaces({ doc, space, commit, change }: Props) {
  const [action, setAction] = useState<"new" | "rename" | "delete" | null>(
    null,
  );
  const [draft, setDraft] = useState("");
  const name = draft.trim();
  const duplicate = doc.spaces.some(
    (s) =>
      (action !== "rename" || s.id !== space.id) &&
      s.name.toLowerCase() === name.toLowerCase(),
  );
  const append = (s: Space) =>
    commit({ ...doc, spaces: [...doc.spaces, s], active: s.id });
  const cancel = (
    <button
      key="cancel"
      type="button"
      autoFocus={action === "delete"}
      onClick={() => setAction(null)}
    >
      <Icon name="back" />
      Cancel
    </button>
  );
  if (action === "delete")
    return (
      <>
        <h3>Delete workspace</h3>
        <p>
          Delete <b>{space.name}</b> and all its widgets? Running terminals in
          this workspace will stop. This cannot be undone.
        </p>
        {cancel}
        <button
          className="danger"
          onClick={() => commit(deleteWorkspace(doc, space.id))}
        >
          <Icon name="trash" />
          Confirm delete
        </button>
      </>
    );
  if (action)
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!name || duplicate) return;
          if (action === "new") append(createSpace(name));
          else {
            change({ name });
            setAction(null);
          }
        }}
      >
        <h3>{action === "new" ? "New workspace" : "Rename workspace"}</h3>
        <input
          aria-label="Workspace name"
          autoFocus
          maxLength={32}
          value={draft}
          placeholder="Workspace name"
          onChange={(e) => setDraft(e.target.value)}
        />
        {duplicate && <p role="alert">That name is already in use.</p>}
        <button className="primary" disabled={!name || duplicate}>
          <Icon name="check" />
          {action === "new" ? "Create workspace" : "Save name"}
        </button>
        {cancel}
      </form>
    );
  return (
    <>
      <h3>Workspaces</h3>
      {doc.spaces.map((s) => (
        <button
          key={s.id}
          aria-current={s === space}
          onClick={() => commit({ ...doc, active: s.id })}
        >
          <Icon name="stack" />
          <span>
            {s.name}
            <small>
              {s.cards.length} {s.cards.length === 1 ? "widget" : "widgets"} ·{" "}
              {s.theme}
            </small>
          </span>
          {s === space && (
            <span className="end">
              <Icon name="check" />
            </span>
          )}
        </button>
      ))}
      <hr />
      <button
        className="primary"
        onClick={() => {
          setDraft("");
          setAction("new");
        }}
      >
        <Icon name="plus" />
        New workspace
      </button>
      <button
        onClick={() => {
          setDraft(space.name);
          setAction("rename");
        }}
      >
        <Icon name="edit" />
        Rename workspace
      </button>
      <button onClick={() => append(duplicateSpace(space, doc.spaces))}>
        <Icon name="copy" />
        Duplicate workspace
      </button>
      <button
        className="danger"
        disabled={doc.spaces.length === 1}
        onClick={() => setAction("delete")}
      >
        <Icon name="trash" />
        Delete workspace
      </button>
    </>
  );
}

export function Commands(props: Props) {
  const { panel, space, add, close, toggle, change, shortcuts } = props;
  switch (panel) {
    case "spaces":
      return <Workspaces {...props} />;
    case "widgets":
      return (
        <>
          <h3>Widgets</h3>
          {!space.cards.length && (
            <p>Choose Edit → Add widget to get started.</p>
          )}
          {space.cards.map((c) => (
            <label key={c.id}>
              <input
                type="checkbox"
                checked={!c.hidden}
                onChange={() => toggle(c.id)}
              />
              <Icon name={c.kind ?? "note"} />
              <span>
                {c.title || "Untitled"}
                <small>
                  {widgets[c.kind ?? "note"][0]} ·{" "}
                  {c.hidden ? "Hidden" : "Visible"}
                </small>
              </span>
              <span className="end">
                <Icon name={c.hidden ? "off" : "eye"} />
              </span>
            </label>
          ))}
        </>
      );
    case "add":
      return (
        <>
          <h3>Add widget</h3>
          {kinds.map((kind) => (
            <button
              key={kind}
              onClick={() => {
                add(kind);
                close();
              }}
            >
              <Icon name={kind} />
              <span>
                {widgets[kind][0]}
                <small>{widgets[kind][1]}</small>
              </span>
            </button>
          ))}
        </>
      );
    case "shortcuts":
      return <ShortcutSettings close={close} />;
    case "settings":
      return (
        <>
          <h3>Appearance</h3>
          <select
            aria-label="Theme"
            value={space.theme}
            onChange={(e) =>
              change({ theme: e.target.value as Space["theme"] })
            }
          >
            {themes.map((theme) => (
              <option key={theme}>{theme}</option>
            ))}
          </select>
          <button onClick={shortcuts}>
            <Icon name="settings" />
            Global shortcuts
          </button>
          <hr />
          <h3>About</h3>
          <p>
            Lazy Desktop · Layouts are saved locally. Terminal processes end
            when you quit.
          </p>
        </>
      );
  }
}
