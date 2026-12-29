// Run with npm run test:terminal. Only Tauri IPC and the clipboard are mocked.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { build } from "vite";
import { createSpace, note } from "../src/layout.ts";

async function launch(t) {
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
    { ...note(950, 160, 2), title: "Scratchpad", opacity: 60 },
    {
      ...note(950, 450, 3),
      kind: "markdown",
      title: "Read me",
      text: "# Guide",
    },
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
            case "markdown_save": {
              const file = stats.selection;
              if (!file || file.path !== args.path) throw "File missing";
              if (stats.delayWrite)
                await new Promise((resolve) => {
                  stats.commit = resolve;
                });
              if (stats.readOnly) throw "Read-only file";
              if (file.content !== args.base) return file.content;
              (stats.writes ??= []).push(args.content);
              file.content = args.content;
              return null;
            }
            case "markdown_read": {
              const file =
                stats.selection ?? JSON.parse(sessionStorage.disk || "null");
              if (!file || file.path !== args.path) throw "File missing";
              return file.content;
            }
            case "markdown_pick":
              return stats.selection ?? null;
            case "load_layout":
              return sessionStorage.layout || JSON.stringify(doc);
            case "save_layout":
              if (stats.pauseSave)
                await new Promise((resolve) => {
                  stats.resume = resolve;
                });
              if (stats.failSave) throw new Error("Disk full");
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
  await button("Project").waitFor();
  return { page, button, errors, b };
}

test("Note scrollbars match the terminal", async (t) => {
  const { page } = await launch(t);
  const note = page.getByRole("textbox", { name: "Scratchpad" });
  const editor = page.getByLabel("Markdown source");
  const long = "Paragraph\n\n".repeat(120);
  await note.fill(long);
  await page.getByTitle("Edit Markdown source").click();
  await editor.fill(long);
  const preview = page.locator(".ld-note-preview:visible");
  for (const view of [note, editor, preview]) {
    if (view === preview) await page.getByTitle("Show rendered preview").click();
    await view.evaluate((el) => {
      el.scrollTop = 80;
    });
    await page.waitForFunction((el) => {
      const thumb = getComputedStyle(el, "::-webkit-scrollbar-thumb");
      return thumb.backgroundColor !== "rgba(0, 0, 0, 0)";
    }, await view.elementHandle());
    const width = await view.evaluate((el) => {
      const thumb = getComputedStyle(el, "::-webkit-scrollbar-thumb");
      return (
        parseFloat(getComputedStyle(el, "::-webkit-scrollbar").width) -
        parseFloat(thumb.borderLeftWidth) - parseFloat(thumb.borderRightWidth)
      );
    });
    assert.equal(width, 4);
  }
  await page.waitForTimeout(1000);
  const idle = await note.evaluate((el) =>
    getComputedStyle(el, "::-webkit-scrollbar-thumb").backgroundColor,
  );
  assert.equal(idle, "rgba(0, 0, 0, 0)");
});

test("Markdown Edit keeps the visible heading", async (t) => {
  const { page } = await launch(t);
  await page.getByTitle("Edit Markdown source").click();
  const editor = page.getByLabel("Markdown source");
  await editor.fill("Line\n".repeat(100) + "\n# Target\n\n" + "Later\n\n".repeat(100));
  await editor.evaluate((el) => el.setSelectionRange(0, 0));
  await page.getByTitle("Show rendered preview").click();
  await page.getByText("Target", { exact: true }).evaluate((el) =>
    el.scrollIntoView({ block: "center" }),
  );
  await page.getByTitle("Edit Markdown source").click();
  assert.ok(await editor.evaluate((el) => {
    const y = 12 + 101 * parseFloat(getComputedStyle(el).lineHeight) - el.scrollTop;
    return document.activeElement === el && y >= 0 && y < el.clientHeight;
  }));
});

