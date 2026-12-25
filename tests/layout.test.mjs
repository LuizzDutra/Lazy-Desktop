import test from "node:test";
import assert from "node:assert/strict";
import * as layout from "../src/layout.ts";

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

test("terminal cells and mouse distances use the same pixels at workspace zoom", () => {
  for (const z of [0.15, 0.75, 0.9, 1, 1.1, 2]) {
    const { scale, size, fontSize } = layout.terminalViewport(z);
    assert.equal(z * scale, 1);
    assert.equal(size, `${100 * z}%`);
    assert.equal(fontSize, 14 * z);
  }
});

test("hidden widgets survive reload and only appear in Edit", () => {
  const space = layout.createSpace("Main");
  const card = layout.note(10, 20, 1);
  space.cards = [card];
  const load = () => layout.decode(JSON.stringify({ version: 1, active: space.id, spaces: [space] }));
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
  const load = () => layout.decode(JSON.stringify({version:1, active:s.id, spaces:[s]}));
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
      const card = {...layout.note(0,0,1), kind, frame};
      const standard = !["hide", "interaction"].includes(kind) && (!frame || frame === "Standard");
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
  assert.equal(layout.duplicateSpace(s,[s,copy]).name, "PoE 2 copy 2");
  assert.doesNotThrow(()=>layout.decode(JSON.stringify({version:1,active:copy.id,spaces:[s,copy]})));
});

test("Interactive allows grips and whole action buttons; Edit keeps all gestures", () => {
  for (const source of ["grip", "action", "header", "resize", "canvas"]) {
    assert.equal(layout.canDrag("Interactive", source), ["grip", "action"].includes(source));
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
test("web cards accept public HTTPS references, not credentials or other schemes", () => {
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
