import { useState } from "react";
import { Icon } from "./Icon";
import type { SessionState } from "./Shell";
import {
  isAction,
  visibility,
  withoutCard,
  type Kind,
  type Space,
  type Selection,
} from "./layout";

export type WidgetProps = {
  space: Space;
  change: (patch: Partial<Space>) => void;
  toggle: (id: string) => void;
  live: ReadonlyMap<string, SessionState>;
  full: string | null;
  maximize: (id: string | null) => void;
  editing: boolean;
  close: () => void;
};
type Collection = "groups" | "presets";

export function Widgets({
  space,
  change,
  toggle,
  live,
  full,
  maximize,
  editing,
  close,
  catalog,
}: WidgetProps & { catalog: Record<Kind, [string, string]> }) {
  const { cards } = space;
  const [removing, setRemoving] = useState<string>();
  const selected = cards.find((c) => c.id === removing);
  const [draft, setDraft] = useState<{
    key: Collection;
    index: number;
    item: Selection;
  }>();
  const visible = cards.filter((c) => !c.hidden).map((c) => c.id);
  const apply = (ids: string[], action: "show" | "hide" | "only" = "only") => {
    maximize(null);
    const next = visibility(cards, ids, action);
    if (next.some((c, i) => c !== cards[i])) change({ cards: next });
  };
  if (editing && selected)
    return (
      <>
        <h3>Remove widget</h3>
        <p>
          Remove <b>{selected.title || "Untitled"}</b>?{" "}
          {live.has(selected.id) &&
            "This will end the terminal session and discard its scrollback."}
        </p>
        <button autoFocus onClick={() => setRemoving(undefined)}>
          <Icon name="back" />
          Cancel
        </button>
        <button
          className="danger"
          onClick={() => {
            change(withoutCard(space, selected.id));
            setRemoving(undefined);
          }}
        >
          <Icon name="close" />
          Confirm remove
        </button>
      </>
    );
  if (draft) {
    const { key, index, item } = draft;
    const items = space[key] ?? [];
    const name = item.name.trim();
    const duplicate = items.some(
      (other, i) =>
        i !== index && other.name.toLowerCase() === name.toLowerCase(),
    );
    const label = key === "groups" ? "group" : "preset";
    const save = (next: Selection[]) => {
      change({ [key]: next });
      setDraft(undefined);
    };
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!name || duplicate) return;
          const next = [...items];
          next[index < 0 ? items.length : index] = { ...item, name };
          save(next);
        }}
      >
        <h3>
          {index < 0 ? "New" : "Edit"} {label}
        </h3>
        <input
          autoFocus
          maxLength={32}
          placeholder="Name"
          aria-label={`${label} name`}
          value={item.name}
          onChange={(e) =>
            setDraft({ ...draft, item: { ...item, name: e.target.value } })
          }
        />
        {duplicate && <p role="alert">That name is already in use.</p>}
        <p>
          {key === "groups"
            ? "Choose members to show or hide together."
            : "Only checked widgets will be visible."}
        </p>
        {cards.map((c) => (
          <label key={c.id}>
            <input
              type="checkbox"
              checked={item.ids.includes(c.id)}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  item: {
                    ...item,
                    ids: e.target.checked
                      ? [...item.ids, c.id]
                      : item.ids.filter((id) => id !== c.id),
                  },
                })
              }
            />
            <Icon name={c.kind ?? "note"} />
            {c.title || "Untitled"}
          </label>
        ))}
        <button className="primary" disabled={!name || duplicate}>
          Save {label}
        </button>
        <button type="button" onClick={() => setDraft(undefined)}>
          Cancel
        </button>
        {index >= 0 && (
          <button
            type="button"
            className="danger"
            onClick={() => save(items.filter((_, i) => i !== index))}
          >
            Delete {label}
          </button>
        )}
      </form>
    );
  }
  if (!cards.length) return <p>Choose Edit → Add widget to get started.</p>;
  return (
    <>
      <h3>
        Widgets · {visible.length}/{cards.length} visible
      </h3>
      <div className="widget-row">
        <button onClick={() => apply(cards.map((c) => c.id))}>
          <Icon name="eye" />
          Show all
        </button>
        <button onClick={() => apply([])}>
          <Icon name="off" />
          Hide all
        </button>
      </div>
      {(["presets", "groups"] as const).map((key) => (
        <div key={key}>
          <hr />
          <h3>{key}</h3>
          {space[key]?.map((item, index) => {
            const shown = item.ids.filter((id) => visible.includes(id)).length;
            const preset = key === "presets";
            const all = shown === item.ids.length;
            return (
              <div key={item.name} className="widget-row">
                <button
                  disabled={!preset && !item.ids.length}
                  aria-current={preset && all && shown === visible.length}
                  onClick={() =>
                    apply(item.ids, preset ? "only" : all ? "hide" : "show")
                  }
                >
                  <Icon name={preset ? "stack" : all ? "eye" : "off"} />
                  <span>
                    {item.name}
                    <small>
                      {preset
                        ? `Show only ${item.ids.length} widgets`
                        : `${all ? "Hide" : "Show"} group · ${shown}/${item.ids.length} visible`}
                    </small>
                  </span>
                </button>
                <button
                  className="tool"
                  aria-label={`Edit ${item.name}`}
                  onClick={() => setDraft({ key, index, item })}
                >
                  <Icon name="edit" />
                </button>
              </div>
            );
          })}
          <button
            onClick={() =>
              setDraft({ key, index: -1, item: { name: "", ids: visible } })
            }
          >
            <Icon name="plus" />
            {key === "groups" ? "New group" : "Save visibility as preset"}
          </button>
        </div>
      ))}
      <hr />
      {cards.map((c) => {
        const title = c.title || "Untitled";
        const action = full === c.id ? "Restore" : "Maximize";
        return (
          <div key={c.id} className="widget-row">
            <label>
              <input
                type="checkbox"
                checked={!c.hidden}
                onChange={() => toggle(c.id)}
              />
              <Icon name={c.kind ?? "note"} />
              <span>
                {title}
                <small>
                  {catalog[c.kind ?? "note"][0]} ·{" "}
                  {c.hidden ? "Hidden" : "Visible"}
                  {live.has(c.id) && (
                    <b>
                      {" "}
                      · {live.get(c.id) === "running" ? "Live" : "Starting…"}
                    </b>
                  )}
                </small>
              </span>
            </label>
            <button
              className="tool lock"
              title={
                c.locked ? "Unlock position and size" : "Lock position and size"
              }
              aria-label={`${c.locked ? "Unlock" : "Lock"} ${title}`}
              aria-pressed={!!c.locked}
              onClick={() =>
                change({
                  cards: cards.map((card) =>
                    card === c ? { ...c, locked: !c.locked } : card,
                  ),
                })
              }
            >
              <Icon name={c.locked ? "lock" : "unlock"} />
            </button>
            {editing ? (
              <>
                <button
                  className="tool"
                  aria-label={`Duplicate ${title}`}
                  title="Duplicate"
                  onClick={() =>
                    change({
                      cards: [
                        ...cards,
                        {
                          ...c,
                          id: crypto.randomUUID(),
                          title: `${title.slice(0, 43)} copy`,
                          x: c.x + 24,
                          y: c.y + 24,
                          locked: false,
                        },
                      ],
                    })
                  }
                >
                  <Icon name="copy" />
                </button>
                <button
                  className="tool danger"
                  aria-label={`Remove ${title}`}
                  title="Remove widget"
                  onClick={() => setRemoving(c.id)}
                >
                  <Icon name="close" />
                </button>
              </>
            ) : (
              !isAction(c.kind) && (
                <button
                  className="tool"
                  aria-label={`${action} ${title}`}
                  title={action}
                  onClick={() => {
                    if (c.hidden) toggle(c.id);
                    maximize(full === c.id ? null : c.id);
                    close();
                  }}
                >
                  <Icon name={full === c.id ? "restore" : "max"} />
                </button>
              )
            )}
          </div>
        );
      })}
    </>
  );
}