test("Markdown Preview follows the edited passage", async (t) => {
  const { page } = await launch(t);
  const edit = page.getByTitle("Edit Markdown source");
  const show = page.getByTitle("Show rendered preview");
  const editor = page.getByLabel("Markdown source");
  const preview = page.locator(".ld-note-preview:visible");
  await edit.click();
  await editor.fill("Line\n".repeat(100) + "\n# Target\n\n" + "Later\n\n".repeat(100));
  await editor.evaluate((el) => {
    el.scrollTop = 101 * parseFloat(getComputedStyle(el).lineHeight) - el.clientHeight / 2;
  });
  await show.click();
  assert.ok(await preview.evaluate((el) => {
    const target = el.querySelector("h1").getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    return target.top >= rect.top && target.bottom <= rect.bottom;
  }));
  await edit.click();
  assert.ok(await editor.evaluate((el) => el.scrollTop > 1800));
  await editor.press("Control+End");
  await editor.pressSequentially("Final paragraph");
  await show.click();
  assert.ok(await preview.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop <= 1));
});

test("Markdown edits persist without changing the imported file", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lazy-markdown-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "guide.md");
  await writeFile(file, "A");
  const { page, button } = await launch(t);
  const widget = page.locator('article[data-kind="markdown"]:visible');
  await widget.locator('input[type="file"]').setInputFiles(file);
  await button("Replace").click();
  await widget.getByTitle("Edit Markdown source").click();
  const editor = widget.getByLabel("Markdown source");
  assert.equal(await editor.inputValue(), "A");
  await editor.fill("B");
  await page.waitForFunction(() =>
    JSON.parse(sessionStorage.layout || "null")?.spaces[0].cards.some(
      (card) => card.kind === "markdown" && card.text === "B",
    ),
  );
  await page.reload();
  await widget.getByTitle("Edit Markdown source").click();
  assert.equal(await editor.inputValue(), "B");
  assert.equal(await readFile(file, "utf8"), "A");
});

test("Markdown preview formats tables and keeps embedded content inert", async (t) => {
  const { page } = await launch(t);
  const widget = page.locator('article[data-kind="markdown"]:visible');
  const edit = widget.getByTitle("Edit Markdown source");
  await edit.click();
  await widget
    .getByLabel("Markdown source")
    .fill(
      "# Guide\n\n| Name |\n| --- |\n| Skill |\n\n" +
        "[Wiki](https://example.org) ![Map](map.png)\n\n<button>Run</button>",
    );
  await widget.getByTitle("Show rendered preview").click();
  const preview = widget.locator(".ld-note-preview");
  assert.equal(await preview.locator("h1").textContent(), "Guide");
  assert.equal(await preview.locator("table td").textContent(), "Skill");
  assert.match(await preview.textContent(), /Wiki \[Image: Map\]/);
  assert.equal(await preview.locator("a, img, button").count(), 0);
  await edit.click();
  await page.evaluate(() => window.changeMode("Passive"));
  await preview.locator("h1").waitFor();
  assert.equal(await widget.locator("textarea, .ld-note-bar").count(), 0);
});

test("Markdown import validates UTF-8 and confirms replacements", async (t) => {
  const { page, button } = await launch(t);
  const widget = page.locator('article[data-kind="markdown"]:visible');
  const choose = async (name, content) => {
    const picker = page.waitForEvent("filechooser");
    await button("Open file").click();
    await (
      await picker
    ).setFiles({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from(content),
    });
  };
  await widget.getByTitle("Edit Markdown source").click();
  const editor = widget.getByLabel("Markdown source");
  await editor.fill("");
  await choose("guide.markdown", "A");
  await page.waitForFunction(
    () => document.querySelector(".ld-note-source")?.value === "A",
  );
  await choose("binary.md", [0xff]);
  assert.match(await widget.getByRole("alert").textContent(), /UTF-8/);
  await button("Choose another file").waitFor();
  assert.equal(await editor.inputValue(), "A");
  await choose("new.txt", "B");
  await button("Cancel").click();
  assert.equal(await editor.inputValue(), "A");
  await choose("new.txt", "B");
  await button("Replace").click();
  assert.equal(await editor.inputValue(), "B");
  assert.equal(await button("Untrack").count(), 0);
});

