import test from "node:test";
import assert from "node:assert/strict";
import * as layout from "../src/layout.ts";
import { snap } from "../src/geometry.ts";
import { browserSession } from "../src/browserSession.ts";
import { emptyHistory, record, travel } from "../src/history.ts";

test("presets change only visibility; group toggles leave nonmembers alone", () => {
  const cards = [
    layout.note(30, 20, 1),
    { ...layout.note(40, 55, 2), kind: "terminal", locked: true, hidden: true },
    layout.note(-5, 2, 3),
  ];
  const trading = layout.visibility(cards, [cards[1].id], "only");
  assert.deepEqual(
    trading,
    cards.map((c, i) => ({ ...c, hidden: i !== 1 })),
  );
  const group = layout.visibility(trading, [cards[0].id], "show");
  assert.equal(group[1], trading[1]);
  assert.equal(group[2], trading[2]);
  assert.deepEqual(layout.visibility(group, [cards[0].id], "hide"), trading);
  assert.deepEqual(
    layout.visibility(group, [], "only").map((c) => c.hidden),
    [true, true, true],
  );
});

test("workspace copies retain validated appearance preferences", () => {
  const space = layout.createSpace("Guide");
  space.theme = "Custom";
  space.palette = {
    background: "#000000",
    text: "#ffffff",
    border: "#666666",
    accent: "#ff9900",
  };
  space.motion = false;
  const card = space.cards[0];
  card.appearance = {
    Passive: { background: 0, text: 100, header: 0, border: 40 },
  };
  const copy = layout.duplicateSpace(space, [space]);
  const read = () =>
    layout.decode(
      JSON.stringify({ version: 1, active: copy.id, spaces: [copy] }),
    );
  assert.deepEqual(read().spaces[0].palette, space.palette);
  assert.equal(copy.motion, false);
  copy.palette.text = "url(invalid)";
  assert.throws(read);
  assert.equal(space.palette.text, "#ffffff");
  copy.palette.text = "#ffffff";
  copy.cards[0].appearance.Passive.text = 101;
  assert.throws(read);
  assert.equal(card.appearance.Passive.text, 100);
});

test("selection membership is local, remapped on workspace copy and pruned on removal", () => {
  const space = layout.createSpace("Game");
  const id = space.cards[0].id;
  space.groups = [{ name: "Tools", ids: [id] }];
  space.presets = [{ name: "Mapping", ids: [id] }];
  const copy = layout.duplicateSpace(space, [space]);
  for (const key of ["groups", "presets"]) {
    assert.deepEqual(copy[key][0].ids, [copy.cards[0].id]);
    assert.deepEqual(layout.withoutCard(space, id)[key][0].ids, []);
  }
  const doc = { version: 1, active: space.id, spaces: [space, copy] };
  assert.deepEqual(layout.decode(JSON.stringify(doc)), doc);
  copy.groups[0].ids = [id];
  assert.throws(() => layout.decode(JSON.stringify(doc)));
  doc.spaces = [space];
  space.groups.push({ name: "tools", ids: [] });
  assert.throws(() => layout.decode(JSON.stringify(doc)));
});

test("snap uses screen tolerance, canvas gaps, and resize minimums; locks prevent geometry gestures", () => {
  const view = { x: 10, y: 30, z: 2 };
  const rect = { x: 313, y: 98, w: 240, h: 150 };
  const n = { x: 50, y: 100, w: 250, h: 200 };
  const min = layout.minimum();
  assert.deepEqual(snap(rect, [n], view, 1600, 900, false, min), {
    rect: { ...rect, x: 312, y: 100 },
    guides: { x: 634, y: 230 },
  });
  assert.equal(
    snap({ ...rect, x: 316 }, [n], view, 1600, 900, false, min).rect.x,
    316,
  );
  assert.equal(
    snap({ ...rect, x: -3 }, [], view, 1600, 900, false, min).rect.x,
    -5,
  );
  assert.equal(
    snap({ ...rect, x: 50, w: 248 }, [n], view, 1600, 900, true, min).rect.w,
    250,
  );
  assert.equal(
    snap({ ...rect, x: 50 }, [{ ...n, w: 238 }], view, 1600, 900, true, min)
      .rect.w,
    240,
  );
  for (const source of ["header", "resize", "grip", "action"])
    for (const mode of ["Interactive", "Editing"])
      assert.equal(layout.canDrag(mode, source, { locked: true }), false);
});

