import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Pair = [string, string];
const presets: Pair[] = [
  ["Ctrl+Shift+F9", "Ctrl+Shift+F10"],
  ["Ctrl+Alt+F9", "Ctrl+Alt+F10"],
  ["Ctrl+Shift+F7", "Ctrl+Shift+F8"],
];

export function ShortcutSettings({ close }: { close: () => void }) {
  const [pair, setPair] = useState<Pair>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    invoke<Pair>("shortcut_keys").then(setPair, (e) => setError(String(e)));
  }, []);

  return (
    <form
      className="shortcut-settings"
      aria-label="Global shortcuts"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if (!saving) close();
        }
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!pair || saving) return;
        setSaving(true);
        try {
          await invoke("set_shortcuts", {
            toggle: pair[0].trim(),
            visibility: pair[1].trim(),
          });
          close();
        } catch (err) {
          setError(String(err));
          setSaving(false);
        }
      }}
    >
      <strong>Global shortcuts</strong>
      <span>Type a combination like Ctrl+Alt+K, or choose a preset.</span>
      {pair && (
        <>
          <select
            aria-label="Shortcut presets"
            value=""
            disabled={saving}
            onChange={(e) => {
              setPair(presets[Number(e.target.value)]);
              setError("");
            }}
          >
            <option value="" disabled>Choose a preset…</option>
            {presets.map((keys, i) => (
              <option key={i} value={i}>{keys.join(" / ")}{i === 0 && " (default)"}</option>
            ))}
          </select>
          {["Interact / Release", "Hide / Show"].map((label, i) => (
            <label key={label}>
              {label}
              <input
                autoFocus={i === 0}
                required
                disabled={saving}
                spellCheck={false}
                maxLength={64}
                value={pair[i]}
                onChange={(e) => {
                  const value = e.target.value;
                  setPair(i === 0 ? [value, pair[1]] : [pair[0], value]);
                  setError("");
                }}
              />
            </label>
          ))}
        </>
      )}
      {error && <span role="alert">{error}</span>}
      <div>
        <button type="button" disabled={saving} onClick={close}>Cancel</button>
        <button className="primary" disabled={!pair || saving}>Save</button>
      </div>
    </form>
  );
}