test("Markdown tracking validates a selection and saves the association", async (t) => {
  const { page, button } = await launch(t);
  const widget = page.locator('article[data-kind="markdown"]:visible');
  const track = button("Track file");
  await button("Open file").waitFor();
  await widget.getByTitle("Edit Markdown source").click();
  const editor = widget.getByLabel("Markdown source");
  await page.evaluate(() => {
    stats.selection = { path: "C:/notes/book.pdf", content: "A" };
  });
  await track.click();
  assert.match(
    await widget.getByRole("alert").textContent(),
    /\.md, .markdown or .txt/,
  );
  await page.evaluate(() => {
    stats.selection.path = "C:/notes/guide.md";
  });
  await track.click();
  await button("Cancel").click();
  assert.equal(await editor.inputValue(), "# Guide");
  await editor.fill("");
  await track.click();
  await page.waitForFunction(() =>
    JSON.parse(sessionStorage.layout || "null")?.spaces[0].cards.some(
      (card) => card.trackedFile === "C:/notes/guide.md" && card.text === "A",
    ),
  );
  assert.equal(await editor.inputValue(), "A");
  for (const name of ["Undo", "Redo"]) {
    if (await button(name).count())
      assert.equal(await button(name).isEnabled(), false);
  }
});

async function trackGuide(t) {
  const { page, button } = await launch(t);
  await page.evaluate(() => {
    stats.selection = { path: "C:\\notes\\guide.md", content: "A" };
  });
  await button("Track file").click();
  await button("Replace").click();
  const widget = page.locator('article[data-kind="markdown"]:visible');
  await widget.getByTitle("Edit Markdown source").click();
  const editor = widget.getByLabel("Markdown source");
  assert.equal(await editor.inputValue(), "A");
  return { page, widget, editor, button };
}

test("Untracking keeps the pending draft local across reload", async (t) => {
  const { page, button, widget, editor } = await trackGuide(t);
  await editor.fill("B");
  await button("Untrack").click();
  await button("Track file").waitFor();
  await page.waitForFunction(() =>
    JSON.parse(sessionStorage.layout || "null")?.spaces[0].cards.some(
      (card) =>
        card.kind === "markdown" && !card.trackedFile && card.text === "B",
    ),
  );
  await page.waitForTimeout(550);
  assert.equal(await page.evaluate(() => stats.selection.content), "A");
  await page.evaluate(() => {
    stats.selection.content = "C";
  });
  assert.equal(await editor.inputValue(), "B");
  assert.doesNotMatch(
    await widget.locator("header").textContent(),
    /guide\.md/,
  );
  await page.reload();
  await button("Track file").waitFor();
  await widget.getByTitle("Edit Markdown source").click();
  assert.equal(await editor.inputValue(), "B");
});

test("Standard Markdown header keeps a muted basename beside the title", async (t) => {
  const { widget } = await trackGuide(t);
  const header = widget.locator("header");
  for (const toggle of ["Show rendered preview", "Edit Markdown source"]) {
    await widget.getByTitle(toggle).click();
    assert.equal(await header.locator("strong").textContent(), "Read me");
    const filename = header.getByText("guide.md", { exact: true });
    assert.ok(await filename.isVisible());
    assert.doesNotMatch(await header.textContent(), /notes/);
    const opacity = await filename.evaluate((el) =>
      Number(getComputedStyle(el).opacity),
    );
    assert.ok(opacity > 0 && opacity < 1);
  }
});

test("Tracking reloads disk instead of cached text and reports missing files", async (t) => {
  const { page, widget, button } = await savedGuide(t);
  await button("Undo").click();
  assert.ok(await button("Undo").isEnabled());
  assert.ok(await button("Redo").isEnabled());
  await page.waitForFunction(() =>
    sessionStorage.layout?.includes("trackedFile"),
  );
  await page.evaluate(() => {
    sessionStorage.disk = JSON.stringify({ ...stats.selection, content: "C" });
  });
  await page.reload();
  await widget.getByText("C", { exact: true }).waitFor();
  await button("Untrack").waitFor();
  for (const name of ["Undo", "Redo"]) {
    if (await button(name).count())
      assert.equal(await button(name).isEnabled(), false);
  }
  await page.evaluate(() => sessionStorage.removeItem("disk"));
  await page.reload();
  assert.match(await widget.getByRole("alert").textContent(), /missing/);
  await button("Untrack").waitFor();
});