test("a gesture is one undo step, preserving latest text, camera and stacking through redo", () => {
  const space = layout.createSpace("Play");
  const [a] = space.cards,
    b = layout.note(1, 1, 2);
  space.cards.push(b);
  const gesture = {};
  const history = record(emptyHistory, space, gesture);
  const moved = {
    ...space,
    view: { x: 30, y: 50, z: 1.2 },
    cards: [b, { ...a, x: 400, text: "recent" }],
  };
  assert.equal(record(history, moved, gesture), history);
  const undo = travel(history, "undo", moved, new Set());
  assert.deepEqual(undo.space.cards, [{ ...a, text: "recent" }, b]);
  assert.deepEqual(undo.space.view, space.view);
  assert.equal(undo.history.undo.length, 0);
  const redo = travel(undo.history, "redo", undo.space, new Set());
  assert.deepEqual(redo.space.cards, moved.cards);
  assert.deepEqual(redo.space.view, moved.view);
  assert.equal(record(undo.history, undo.space).redo.length, 0);
});

test("undo cannot discard a live shell; stopped terminal cards can be restored", () => {
  const space = layout.createSpace("Play");
  const terminal = { ...layout.note(1, 1, 2), kind: "terminal" };
  const added = { ...space, cards: [...space.cards, terminal] };
  const history = record(emptyHistory, space);
  assert.equal(
    travel(history, "undo", added, new Set([terminal.id])),
    undefined,
  );
  const undo = travel(history, "undo", added, new Set());
  assert.deepEqual(
    travel(undo.history, "redo", undo.space, new Set()).space.cards,
    added.cards,
  );
});

test("versioned workspace survives a round trip; invalid layouts are refused", () => {
  const space = layout.createSpace("Gaming");
  const doc = { version: 1, active: space.id, spaces: [space] };
  assert.deepEqual(layout.decode(JSON.stringify(doc)), doc);
  for (const bad of [
    { version: 2 },
    { active: "missing" },
    { spaces: [] },
    { spaces: [space, space] },
    { spaces: [{ ...space, view: { x: 0, y: 0, z: 0 } }] },
  ]) {
    assert.throws(() => layout.decode(JSON.stringify({ ...doc, ...bad })));
  }
});

test("terminal preferences survive reload and layout undo without changing other widgets", () => {
  const space = layout.createSpace("Work");
  const card = { ...layout.note(1, 1, 2), kind: "terminal" };
  space.cards.push(card);
  const history = record(emptyHistory, space);
  const terminal = {
    ...layout.terminalDefaults,
    shell: "custom",
    executable: "/bin/sh",
    directory: "/tmp",
    fontSize: 18,
  };
  const updated = {
    ...space,
    cards: [space.cards[0], { ...card, x: 99, terminal }],
  };
  const restored = travel(history, "undo", updated, new Set()).space;
  assert.deepEqual(restored.cards[1], { ...card, terminal });
  assert.equal(restored.cards[0].terminal, undefined);
  const decode = () =>
    layout.decode(
      JSON.stringify({ version: 1, active: space.id, spaces: [restored] }),
    );
  assert.deepEqual(decode().spaces[0].cards[1].terminal, terminal);
  for (const invalid of [
    { shell: "unknown" },
    { directory: 42 },
    { fontSize: 0 },
    { fontSize: 33 },
  ]) {
    restored.cards[1].terminal = { ...terminal, ...invalid };
    assert.throws(decode);
  }
});

test("profile settings are validated and arguments stay literal across reload", () => {
  const space = layout.createSpace("Work");
  const settings = {
    ...layout.terminalDefaults,
    args: "--dir\r\nmy project\n\na&b",
    cursorStyle: "bar",
    scrollback: 12000,
  };
  const profiles = [{ name: "Project", settings }];
  const doc = { version: 1, active: space.id, spaces: [space], profiles };
  const load = () => layout.decode(JSON.stringify(doc));
  assert.deepEqual(load().profiles, profiles);
  assert.deepEqual(layout.terminalArgs(settings.args), [
    "--dir",
    "my project",
    "a&b",
  ]);
  for (const bad of [
    { args: [1] },
    { args: "\0" },
    { cursorStyle: "random" },
    { background: "bad" },
    { scrollback: 100001 },
    { rightClickPaste: 1 },
  ]) {
    profiles[0].settings = { ...settings, ...bad };
    assert.throws(load);
  }
  profiles[0].settings = settings;
  profiles.push({ name: "project", settings });
  assert.throws(load);
});

