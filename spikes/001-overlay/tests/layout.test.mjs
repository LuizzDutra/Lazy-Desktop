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
  for (const kind of ["markdown", "clock", "terminal"]) {
    s.cards[0].kind = kind;
    assert.equal(read().spaces[0].cards[0].kind, kind);
  }
  s.cards[0].kind = "unsupported";
  assert.throws(read);
});
test("zoom keeps the point under the cursor fixed", () => {
  const v = layout.zoom({ x: -50, y: 20, z: 0.5 }, 150, 70, 1);
  assert.deepEqual(v, { x: -250, y: -30, z: 1 });
});