test("Tracked edits restart the 500 ms quiet period", async (t) => {
  const { page, editor, widget } = await trackGuide(t);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await editor.fill("B");
  await page.clock.runFor(400);
  await editor.fill("C");
  assert.equal(await editor.inputValue(), "C");
  await page.clock.runFor(499);
  assert.equal(await page.evaluate(() => stats.selection.content), "A");
  assert.ok(await widget.getByText("Unsaved", { exact: true }).isVisible());
  await page.clock.runFor(1);
  assert.equal(await widget.getByText("Unsaved", { exact: true }).count(), 0);
});

test("Markdown autosave writes only changed bursts and keeps focus", async (t) => {
  const { page, editor } = await trackGuide(t);
  await editor.fill("B");
  await editor.fill("A");
  await page.waitForTimeout(550);
  assert.deepEqual(await page.evaluate(() => stats.writes ?? []), []);
  await editor.fill("B");
  await editor.fill("C");
  await page.waitForFunction(() => stats.selection.content === "C");
  assert.deepEqual(await page.evaluate(() => stats.writes), ["C"]);
  assert.ok(await editor.evaluate((el) => el === document.activeElement));
});

test("Failed Markdown saves keep drafts and never recreate missing files", async (t) => {
  const { page, editor, widget } = await trackGuide(t);
  await page.evaluate(() => {
    stats.readOnly = true;
  });
  await editor.fill("B");
  const alert = widget.getByRole("alert");
  assert.match(await alert.textContent(), /Read-only/);
  assert.equal(await editor.inputValue(), "B");
  assert.equal(await page.evaluate(() => stats.selection.content), "A");
  await page.evaluate(() => {
    stats.readOnly = false;
    stats.selection = null;
  });
  await editor.fill("C");
  await widget.getByText(/missing/).waitFor();
  assert.equal(await editor.inputValue(), "C");
  assert.equal(await page.evaluate(() => stats.selection), null);
  await page.evaluate(() => {
    stats.selection = { path: "C:\\notes\\guide.md", content: "A" };
  });
  await editor.fill("D");
  await page.waitForFunction(() => stats.selection.content === "D");
  assert.equal(await alert.count(), 0);
  assert.deepEqual(await page.evaluate(() => stats.writes), ["D"]);
});

async function savedGuide(t) {
  const tracked = await trackGuide(t);
  for (const text of ["B", "C"]) {
    await tracked.editor.fill(text);
    await tracked.page.waitForFunction(
      (value) => stats.selection.content === value,
      text,
    );
  }
  return tracked;
}

test("Markdown Undo writes the previous saved version", async (t) => {
  const { page, editor, button } = await savedGuide(t);
  for (const text of ["B", "A"]) {
    await button("Undo").click({ timeout: 1500 });
    assert.equal(await editor.inputValue(), text);
    assert.equal(await page.evaluate(() => stats.selection.content), text);
  }
  assert.equal(await button("Undo").isEnabled(), false);
  assert.deepEqual(await page.evaluate(() => stats.writes), [
    "B",
    "C",
    "B",
    "A",
  ]);
});

test("Markdown Redo follows saves until a new edit branches history", async (t) => {
  const { page, editor, button } = await savedGuide(t);
  await editor.press("Control+z");
  await button("Redo").click({ timeout: 1500 });
  assert.equal(await editor.inputValue(), "C");
  assert.equal(await page.evaluate(() => stats.selection.content), "C");
  assert.equal(await button("Redo").isEnabled(), false);
  await button("Undo").click();
  await editor.fill("D");
  assert.equal(await button("Redo").isEnabled(), false);
  await page.waitForFunction(() => stats.selection.content === "D");
  assert.equal(await button("Redo").isEnabled(), false);
  await editor.press("Control+z");
  assert.equal(await editor.inputValue(), "B");
  await editor.press("Control+y");
  assert.equal(await editor.inputValue(), "D");
});