test("legacy terminals get safe defaults and only runtime state contributes to activity", () => {
  const space = layout.createSpace("Work");
  const legacy = {
    shell: "default",
    executable: "",
    directory: "",
    fontSize: 18,
  };
  const card = {
    ...layout.note(1, 1, 1),
    kind: "terminal",
    terminal: legacy,
    hidden: true,
  };
  space.cards = [card];
  const restored = layout.decode(
    JSON.stringify({ version: 1, active: space.id, spaces: [space] }),
  ).spaces[0];
  assert.deepEqual(restored.cards[0].terminal, {
    ...layout.terminalDefaults,
    ...legacy,
  });
  const sessions = new Map([[card.id, { status: "ended", unread: true }]]);
  assert.equal(layout.sessionSummary(restored, sessions), "1 ended · 1 unread");
  const copy = layout.duplicateSpace(restored, [restored]);
  assert.deepEqual(copy.cards[0].terminal, restored.cards[0].terminal);
  assert.equal(layout.sessionSummary(copy, sessions), "");
});

test("terminal cells and mouse distances use the same pixels at workspace zoom", () => {
  for (const z of [0.15, 0.75, 0.9, 1, 1.1, 2]) {
    const { scale, size, fontSize } = layout.terminalViewport(z);
    assert.equal(z * scale, 1);
    assert.equal(size, `${100 * z}%`);
    assert.equal(fontSize, 14 * z);
    assert.equal(layout.terminalViewport(z, 18).fontSize, 18 * z);
  }
});

test("hidden widgets survive reload and only appear in Edit", () => {
  const space = layout.createSpace("Main");
  const card = layout.note(10, 20, 1);
  space.cards = [card];
  const load = () =>
    layout.decode(
      JSON.stringify({ version: 1, active: space.id, spaces: [space] }),
    );
  card.hidden = "false";
  assert.throws(load);
  card.hidden = true;
  const saved = load().spaces[0].cards[0];
  assert.deepEqual(saved, card);
  assert.equal(layout.cardVisible(saved, "Editing"), true);
  for (const mode of ["Interactive", "Passive"]) {
    assert.equal(layout.cardVisible(saved, mode), false);
    assert.equal(layout.cardVisible({ ...saved, hidden: false }, mode), true);
    assert.equal(layout.cardVisible({}, mode), true);
  }
});

test("frames round-trip without changing legacy layouts", () => {
  const s = layout.createSpace("Main");
  const load = () =>
    layout.decode(JSON.stringify({ version: 1, active: s.id, spaces: [s] }));
  for (const frame of ["Standard", "Compact", "Borderless"]) {
    s.cards[0].frame = frame;
    assert.equal(load().spaces[0].cards[0].frame, frame);
  }
  s.cards[0].frame = "Window";
  assert.throws(load);
});

test("only Standard content widgets can resize outside Edit", () => {
  for (const kind of [undefined, ...layout.kinds]) {
    for (const frame of [undefined, "Standard", "Compact", "Borderless"]) {
      const card = { ...layout.note(0, 0, 1), kind, frame };
      const standard =
        !["hide", "interaction"].includes(kind) &&
        (!frame || frame === "Standard");
      assert.equal(layout.canDrag("Interactive", "resize", card), standard);
      assert.equal(layout.canDrag("Editing", "resize", card), true);
      assert.equal(layout.canDrag("Passive", "resize", card), false);
      assert.equal(layout.canDrag("Hidden", "resize", card), false);
    }
  }
});

test("duplicating a workspace keeps content and frame preferences but not session IDs", () => {
  const s = layout.createSpace("PoE 2");
  s.cards[0].frame = "Compact";
  s.cards[0].kind = "terminal";
  const copy = layout.duplicateSpace(s, [s]);
  assert.notEqual(copy.id, s.id);
  assert.notEqual(copy.cards[0].id, s.cards[0].id);
  assert.equal(copy.cards[0].frame, "Compact");
  assert.equal(copy.name, "PoE 2 copy");
  assert.equal(layout.duplicateSpace(s, [s, copy]).name, "PoE 2 copy 2");
  assert.doesNotThrow(() =>
    layout.decode(
      JSON.stringify({ version: 1, active: copy.id, spaces: [s, copy] }),
    ),
  );
});

