import { useState, type CSSProperties } from "react";
import {
  channels,
  isAction,
  strengths,
  terminalDefaults,
  paletteKeys,
  type Palette,
  type AppearanceMode,
  type Card,
  type Space,
} from "./layout";

const defaults: Palette = {
  background: "#111c21",
  text: "#edf6f5",
  border: "#405156",
  accent: "#83ebc1",
};

export function paletteStyle(space: Space): CSSProperties | undefined {
  if (space.theme !== "Custom") return;
  const { background, text, border, accent } = space.palette ?? defaults;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const channel = parseInt(accent.slice(i, i + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return {
    "--panel": background,
    "--ink": text,
    "--line": border,
    "--accent": accent,
    "--on-accent":
      r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? "black" : "white",
    "--dim": "color-mix(in srgb, var(--ink) 80%, var(--panel))",
  } as CSSProperties;
}

export function PaletteSettings({
  palette = defaults,
  change,
}: {
  palette?: Palette;
  change: (patch: Partial<Space>) => void;
}) {
  return (
    <div className="palette">
      {paletteKeys.map((key) => (
        <label key={key}>
          <input
            type="color"
            aria-label={`Palette ${key}`}
            value={palette[key]}
            onChange={(e) =>
              change({ palette: { ...palette, [key]: e.target.value } })
            }
          />
          {key}
        </label>
      ))}
    </div>
  );
}

export function widgetStyle(card: Card, active: boolean): CSSProperties {
  const values = strengths(card, active ? "Interactive" : "Passive");
  return {
    "--surface":
      card.kind === "terminal"
        ? (card.terminal ?? terminalDefaults).background
        : card.kind === "interaction"
          ? "var(--accent)"
          : "var(--panel)",
    "--background-strength": `${values.background}%`,
    "--text-strength": values.text / 100,
    "--border-strength": `${values.border}%`,
    "--header-strength": values.header / 100,
  } as CSSProperties;
}

export function WidgetAppearance({
  cards,
  initial,
  change,
}: {
  cards: Card[];
  initial: string;
  change: (patch: Partial<Space>) => void;
}) {
  const [id, select] = useState(initial);
  const [mode, setMode] = useState<AppearanceMode>("Interactive");
  const card = cards.find((c) => c.id === id) ?? cards[0];
  if (!card) return null;
  const values = strengths(card, mode);
  return (
    <div className="appearance">
      <h3>Widget opacity</h3>
      <select
        aria-label="Appearance widget"
        value={card.id}
        onChange={(e) => select(e.target.value)}
      >
        {cards.map((c) => (
          <option key={c.id} value={c.id}>
            {c.title || "Untitled"}
          </option>
        ))}
      </select>
      <select
        aria-label="Appearance mode"
        value={mode}
        onChange={(e) => setMode(e.target.value as AppearanceMode)}
      >
        <option>Interactive</option>
        <option>Passive</option>
      </select>
      {channels.map((key) => {
        const label = key[0].toUpperCase() + key.slice(1);
        const frame = key === "header" || key === "border";
        const disabled = frame
          ? isAction(card.kind) || card.frame === "Borderless"
          : card.kind === "web";
        return (
          <label key={key}>
            {label}
            <input
              type="range"
              aria-label={label}
              disabled={disabled}
              value={values[key]}
              onChange={(e) => {
                const next = { ...values, [key]: e.target.valueAsNumber };
                const appearance = { ...card.appearance, [mode]: next };
                change({
                  cards: cards.map((c) =>
                    c === card ? { ...c, appearance } : c,
                  ),
                });
              }}
            />
            <span>{disabled ? "—" : `${values[key]}%`}</span>
          </label>
        );
      })}
      {card.kind === "web" && (
        <p>Native WebView2 pages cannot inherit background or text opacity.</p>
      )}
    </div>
  );
}