test("External Markdown revisions refresh preview and reset save history", async (t) => {
  const { page, widget, button } = await savedGuide(t);
  await button("Undo").click();
  await widget.getByTitle("Show rendered preview").click();
  await page.evaluate(() => {
    stats.selection.content = "# External";
  });
  await widget
    .getByRole("heading", { name: "External" })
    .waitFor({ timeout: 3000 });
  for (const name of ["Undo", "Redo"])
    assert.equal(await button(name).isEnabled(), false);
  assert.deepEqual(await page.evaluate(() => stats.writes), ["B", "C", "B"]);
});

test("External changes beat pending edits, in-flight saves and stale Undo", async (t) => {
  const { page, editor, button } = await trackGuide(t);
  const expectExternal = async (value) => {
    await page.waitForFunction(
      (v) => document.querySelector(".ld-note-source")?.value === v,
      value,
    );
    for (const name of ["Undo", "Redo"])
      assert.equal(await button(name).isEnabled(), false);
    assert.equal(await page.evaluate(() => stats.selection.content), value);
  };
  await editor.fill("B");
  await page.evaluate(() => {
    stats.selection.content = "C";
  });
  await expectExternal("C");
  await page.evaluate(() => {
    stats.delayWrite = true;
  });
  await editor.fill("D");
  await page.waitForFunction(() => !!stats.commit);
  await editor.fill("newer draft");
  await page.evaluate(() => {
    stats.selection.content = "E";
    stats.delayWrite = false;
    stats.commit();
  });
  await expectExternal("E");
  await page.waitForTimeout(600);
  assert.deepEqual(await page.evaluate(() => stats.writes ?? []), []);
  await editor.fill("F");
  await page.waitForFunction(() => stats.selection.content === "F");
  await page.evaluate(() => {
    stats.selection.content = "G";
    Array.from(document.querySelectorAll(".ld-note-bar button"))
      .find((el) => el.textContent === "Undo")
      .click();
  });
  await expectExternal("G");
  assert.deepEqual(await page.evaluate(() => stats.writes), ["F"]);
});