test("Interactive allows grips and whole action buttons; Edit keeps all gestures", () => {
  for (const source of ["grip", "action", "header", "resize", "canvas"]) {
    assert.equal(
      layout.canDrag("Interactive", source),
      ["grip", "action"].includes(source),
    );
    assert.equal(layout.canDrag("Editing", source), true);
    assert.equal(layout.canDrag("Passive", source), false);
    assert.equal(layout.canDrag("Hidden", source), false);
  }
});

test("deleting the active workspace selects a neighbor and preserves the other layouts", () => {
  const spaces = ["One", "Two", "Three"].map(layout.createSpace);
  const [one, two, three] = spaces;
  const doc = { version: 1, spaces, active: two.id };
  const next = layout.deleteWorkspace(doc, two.id);
  assert.deepEqual(next.spaces, [one, three]);
  assert.equal(next.active, three.id);
  assert.deepEqual(layout.decode(JSON.stringify(next)), next);
  const last = layout.deleteWorkspace(next, three.id);
  assert.equal(last.active, one.id);
  assert.equal(layout.deleteWorkspace(last, one.id), last);
  assert.equal(layout.deleteWorkspace(doc, one.id), doc);
  assert.equal(layout.deleteWorkspace(doc, "missing"), doc);
  assert.equal(doc.spaces.length, 3);
});

test("fit keeps negative and far-away cards inside the work area, below controls", () => {
  const cards = [
    { x: -860, y: -250, w: 300, h: 220 },
    { x: 980, y: 720, w: 380, h: 240 },
  ];
  const { x, y, z } = layout.fit(cards, 800, 600);
  for (const c of cards) {
    assert.ok(x + c.x * z >= 0 && y + c.y * z >= 70);
    assert.ok(x + (c.x + c.w) * z <= 800 && y + (c.y + c.h) * z <= 600);
  }
});
test("legacy notes load and new widget types are validated", () => {
  const s = layout.createSpace("Main");
  const doc = { version: 1, active: s.id, spaces: [s] };
  const read = () => layout.decode(JSON.stringify(doc));
  delete s.cards[0].kind;
  assert.equal(read().spaces[0].cards[0].text, "");
  for (const kind of ["markdown", "clock", "terminal", "web"]) {
    s.cards[0].kind = kind;
    assert.equal(read().spaces[0].cards[0].kind, kind);
  }
  s.cards[0].kind = "unsupported";
  assert.throws(read);
});
function browser(url = "https://example.org/") {
  const sent = [];
  const page = browserSession(url, (placement) => sent.push(placement));
  const show = () => page.place(1.25, [[0, 0, 640, 480]]);
  const hide = () => page.place(1.25, []);
  return { page, show, hide, sent };
}

test("browser restores the last confirmed URL and zoom on demand", () => {
  for (const url of ["https://example.org/skills", "file:///C:/wiki.html"]) {
    const { page, show, hide, sent } = browser();
    hide();
    assert.deepEqual(sent, []);
    show();
    page.confirm(url);
    page.close();
    hide();
    assert.equal(sent.at(-1), null);
    show();
    assert.deepEqual(sent.at(-1), [url, 0, 1.25, [[0, 0, 640, 480]]]);
  }
});

test("visible browser stays loaded without input", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { page, show, sent } = browser();
  show();
  page.confirm("https://example.org/skills");
  t.mock.timers.tick(900_000);
  show();
  assert.equal(sent.length, 1);
});

test("hidden browser retains its live page before the deadline", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { show, hide, sent } = browser();
  show();
  hide();
  t.mock.timers.tick(599_999);
  assert.deepEqual(sent.at(-1), ["https://example.org/", 0, 1.25, []]);
});

test("returning cancels expiry and the next absence gets ten minutes", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { show, hide, sent } = browser();
  show();
  hide();
  t.mock.timers.tick(540_000);
  hide();
  show();
  hide();
  t.mock.timers.tick(599_999);
  assert.ok(!sent.includes(null));
  t.mock.timers.tick(1);
  assert.equal(sent.at(-1), null);
});

