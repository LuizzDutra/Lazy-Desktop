import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  shellNames,
  terminalDefaults,
  type TerminalSettings,
  type TerminalProfile,
} from "./layout";

export type PreferenceProps = {
  settings?: TerminalSettings;
  onSettings: (settings: TerminalSettings) => void;
  profiles: TerminalProfile[];
  onProfiles: (profiles: TerminalProfile[]) => void;
};

export function TerminalPreferences({
  settings: t = terminalDefaults,
  onSettings,
  profiles,
  onProfiles,
}: PreferenceProps) {
  const [shells, setShells] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [selected, select] = useState("");
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    void invoke<string[]>("term_shells")
      .then(setShells)
      .catch((e) => setError(String(e)));
  }, []);
  const patch = (delta: Partial<TerminalSettings>) =>
    onSettings({ ...t, ...delta });
  const profile = profiles.find((p) => p.name === selected);
  const name = draft.trim();
  const duplicate = profiles.some(
    (p) => p.name.toLowerCase() === name.toLowerCase(),
  );
  return (
    <div className="shell-settings">
      <div className="profile-tools">
        <select
          aria-label="Saved terminal profile"
          value={selected}
          onChange={(e) => {
            select(e.target.value);
            setConfirm(false);
          }}
        >
          <option value="">Saved profiles…</option>
          {profiles.map((p) => (
            <option key={p.name}>{p.name}</option>
          ))}
        </select>
        <button
          disabled={!profile}
          onClick={() => {
            if (profile) onSettings(profile.settings);
            setConfirm(false);
          }}
        >
          Apply
        </button>
        <button
          disabled={!profile}
          onClick={() => {
            if (!confirm) {
              setConfirm(true);
              return;
            }
            onProfiles(profiles.filter((p) => p !== profile));
            select("");
            setConfirm(false);
          }}
        >
          {confirm ? "Confirm delete" : "Delete"}
        </button>
        <input
          placeholder="New profile name"
          aria-label="New profile name"
          maxLength={48}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button
          disabled={!name || duplicate}
          onClick={() => {
            onProfiles([...profiles, { name, settings: t }]);
            select(name);
            setDraft("");
            setConfirm(false);
          }}
        >
          Save as
        </button>
        {duplicate && <span>Name already used</span>}
      </div>
      <small>
        Apply copies settings without launching. Review before Start shell.
        Paths and arguments are saved in plain text — don't enter secrets.
      </small>
      {error && <div role="alert">{error}</div>}
      <label>
        Shell · next start
        <select
          value={t.shell}
          onChange={(e) =>
            patch({ shell: e.target.value as TerminalSettings["shell"] })
          }
        >
          {Object.entries(shellNames).map(([key, label]) => {
            const available =
              key === "default" || key === "custom" || shells.includes(key);
            return (
              (available || key === t.shell) && (
                <option key={key} value={key} disabled={!available}>
                  {label}
                  {!available && " (unavailable)"}
                </option>
              )
            );
          })}
        </select>
      </label>
      {t.shell === "custom" && (
        <label>
          Executable
          <input
            spellCheck={false}
            placeholder="Absolute path, no arguments"
            value={t.executable}
            onChange={(e) => patch({ executable: e.target.value })}
          />
        </label>
      )}
      <label>
        Working directory · next start
        <input
          spellCheck={false}
          placeholder={
            t.shell === "wsl"
              ? "Linux path (default: ~)"
              : "Absolute path (default: home)"
          }
          value={t.directory}
          onChange={(e) => patch({ directory: e.target.value })}
        />
      </label>
      <label>
        Arguments · one per line
        <textarea
          rows={2}
          spellCheck={false}
          value={t.args}
          onChange={(e) => patch({ args: e.target.value })}
        />
      </label>
      <label>
        Font family
        <input
          value={t.fontFamily}
          placeholder={terminalDefaults.fontFamily}
          onChange={(e) => patch({ fontFamily: e.target.value })}
        />
      </label>
      <label>
        Base font · {t.fontSize} px
        <input
          type="range"
          min={8}
          max={32}
          value={t.fontSize}
          onChange={(e) => patch({ fontSize: e.target.valueAsNumber })}
        />
      </label>
      <label>
        Scrollback · lines
        <input
          key={t.scrollback}
          type="number"
          min={0}
          max={100000}
          defaultValue={t.scrollback}
          onBlur={(e) => {
            // Don't truncate history while the user is still typing a larger limit.
            if (e.target.value && e.target.validity.valid)
              patch({ scrollback: e.target.valueAsNumber });
            else e.target.value = String(t.scrollback);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      </label>
      <label>
        Cursor shape
        <select
          value={t.cursorStyle}
          onChange={(e) =>
            patch({
              cursorStyle: e.target.value as TerminalSettings["cursorStyle"],
            })
          }
        >
          <option value="block">Block</option>
          <option value="bar">Bar</option>
          <option value="underline">Underline</option>
        </select>
      </label>
      <div className="terminal-colors">
        {(["foreground", "background", "cursor"] as const).map((key) => (
          <label key={key}>
            {key}
            <input
              type="color"
              value={t[key]}
              onChange={(e) => patch({ [key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <div>
        {(
          [
            ["cursorBlink", "Blink cursor"],
            ["copyOnSelection", "Copy on selection"],
            ["rightClickPaste", "Right-click paste"],
          ] as const
        ).map(([key, label]) => (
          <label className="terminal-check" key={key}>
            <input
              type="checkbox"
              checked={t[key]}
              onChange={(e) => patch({ [key]: e.target.checked })}
            />
            {label}
          </label>
        ))}
      </div>
    </div>
  );
}