test("appearance and feedback", async (t) => {
  const { page, button, errors } = await launch(t);
  const mode = async (value) => {
    await page.evaluate((value) => window.changeMode(value), value);
    await page.locator(`main[data-mode=${value}]`).waitFor();
  };
  const note = page.locator("article[data-kind=note]");
  const css = (locator, key) =>
    locator.evaluate((el, key) => getComputedStyle(el)[key], key);
  const range = (name) => page.getByRole("slider", { name, exact: true });
  const settings = page.locator(".commands");
  const set = (label, value) => range(label).fill(String(value));
  await t.test("independent opacity survives reload", async () => {
    assert.equal(await css(note, "opacity"), "1");
    assert.match(await css(note, "backgroundColor"), /0\.6\)$/);
    await mode("Editing");
    await note.getByText("Opacity").click();
    assert.equal(await range("Text").inputValue(), "100");
    await set("Background", 80);
    await set("Text", 77);
    await set("Border", 0);
    await set("Header", 55);
    await settings.getByLabel("Appearance mode").selectOption("Passive");
    assert.equal(await range("Background").inputValue(), "60");
    await set("Background", 45);
    await page.waitForFunction(() =>
      sessionStorage.layout?.includes('"background":45'),
    );
    await page.reload();
    assert.match(await css(note, "backgroundColor"), /0\.8\)$/);
    assert.equal(await css(note.locator("textarea"), "opacity"), "0.77");
    assert.equal(await css(note.locator("header"), "opacity"), "0.55");
    assert.match(await css(note, "borderColor"), / 0\)$/);
  });
  const guide = page.locator("article[data-kind=markdown]:visible");
  await t.test(
    "borderless notes and Markdown inherit both backgrounds",
    async () => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await mode("Editing");
      for (const card of [note, guide]) {
        await card.getByLabel("Frame style").selectOption("Borderless");
      }
      await guide.getByText("Opacity").click();
      await set("Background", 80);
      await settings.getByLabel("Appearance mode").selectOption("Passive");
      await set("Background", 45);
      for (const [state, alpha] of [
        ["Interactive", "0.8"],
        ["Passive", "0.45"],
      ]) {
        await mode(state);
        for (const card of [note, guide]) {
          assert.equal(await card.locator("header").count(), 0);
          assert.ok((await css(card, "backgroundColor")).endsWith(`${alpha})`));
          assert.equal(await css(card, "boxShadow"), "none");
        }
      }
    },
  );
  await t.test("WebView2 only offers supported frame channels", async () => {
    await mode("Interactive");
    await button("Project").click();
    await settings.locator("button").filter({ hasText: "Other" }).click();
    await mode("Editing");
    await page.locator("article[data-kind=web]").getByText("Opacity").click();
    for (const key of ["Background", "Text"])
      assert.ok(await range(key).isDisabled());
    for (const key of ["Header", "Border"])
      assert.ok(await range(key).isEnabled());
    assert.match(await settings.innerText(), /WebView2/);
  });
  await t.test("controls recede in passive mode", async () => {
    await mode("Interactive");
    const header = guide.locator("header");
    const contrast = await css(header, "color");
    assert.ok(await header.locator("button").first().isVisible());
    await mode("Passive");
    assert.notEqual(await css(header, "color"), contrast);
    assert.equal(await header.locator("button").count(), 0);
    assert.equal(await page.locator(".web-bar:visible").count(), 0);
    await mode("Interactive");
    assert.ok(await page.locator(".web-bar").isVisible());
  });
  await t.test(
    "keyboard focus changes independently of interaction",
    async () => {
      const focus = async (focused) => {
        await page.evaluate((focused) => {
          document.hasFocus = () => focused;
          window.dispatchEvent(new Event(focused ? "focus" : "blur"));
        }, focused);
        await page
          .locator(focused ? "main.focused" : "main:not(.focused)")
          .waitFor();
      };
      const nav = page.locator("nav");
      await focus(true);
      assert.equal(await css(nav, "outlineStyle"), "solid");
      await focus(false);
      assert.equal(await css(nav, "outlineStyle"), "none");
      assert.ok(await button("Release").isVisible());
      await focus(true);
      await page.evaluate(() => delete document.hasFocus);
    },
  );
  await t.test("motion respects preferences and stops at idle", async () => {
    const duration = () => css(guide, "transitionDuration");
    assert.equal(await duration(), "0s");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    assert.equal(await duration(), "0.12s");
    await mode("Passive");
    await page.waitForTimeout(160);
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    await mode("Editing");
    await button("Settings").click();
    const disable = settings.getByLabel("Disable short transitions");
    assert.equal(await disable.isChecked(), false);
    await disable.check();
    await mode("Interactive");
    assert.equal(await duration(), "0s");
    await mode("Editing");
    await button("Settings").click();
    assert.equal(await disable.isChecked(), true);
    await disable.uncheck();
    await mode("Interactive");
    assert.equal(await duration(), "0.12s");
    await mode("Editing");
    await button("Settings").click();
    await disable.check();
    await mode("Interactive");
  });
  await t.test("custom palette persists per workspace", async () => {
    await mode("Editing");
    await button("Settings").click();
    const themes = settings.getByLabel("Theme");
    assert.equal(await themes.inputValue(), "Lagoon");
    const names = await themes.locator("option").allTextContents();
    for (const name of [
      "Lagoon",
      "Ember",
      "Iris",
      "Obsidian",
      "Graphite",
      "High Contrast",
      "Custom",
    ])
      assert.ok(names.includes(name));
    await themes.selectOption("High Contrast");
    assert.equal(await css(settings, "backgroundColor"), "rgb(0, 0, 0)");
    await themes.selectOption("Custom");
    await settings.getByLabel("Palette background").fill("#123456");
    await settings.getByLabel("Palette text").fill("#fefdfc");
    await page.waitForFunction(() => sessionStorage.layout.includes("#fefdfc"));
    await page.reload();
    await page.locator("main[data-theme=Custom]").waitFor();
    assert.equal(
      await css(page.locator("nav"), "backgroundColor"),
      "rgb(18, 52, 86)",
    );
    assert.equal(await css(guide, "color"), "rgb(254, 253, 252)");
    assert.equal(await css(guide, "transitionDuration"), "0s");
    await button("Other").click();
    await settings.locator("button").filter({ hasText: "Project" }).click();
    await page.locator("main[data-theme=Lagoon]").waitFor();
  });
  const input = note.locator("textarea");
  await t.test("save indicator returns to idle", async () => {
    await page.evaluate(() => {
      stats.pauseSave = true;
    });
    await input.fill("First edit");
    const indicator = page.locator("nav [role=status]");
    await indicator.getByText("Saving…").waitFor({ state: "attached" });
    await page.evaluate(() => {
      stats.pauseSave = false;
      stats.resume();
    });
    await indicator.getByText("Saved").waitFor({ state: "attached" });
    await page.waitForFunction(
      () => document.querySelector("nav [role=status]")?.textContent === "",
    );
  });
  await t.test(
    "failed saves keep edits and retry the latest layout",
    async () => {
      await page.evaluate(() => {
        stats.failSave = true;
      });
      await input.fill("Keep this change");
      const alert = page.getByRole("alert");
      await alert.waitFor();
      assert.match(await alert.innerText(), /Disk full/);
      assert.equal(await input.inputValue(), "Keep this change");
      await page.evaluate(() => {
        stats.failSave = false;
      });
      await alert.getByText("Retry").click();
      await alert.waitFor({ state: "detached" });
      await page.waitForFunction(() =>
        sessionStorage.layout.includes("Keep this change"),
      );
      await page.reload();
      assert.equal(await input.inputValue(), "Keep this change");
    },
  );
  assert.deepEqual(errors, []);
});