test("only the expired browser closes despite repeated hidden updates", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const wiki = browser();
  const other = browser("file:///C:/guide.html");
  wiki.show();
  other.show();
  wiki.page.confirm("https://example.org/skills");
  wiki.hide();
  t.mock.timers.tick(300_000);
  wiki.page.place(1.5, []);
  t.mock.timers.tick(300_000);
  assert.equal(wiki.sent.at(-1), null);
  wiki.hide();
  assert.equal(wiki.sent.at(-1), null);
  wiki.show();
  t.mock.timers.tick(600_000);
  assert.equal(wiki.sent.at(-1)[0], "https://example.org/skills");
  assert.equal(other.sent.length, 1);
});

test("web cards accept public HTTPS references and local file URLs", () => {
  assert.equal(
    layout.webUrl(" file:///C:/My Docs/index.html?q=1#intro "),
    "file:///C:/My%20Docs/index.html?q=1#intro",
  );
  assert.equal(
    layout.webUrl(" docs.python.org/3/ "),
    "https://docs.python.org/3/",
  );
  assert.equal(
    layout.webUrl("https://example.org/a?q=1#b"),
    "https://example.org/a?q=1#b",
  );
  for (const url of [
    "",
    "not a url",
    "javascript:alert(1)",
    "data:text/html,x",
    "file:///x",
    "file://server/share/index.html",
    "file:////server/share/index.html",
    "file:relative.html",
    "http://example.org",
    "https://user:pw@example.org",
    "https://tauri.localhost/",
    "https://localhost",
    "https://127.0.0.1/",
    "https://[::1]",
    "https://intranet/",
  ]) {
    assert.equal(layout.webUrl(url), null);
  }
});
test("toolbar stays reachable after dragging, expanding, and changing displays", () => {
  const place = (point, w = 320) =>
    layout.toolbarPosition(point, w, 50, 800, 600);
  assert.deepEqual(place(null), { x: 240, y: 12 });
  assert.deepEqual(place({ x: 200, y: 300 }), { x: 200, y: 300 });
  assert.deepEqual(place({ x: 900, y: 900 }), { x: 472, y: 542 });
  assert.deepEqual(place({ x: -45, y: -20 }), { x: 8, y: 8 });
  assert.deepEqual(place({ x: 472, y: 200 }, 700), { x: 92, y: 200 });
});
test("restart keeps the saved camera and relative widget positions", () => {
  const space = layout.createSpace("Main");
  space.view = { x: -568.12, y: 82.93, z: 1.25 };
  space.cards[0].x = 1904.1;
  space.cards[0].y = 57;
  const saved = JSON.stringify({
    version: 1,
    active: space.id,
    spaces: [space],
  });
  const loaded = layout.decode(saved).spaces[0];
  assert.deepEqual(loaded.view, { x: -568.12, y: 82.93, z: 1.25 });
  assert.equal(loaded.cards[0].x, 1904.1);
  assert.equal(loaded.cards[0].y, 57);
});
test("zoom keeps the point under the cursor fixed", () => {
  const v = layout.zoom({ x: -50, y: 20, z: 0.5 }, 150, 70, 1);
  assert.deepEqual(v, { x: -250, y: -30, z: 1 });
});
test("compact action cards round-trip without shrinking ordinary widgets", () => {
  const space = layout.createSpace("Controls");
  const card = space.cards[0];
  const load = () =>
    layout.decode(
      JSON.stringify({ version: 1, active: space.id, spaces: [space] }),
    );
  for (const kind of ["interaction", "hide"]) {
    Object.assign(card, { kind, w: 88, h: 32 });
    assert.equal(load().spaces[0].cards[0].kind, kind);
    card.h = 10;
    assert.throws(load);
  }
  Object.assign(card, { kind: "terminal", h: 32 });
  assert.throws(load);
});
test("passive targets exclude overlap with higher cards and viewport edges", () => {
  const rects = [
    { kind: "interaction", x: -10, y: 0, w: 110, h: 50 },
    { kind: "note", x: 40, y: 0, w: 80, h: 50 },
    { kind: "hide", x: 90, y: 0, w: 80, h: 50 },
  ];
  assert.deepEqual(layout.targets(rects, 130, 40), [
    [0, 0, 40, 40, false],
    [90, 0, 40, 40, true],
  ]);
});
