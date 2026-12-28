export type Point = { x: number; y: number };
export function toolbarPosition(
  point: Point | null,
  w: number,
  h: number,
  width: number,
  height: number,
): Point {
  return {
    x: Math.max(8, Math.min(point?.x ?? (width - w) / 2, width - w - 8)),
    y: Math.max(8, Math.min(point?.y ?? 12, height - h - 8)),
  };
}
export type Rect = { x: number; y: number; w: number; h: number };
export type View = { x: number; y: number; z: number };
export const origin = { x: 0, y: 0, z: 1 };
export const themes = [
  "Lagoon",
  "Ember",
  "Iris",
  "Obsidian",
  "Graphite",
  "High Contrast",
  "Custom",
] as const;
export const paletteKeys = ["background", "text", "border", "accent"] as const;
export type Palette = Record<(typeof paletteKeys)[number], string>;
export const kinds = [
  "note",
  "markdown",
  "web",
  "clock",
  "terminal",
  "interaction",
  "hide",
] as const;
export type Kind = (typeof kinds)[number];
export const frames = ["Standard", "Compact", "Borderless"] as const;
export const shellNames = {
  default: "Default shell",
  powershell: "Windows PowerShell",
  cmd: "Command Prompt",
  wsl: "WSL",
  custom: "Custom executable",
};
export type TerminalSettings = {
  shell: keyof typeof shellNames;
  executable: string;
  directory: string;
  fontSize: number;
  args: string;
  fontFamily: string;
  scrollback: number;
  foreground: string;
  background: string;
  cursor: string;
  cursorStyle: "block" | "underline" | "bar";
  cursorBlink: boolean;
  copyOnSelection: boolean;
  rightClickPaste: boolean;
};
export const terminalDefaults: TerminalSettings = {
  shell: "default",
  executable: "",
  directory: "",
  fontSize: 14,
  args: "",
  fontFamily: "Consolas, monospace",
  scrollback: 3000,
  foreground: "#e1edf6",
  background: "#10161d",
  cursor: "#8ce9ca",
  cursorStyle: "block",
  cursorBlink: false,
  copyOnSelection: false,
  rightClickPaste: false,
};
export type TerminalProfile = { name: string; settings: TerminalSettings };
export type SessionState = {
  status: "starting" | "running" | "ended";
  unread: boolean;
};
export function sessionLabel({ status, unread }: SessionState) {
  const label = { starting: "Starting…", running: "Live", ended: "Ended" }[
    status
  ];
  return unread ? `${label} · Unread` : label;
}
export function sessionSummary(
  space: Space,
  sessions: ReadonlyMap<string, SessionState>,
) {
  const states = space.cards.flatMap((c) => sessions.get(c.id) ?? []);
  return (["running", "starting", "ended", "unread"] as const)
    .flatMap((key) => {
      const count = states.filter((s) =>
        key === "unread" ? s.unread : s.status === key,
      ).length;
      return count ? [`${count} ${key === "running" ? "live" : key}`] : [];
    })
    .join(" · ");
}
export function terminalArgs(args: string) {
  return args.split(/\r?\n/).filter((line) => line.length > 0);
}
function upgradeTerminal(card: Card) {
  const t = card.terminal;
  if (t === undefined) return true;
  if (!t || typeof t !== "object") return false;
  // Early 3.5.3 layouts only stored launch paths and the base font size.
  if (t.args !== undefined) return validTerminal(t);
  if (
    !["shell", "executable", "directory", "fontSize"].every((key) => key in t)
  )
    return false;
  card.terminal = { ...terminalDefaults, ...t };
  return validTerminal(card.terminal);
}
function validTerminal(t: TerminalSettings) {
  return (
    t &&
    Object.keys(shellNames).includes(t.shell) &&
    typeof t.executable === "string" &&
    typeof t.directory === "string" &&
    Number.isInteger(t.fontSize) &&
    t.fontSize >= 8 &&
    t.fontSize <= 32 &&
    typeof t.args === "string" &&
    !t.args.includes("\0") &&
    typeof t.fontFamily === "string" &&
    Number.isInteger(t.scrollback) &&
    t.scrollback >= 0 &&
    t.scrollback <= 100000 &&
    [t.foreground, t.background, t.cursor].every(
      (c) => typeof c === "string" && /^#[a-f0-9]{6}$/i.test(c),
    ) &&
    ["block", "underline", "bar"].includes(t.cursorStyle) &&
    [t.cursorBlink, t.copyOnSelection, t.rightClickPaste].every(
      (b) => typeof b === "boolean",
    )
  );
}
export const channels = ["background", "text", "border", "header"] as const;
export type Strengths = Record<(typeof channels)[number], number>;
export type AppearanceMode = "Interactive" | "Passive";