async function startTerminal(t) {
  const { page, button } = await launch(t);
  await button("Start shell").click();
  await button("Stop").waitFor();
  const bar = page.locator(".xterm .scrollbar.vertical");
  const slider = bar.locator(".slider");
  return { page, bar, slider };
}

async function fillHistory(page) {
  await page.evaluate(() =>
    output(Array.from({ length: 150 }, (_, i) => `line ${i}\r\n`).join("")),
  );
  await page
    .locator(".xterm-rows")
    .getByText("line 149", { exact: true })
    .waitFor();
}

test("terminal thumb follows the accent without a native track", async (t) => {
  const { page, bar, slider } = await startTerminal(t);
  assert.equal(
    await page
      .locator(".xterm-viewport")
      .evaluate((el) => getComputedStyle(el).scrollbarWidth),
    "none",
  );
  const opacity = () => bar.evaluate((el) => getComputedStyle(el).opacity);
  await bar.waitFor({ state: "visible" });
  await bar.scrollIntoViewIfNeeded();
  await bar.hover({ force: true });
  assert.equal(await opacity(), "0");
  await fillHistory(page);
  await slider.hover();
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".scrollbar.vertical"))
        .opacity === "1",
  );
  const thumb = () =>
    slider.evaluate((el) => {
      const style = getComputedStyle(el, "::after");
      return [
        style.width,
        style.backgroundColor,
        getComputedStyle(el).backgroundColor,
      ];
    });
  const before = await thumb();
  assert.equal(before[0], "4px");
  assert.equal(before[2], "rgba(0, 0, 0, 0)");
  await page.locator("article[data-kind=terminal]").evaluate((el) => {
    el.style.setProperty("--accent", "#ff0088");
    el.style.setProperty("--text-strength", "0.6");
  });
  assert.notEqual((await thumb())[1], before[1]);
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".shell-viewport")).opacity ===
      "0.6",
  );
});

test("terminal scrollbar hides over idle text and in passive mode", async (t) => {
  const { page, bar, slider } = await startTerminal(t);
  await fillHistory(page);
  const opacity = () => bar.evaluate((el) => getComputedStyle(el).opacity);
  await slider.hover();
  await page.locator(".xterm-screen").hover();
  await page.waitForTimeout(1000);
  assert.equal(await opacity(), "0");
  await slider.hover();
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".scrollbar.vertical"))
        .opacity === "1",
  );
  await page.evaluate(() => changeMode("Passive"));
  await page.locator(".shell[inert]").waitFor();
  assert.equal(await opacity(), "0");
  await page.evaluate(() => output("passive output\r\n"));
  await page.locator(".xterm-rows").getByText("passive output").waitFor();
  assert.equal(await opacity(), "0");
});

