// Run with npm run test:terminal. Only Tauri IPC and the clipboard are mocked.
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { build } from "vite";
import { createSpace, note } from "../src/layout.ts";

test("profiles, live terminal preferences, search and background output", async (t) => {
  const { output } = await build({
    build: { write: false },
    logLevel: "error",
  });
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH
      ? { executablePath: process.env.CHROMIUM_PATH }
      : { channel: "chrome" },
  );
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1300, height: 850 },
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  const a = createSpace("Project"),
    b = createSpace("Other");
  a.cards = [
    { ...note(80, 160, 1), kind: "terminal", title: "Shell", w: 820, h: 540 },
    { ...note(950, 160, 2), title: "Scratchpad" },
  ];
  a.view = { x: 0, y: 0, z: 0.9 };
  b.cards = [
    { ...note(40, 140, 1), kind: "markdown", title: "Guide", text: "Hello" },
    {
      ...note(560, 140, 2),
      kind: "web",
      title: "Reference",
      text: "https://example.org/",
    },
  ];
  await page.addInitScript(
    (doc) => {
      window.stats = {
        starts: [],
        input: [],
        resizes: 0,
        clipboard: "",
        stops: 0,
      };
      Object.defineProperty(navigator, "clipboard", {
        value: {
          readText: async () => stats.clipboard,
          writeText: async (text) => {
            stats.clipboard = text;
          },
        },
      });
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      const events = new Map();
      window.changeMode = (payload) => events.get("mode")({ payload });
      window.focusPage = () =>
        events.get("page-focused")({ payload: doc.spaces[1].cards[1].id });
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: (callback) => callback,
        unregisterCallback() {},
        async invoke(cmd, args) {
          switch (cmd) {
            case "plugin:event|listen":
              events.set(args.event, args.handler);
              return 1;
            case "passive":
              window.changeMode("Passive");
              break;
            case "toggle_visibility":
              window.changeMode("Hidden");
              break;
            case "current_mode":
              return "Interactive";
            case "shortcuts":
              return "Tray";
            case "load_layout":
              return sessionStorage.layout || JSON.stringify(doc);
            case "save_layout":
              sessionStorage.layout = args.document;
              break;
            case "web_focus":
              stats.focusedPage = args.id;
              break;
            case "term_shells":
              return ["cmd"];
            case "term_start":
              stats.starts.push(args.launch);
              window.output = (text) =>
                args.output.onmessage(new TextEncoder().encode(text).buffer);
              return 1;
            case "term_resize":
              stats.resizes++;
              break;
            case "term_stop":
              stats.stops++;
              break;
            case "term_input":
              stats.input.push(args.data);
              break;
          }
        },
      };
    },
    { version: 1, active: a.id, spaces: [a, b] },
  );
  await page.route("**/*", (route) => {
    const path =
      new URL(route.request().url()).pathname.slice(1) || "index.html";
    const file = output.find((f) => f.fileName === path);
    if (!file) return route.abort();
    const contentType = path.endsWith(".js")
      ? "application/javascript"
      : path.endsWith(".css")
        ? "text/css"
        : "text/html";
    return route.fulfill({ contentType, body: file.code ?? file.source });
  });
  await page.goto("http://localhost/");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const settings = button("Terminal settings");
  await settings.click();
  await page
    .getByLabel("Arguments · one per line")
    .fill("--folder\nmy project");
  await page.getByLabel("New profile name").fill("Work");
  await button("Save as").click();
  await page.getByLabel("Arguments · one per line").fill("other");
  await button("Apply").click();
  assert.equal(await page.evaluate(() => stats.starts.length), 0);
  await button("Start shell").click();
  await button("Stop").waitFor();
  await page.evaluate(() => output("first result\r\nsecond result\r\n"));
  // Maximizing temporarily takes the grid from 90% workspace zoom to 100%.
  await button("Maximize Shell").click();
  await button("Restore Shell").click();
  await settings.click();
  await page.getByLabel("Base font", { exact: false }).press("ArrowRight");
  await page.getByLabel("Scrollback · lines").fill("5000");
  await page.getByLabel("Cursor shape").selectOption("bar");
  await page.getByLabel("Right-click paste").check();
  await page.getByLabel("Copy on selection").check();
  await settings.click();
  const grid = await page.locator(".xterm-screen").boundingBox();
  await page.mouse.move(grid.x + 1, grid.y + 6);
  await page.mouse.down();
  await page.mouse.move(grid.x + 41, grid.y + 6, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => stats.clipboard.startsWith("first"));
  await page.locator(".shell-host").click();
  await page.keyboard.press("Control+Shift+f");
  const search = page.getByLabel("Find in scrollback", { exact: true });
  await search.fill("absent");
  await search.press("Enter");
  await page.getByText("No match").waitFor();
  await search.fill("first");
  await search.press("Enter");
  await page.getByText("No match").waitFor({ state: "hidden" });
  await search.press("Escape");
  await page.keyboard.type("hello");
  await page.evaluate(() => {
    stats.clipboard = "pasted";
  });
  await page.locator(".shell-host").click({ button: "right" });
  await page.waitForFunction(() =>
    stats.input.join("").includes("hellopasted"),
  );
  // Release/Hide buttons take focus themselves. Re-entering should restore
  // the last visible editor without a click or a second terminal launch.
  for (const action of ["Escape", "Release", "Hide"]) {
    const input = await page.evaluate(() => stats.input.join(""));
    if (action === "Escape") await page.keyboard.press(action);
    else await button(action).click();
    await page.locator("nav").waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => stats.input.join("")), input);
    if (action === "Hide") {
      await page.evaluate(() => window.changeMode("Passive"));
      await page.locator(".shell:visible").waitFor();
      assert.equal(await page.locator(".xterm textarea:focus").count(), 0);
    }
    await page.evaluate(() => window.changeMode("Interactive"));
    await page.locator(".xterm textarea:focus").waitFor({ state: "attached" });
    await page.keyboard.type(action);
    await page.waitForFunction(
      (text) => stats.input.join("").endsWith(text),
      action,
    );
  }
  const noteInput = page.getByRole("textbox", { name: "Scratchpad" });
  await noteInput.fill("note");
  await page.keyboard.press("Escape");
  await page.locator("nav").waitFor({ state: "detached" });
  await page.evaluate(() => window.changeMode("Interactive"));
  await button("Release").waitFor();
  await page.keyboard.type("!");
  assert.equal(await noteInput.inputValue(), "note!");
  await button("Project").click();
  await page.locator("aside button").filter({ hasText: "Other" }).click();
  await button("Other").waitFor();
  await page.getByTitle("Edit Markdown source").click();
  const editor = page.getByLabel("Markdown source");
  await editor.press("End");
  await button("Hide").click();
  await page.locator("nav").waitFor({ state: "detached" });
  await page.evaluate(() => window.changeMode("Interactive"));
  await editor.waitFor();
  await page.keyboard.type("!");
  assert.equal(await editor.inputValue(), "Hello!");
  await page.evaluate(() => window.focusPage());
  await button("Release").click();
  await page.locator("nav").waitFor({ state: "detached" });
  await page.evaluate(() => window.changeMode("Interactive"));
  await page.waitForFunction((id) => stats.focusedPage === id, b.cards[1].id);
  await page.evaluate(() => output("background\r\n"));
  await button("Other").click();
  await page.getByText("1 live · 1 unread").waitFor();
  await page.locator("aside button").filter({ hasText: "Project" }).click();
  await button("Project").waitFor();
  await page.locator(".shell-host").click();
  await page.keyboard.type("back");
  await page.waitForFunction(() => stats.input.join("").endsWith("back"));
  const grip = await page
    .locator("article[data-kind=terminal]")
    .getByRole("button", { name: "Resize" })
    .boundingBox();
  await page.mouse.move(grip.x + 5, grip.y + 5);
  await page.mouse.down();
  await page.mouse.move(grip.x + 120, grip.y + 60, { steps: 6 });
  await page.mouse.up();
  const stats = await page.evaluate(() => window.stats);
  assert.deepEqual(
    stats.starts.map((s) => s.args),
    [["--folder", "my project"]],
  );
  assert.equal(stats.stops, 0);
  assert.ok(stats.resizes > 0);
  await page
    .locator("article[data-kind=terminal]")
    .getByRole("button", { name: "Hide widget" })
    .click();
  await button("Release").click();
  await page.locator("nav").waitFor({ state: "detached" });
  await page.evaluate(() => window.changeMode("Interactive"));
  await button("Release").waitFor();
  assert.equal(await page.locator(".xterm textarea:focus").count(), 0);
  await page.evaluate(() => {
    output("last line\r\n");
    output("");
  });
  await button("Widgets").click();
  await page.getByText(/Ended · Unread/).waitFor();
  await page
    .locator("aside label")
    .filter({ hasText: "Shell" })
    .locator("input[type=checkbox]")
    .check();
  await button("Widgets").click();
  await page.getByText("Session ended").waitFor();
  await button("Find").click();
  await search.fill("background");
  await search.press("Enter");
  assert.equal(await page.getByText("No match").count(), 0);
  await page.reload();
  await button("Start shell").waitFor();
  assert.equal(await page.evaluate(() => window.stats.starts.length), 0);
  await settings.click();
  assert.equal(
    await page.getByLabel("Saved terminal profile").locator("option").count(),
    2,
  );
  assert.equal(
    await page.getByLabel("Scrollback · lines").inputValue(),
    "5000",
  );
  assert.equal(await page.getByLabel("Cursor shape").inputValue(), "bar");
  assert.deepEqual(errors, []);
});