export function strengths(card: Card, mode: AppearanceMode): Strengths {
  return (
    card.appearance?.[mode] ?? {
      background: card.opacity,
      text: 100,
      border: 100,
      header: 100,
    }
  );
}

function validStrengths(values?: Strengths) {
  return (
    values === undefined ||
    channels.every(
      (key) =>
        Number.isFinite(values?.[key]) &&
        values[key] >= 0 &&
        values[key] <= 100,
    )
  );
}

export type Card = Rect & {
  appearance?: Partial<Record<AppearanceMode, Strengths>>;
  terminal?: TerminalSettings;
  frame?: (typeof frames)[number];
  kind?: Kind;
  hidden?: boolean;
  locked?: boolean;
  id: string;
  title: string;
  text: string;
  trackedFile?: string;
  opacity: number;
};
export type Selection = { name: string; ids: string[] };
export type Space = {
  groups?: Selection[];
  presets?: Selection[];
  id: string;
  name: string;
  theme: (typeof themes)[number];
  motion?: boolean;
  palette?: Palette;
  view: View;
  cards: Card[];
};
export type Layout = {
  version: 1;
  active: string;
  spaces: Space[];
  profiles?: TerminalProfile[];
};
function validProfiles(profiles: TerminalProfile[]) {
  const names = new Set<string>();
  return (
    Array.isArray(profiles) &&
    profiles.every((p) => {
      if (
        !p ||
        typeof p.name !== "string" ||
        !p.name.trim() ||
        p.name.length > 48 ||
        !validTerminal(p.settings)
      )
        return false;
      const key = p.name.trim().toLowerCase();
      if (names.has(key)) return false;
      names.add(key);
      return true;
    })
  );
}
export function webUrl(input: string): string | null {
  const value = input.trim();
  try {
    const url = new URL(
      /^[a-z][\w+.-]*:/i.test(value) ? value : `https://${value}`,
    );
    if (url.protocol === "file:") {
      return /^file:\/\/\//i.test(value) && !url.host && /^\/[a-z]:\//i.test(url.pathname)
        ? url.href
        : null;
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !url.hostname.replace(/\.$/, "").includes(".") ||
      /^\d+(\.\d+){3}$/.test(url.hostname) ||
      url.hostname.includes(":") ||
      /(^|\.)localhost\.?$/.test(url.hostname)
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}
export function note(x: number, y: number, n: number): Card {
  return {
    id: crypto.randomUUID(),
    x,
    y,
    w: 336,
    h: 220,
    title: `Note ${n}`,
    text: "",
    opacity: 94,
  };
}
export function createSpace(name: string): Space {
  return {
    id: crypto.randomUUID(),
    name,
    theme: "Lagoon",
    view: origin,
    cards: [note(36, 102, 1)],
  };
}
export function duplicateSpace(space: Space, spaces: Space[]): Space {
  const used = new Set(spaces.map((s) => s.name.trim().toLowerCase()));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? " copy" : ` copy ${n}`;
    const name = space.name.slice(0, 32 - suffix.length) + suffix;
    if (!used.has(name.toLowerCase())) {
      const ids = new Map(space.cards.map((c) => [c.id, crypto.randomUUID()]));
      const remap = (items: Selection[]) =>
        items.map((item) => ({
          name: item.name,
          ids: item.ids.map((id) => ids.get(id)!),
        }));
      return {
        ...(space.groups && { groups: remap(space.groups) }),
        ...(space.presets && { presets: remap(space.presets) }),
        theme: space.theme,
        ...(space.palette && { palette: { ...space.palette } }),
        ...(space.motion !== undefined && { motion: space.motion }),
        id: crypto.randomUUID(),
        name,
        view: { ...space.view },
        cards: space.cards.map((c) => ({
          ...structuredClone(c),
          id: ids.get(c.id)!,
        })),
      };
    }
  }
}

export function deleteWorkspace(doc: Layout, id: string): Layout {
  if (doc.active !== id || doc.spaces.length <= 1) return doc;
  const index = doc.spaces.findIndex((space) => space.id === id);
  if (index < 0) return doc;
  const spaces = doc.spaces.filter((space) => space.id !== id);
  return { ...doc, spaces, active: (spaces[index] ?? spaces[index - 1]).id };
}

function validSelections(items: Selection[] | undefined, cards: Card[]) {
  if (items === undefined) return true;
  const ids = new Set(cards.map((c) => c.id));
  const names = new Set<string>();
  return (
    Array.isArray(items) &&
    items.every((item) => {
      if (
        typeof item?.name !== "string" ||
        !item.name.trim() ||
        names.has(item.name.toLowerCase())
      )
        return false;
      names.add(item.name.toLowerCase());
      return (
        Array.isArray(item.ids) &&
        item.ids.every((id) => ids.has(id)) &&
        new Set(item.ids).size === item.ids.length
      );
    })
  );
}

export function visibility(
  cards: Card[],
  ids: string[],
  action: "show" | "hide" | "only",
) {
  const selected = new Set(ids);
  return cards.map((c) => {
    if (action !== "only" && !selected.has(c.id)) return c;
    const hidden = action === "hide" || !selected.has(c.id);
    return hidden === !!c.hidden ? c : { ...c, hidden };
  });
}

export function withoutCard(space: Space, id: string) {
  const prune = (items: Selection[]) =>
    items.map((item) => ({
      ...item,
      ids: item.ids.filter((member) => member !== id),
    }));
  return {
    cards: space.cards.filter((c) => c.id !== id),
    groups: prune(space.groups ?? []),
    presets: prune(space.presets ?? []),
  };
}

export function decode(raw: string): Layout {
  const doc: Layout = JSON.parse(raw);
  const ids = new Set<string>();
  const unique = (id: string) =>
    typeof id === "string" && id.length > 0 && !ids.has(id) && !!ids.add(id);
  const valid = (c: Card) =>
    unique(c.id) &&
    upgradeTerminal(c) &&
    (c.appearance === undefined ||
      (c.appearance &&
        typeof c.appearance === "object" &&
        !Array.isArray(c.appearance) &&
        validStrengths(c.appearance.Interactive) &&
        validStrengths(c.appearance.Passive))) &&
    (c.locked === undefined || typeof c.locked === "boolean") &&
    (c.hidden === undefined || typeof c.hidden === "boolean") &&
    (c.kind === undefined || kinds.includes(c.kind)) &&
    (c.frame === undefined || frames.includes(c.frame)) &&
    typeof c.title === "string" &&
    typeof c.text === "string" &&
    (c.trackedFile === undefined ||
      (c.kind === "markdown" &&
        typeof c.trackedFile === "string" &&
        c.trackedFile.length > 0)) &&
    [c.x, c.y, c.w, c.h, c.opacity].every(Number.isFinite) &&
    c.w >= minimum(c.kind).w &&
    c.h >= minimum(c.kind).h &&
    c.opacity >= 25 &&
    c.opacity <= 100;
  if (
    doc.version !== 1 ||
    (doc.profiles !== undefined && !validProfiles(doc.profiles)) ||
    !Array.isArray(doc.spaces) ||
    !doc.spaces.some((s) => s.id === doc.active) ||
    !doc.spaces.every(
      (s) =>
        unique(s.id) &&
        typeof s.name === "string" &&
        s.name.trim() &&
        themes.includes(s.theme) &&
        (s.palette === undefined ||
          paletteKeys.every((key) => {
            const value = s.palette?.[key];
            return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
          })) &&
        (s.motion === undefined || typeof s.motion === "boolean") &&
        [s.view.x, s.view.y, s.view.z].every(Number.isFinite) &&
        s.view.z > 0 &&
        Array.isArray(s.cards) &&
        s.cards.every(valid) &&
        validSelections(s.groups, s.cards) &&
        validSelections(s.presets, s.cards),
    )
  ) {
    throw new Error(
      "Unsupported workspace data. The original has not been overwritten.",
    );
  }
  return doc;
}
export function fit(cards: Rect[], width: number, height: number): View {
  if (!cards.length) return origin;
  const left = Math.min(...cards.map((c) => c.x));
  const top = Math.min(...cards.map((c) => c.y));
  const w = Math.max(...cards.map((c) => c.x + c.w)) - left;
  const h = Math.max(...cards.map((c) => c.y + c.h)) - top;
  const z = Math.min(
    1,
    Math.max(1, width - 48) / w,
    Math.max(1, height - 140) / h,
  );
  return {
    x: (width - w * z) / 2 - left * z,
    y: 80 + (height - 140 - h * z) / 2 - top * z,
    z,
  };
}

export function zoom(view: View, x: number, y: number, target: number): View {
  const z = Math.min(2, Math.max(0.15, target));
  return {
    x: x - ((x - view.x) * z) / view.z,
    y: y - ((y - view.y) * z) / view.z,
    z,
  };
}
export function terminalViewport(z: number, base = terminalDefaults.fontSize) {
  // xterm hit-tests in untransformed CSS pixels, so scale the grid, not its pixels.
  return { scale: 1 / z, size: `${100 * z}%`, fontSize: base * z };
}

export type DragSource = "canvas" | "header" | "resize" | "grip" | "action";
export function canDrag(mode: string, source: DragSource, card?: Card) {
  if (card?.locked) return false;
  return (
    mode === "Editing" ||
    (mode === "Interactive" &&
      (source === "grip" ||
        source === "action" ||
        (source === "resize" &&
          !!card &&
          !isAction(card.kind) &&
          (card.frame ?? "Standard") === "Standard")))
  );
}

export function cardVisible(card: Card, mode: string) {
  return mode !== "Hidden" && (mode === "Editing" || !card.hidden);
}

export const isAction = (kind?: Kind) =>
  kind === "interaction" || kind === "hide";
export const minimum = (kind?: Kind) =>
  isAction(kind) ? { w: 76, h: 32 } : { w: 240, h: 150 };

// Only exposed pieces of a button can intercept clicks while the canvas is passive.
export function targets(
  cards: (Rect & { kind?: Kind })[],
  width: number,
  height: number,
) {
  const result: [number, number, number, number, boolean][] = [];
  for (const [index, c] of cards.entries()) {
    if (!isAction(c.kind)) continue;
    let pieces = [
      [
        Math.max(c.x, 0),
        Math.max(c.y, 0),
        Math.min(width, c.x + c.w),
        Math.min(height, c.y + c.h),
      ],
    ];
    for (const cover of cards.slice(index + 1)) {
      pieces = pieces.flatMap(([l, t, r, b]) => {
        const x = Math.max(l, cover.x),
          y = Math.max(t, cover.y),
          end = Math.min(r, cover.x + cover.w),
          bottom = Math.min(b, cover.y + cover.h);
        if (end <= x || bottom <= y) return [[l, t, r, b]];
        return [
          [l, t, r, y],
          [l, bottom, r, b],
          [l, y, x, bottom],
          [end, y, r, bottom],
        ].filter(([a, b, c, d]) => c > a && d > b);
      });
    }
    for (const [l, t, r, b] of pieces)
      if (r > l && b > t) result.push([l, t, r - l, b - t, c.kind === "hide"]);
  }
  return result;
}