test("wheel and thumb drag scroll history without resizing", async (t) => {
  const { page, bar, slider } = await startTerminal(t);
  const grid = page.locator(".xterm-screen");
  const width = (await grid.boundingBox()).width;
  await fillHistory(page);
  await grid.hover();
  await page.waitForTimeout(1000);
  const firstLine = () =>
    page.locator(".xterm-rows > div").first().textContent();
  const bottom = await firstLine();
  const resizes = await page.evaluate(() => stats.resizes);
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".scrollbar.vertical"))
        .opacity === "1",
  );
  await page.waitForFunction(
    (previous) =>
      document.querySelector(".xterm-rows > div").textContent !== previous,
    bottom,
  );
  const afterWheel = await firstLine();
  const box = await slider.boundingBox();
  assert.ok(box.width > 4);
  const x = box.x + 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 20, y - 70, { steps: 8 });
  await page.waitForTimeout(1100);
  assert.equal(await bar.evaluate((el) => getComputedStyle(el).opacity), "1");
  await page.mouse.up();
  assert.notEqual(await firstLine(), afterWheel);
  assert.equal((await grid.boundingBox()).width, width);
  assert.equal(await page.evaluate(() => stats.resizes), resizes);
});

test("profiles, live terminal preferences, search and background output", async (t) => {
  const { page, button, errors, b } = await launch(t);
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
  await page.getByLabel("Scrollback · lines").press("Enter");
  await page.getByLabel("Cursor shape").selectOption("bar");
  await page.getByLabel("background", { exact: true }).fill("#284766");
  await page.getByLabel("Right-click paste").check();
  await page.getByLabel("Copy on selection").check();
  await settings.click();
  const shell = page.locator("article[data-kind=terminal]");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => window.changeMode("Editing"));
  await shell.getByText("Opacity").click();
  await page.getByRole("slider", { name: "Background" }).fill("40");
  await page.getByRole("slider", { name: "Text" }).fill("75");
  await page.evaluate(() => window.changeMode("Interactive"));
  await button("Stop").waitFor();
  const layers = await shell.evaluate((card) => {
    const style = (selector) => getComputedStyle(card.querySelector(selector));
    return {
      surface: getComputedStyle(card).backgroundColor,
      viewport: style(".xterm-viewport").backgroundColor,
      screen: style(".xterm-screen").backgroundColor,
      text: style(".shell-viewport").opacity,
    };
  });
  assert.equal(layers.viewport, "rgba(0, 0, 0, 0)");
  assert.equal(layers.screen, "rgba(0, 0, 0, 0)");
  assert.equal(layers.text, "0.75");
  const pixel = await page.evaluate((color) => {
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  }, layers.surface);
  for (const [i, expected] of [40, 71, 102, 102].entries()) {
    assert.ok(Math.abs(pixel[i] - expected) <= 1);
  }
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
  const beforeSearchEscape = await page.evaluate(() => stats.input.join(""));
  await search.press("Escape");
  await page.locator(".xterm textarea:focus").waitFor({ state: "attached" });
  assert.equal(
    await page.evaluate(() => stats.input.join("")),
    beforeSearchEscape,
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page.evaluate(() => stats.input.join("")),
    beforeSearchEscape + "\x1b",
  );
  assert.ok(await button("Release").isVisible());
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
  for (const action of ["Release", "Hide"]) {
    const input = await page.evaluate(() => stats.input.join(""));
    await button(action).click();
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
  const unread = page.getByTitle("Unread terminal output");
  await unread.waitFor();
  assert.equal(await unread.evaluate((el) => el.getAnimations().length), 0);
  await button("Other").click();
  await page.getByText("1 live · 1 unread").waitFor();
  await page.locator("aside button").filter({ hasText: "Project" }).click();
  await button("Project").waitFor();
  await page.locator(".shell-host").click();
  await unread.waitFor({ state: "detached" });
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
