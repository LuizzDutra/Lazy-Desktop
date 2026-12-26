# Lazy Desktop

<img src="assets/icons/lazy-lua.svg" alt="Lazy Desktop" width="140" align="right">

A Windows-first, click-through workspace for notes, Markdown, clocks and local terminals over games and other applications. It uses React and TypeScript on a transparent Tauri 2 window, without game hooks, process inspection or input automation.

![Lazy Desktop interface: the README rendered in the Quick notes widget, the toolbar, and two terminal widgets over a dark background](assets/screenshot.png)

## Linux preview (ordinary window)

With Node 24, stable Rust and the [Tauri Linux prerequisites](https://v2.tauri.app/start/prerequisites/), run `npm ci`, then `npm run tauri build -- --no-bundle`. Start `./src-tauri/target/release/lazy-desktop`. Linux opens a resizable 960 × 600 window, not a click-through overlay. Minimize keeps sessions alive; restore from the taskbar. Closing the window quits. The Windows overlay controls below do not apply to this preview.

If WebKitGTK shows a blank white window, quit the running instance first. This workaround rendered the workspace on Ubuntu 26.04 KDE in VirtualBox with XWayland:

```sh
GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 ./src-tauri/target/release/lazy-desktop
```

This requires an X display. The renderer override applies only to this launch.

### Experimental transparent X11 window

Quit any running copy first. The overlay starts pinned once selective input is ready. Empty canvas areas are transparent and pass clicks to the application underneath in Interactive mode.

```sh
GDK_BACKEND=x11 LAZY_X11_INPUT=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 ./src-tauri/target/release/lazy-desktop
```

Pinning uses the monitor's full geometry, not the desktop work area or native fullscreen mode. To switch monitors, turn off **Edit → Settings → Pin to monitor**, move the restored window and turn pinning back on. Drag **LD** to move the toolbar within the canvas. Tray **Recover** or launching a second copy unpins the window. The next fresh overlay launch starts pinned again. The window manager decides whether to honor stacking requests. In tests on KDE/KWin 6.6.7 with XWayland, KWin stacked a focused fullscreen window above the pinned workspace even though the workspace retained its above-window hints. Use a maximized, non-fullscreen window if this happens.

While pinned, **Release** or **Esc** (outside a terminal) switches to Passive: widgets remain visible, but only exposed action buttons receive clicks. The **Interact** shortcut restores the toolbar without taking focus; click a widget to type. Clicking the passive **Interact** widget itself requests keyboard focus once. **Hide/show** hides the workspace and returns it to Passive on show. Use the tray or the configured global shortcuts to switch modes. If both are unavailable, launch a second copy to recover. Unpinned Linux windows still minimize instead of entering Passive.

For fullscreen troubleshooting, add `LAZY_X11_TRACE=1` to the launch command. Check for `[x11] Toggle` and `[x11] Visibility` while pinned. These lines report mode changes, not whether KWin placed the overlay above another app. Separate `[x11] keyboard focus:` lines track GTK top-level keyboard focus changes independently of shortcuts and widget selection.

In Interactive mode, try the toolbar, a widget, a popup and a gap. Resize the window and try again. Edit should restore input across the whole canvas; Done should restore the gaps. Close using the title bar and relaunch without `LAZY_X11_INPUT` to return to ordinary window behavior. This experiment requires an X11 GDK display (including XWayland) with compositing, an RGBA visual and input shapes. Without these capabilities, including on native Wayland, the canvas stays opaque with full input.

### Experimental native Wayland overlay

Requires a compositor advertising `zwlr_layer_shell_v1` version 4 or newer and the GTK3 Layer Shell runtime (`libgtk-layer-shell0` on Ubuntu). The library is loaded only on request. Quit any existing copy first, then run:

```sh
GDK_BACKEND=wayland LAZY_WAYLAND_LAYER=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 ./src-tauri/target/release/lazy-desktop
```

The renderer override is for the VirtualBox test environment; omit it if normal WebKit rendering works. Look for `[wayland] Layer shell enabled` in the terminal. If the library or protocol is unavailable the app reports the reason and uses the ordinary window instead.

Once the first selective input regions are ready, the overlay automatically pins to all four edges of the compositor-selected output. Turn off **Edit → Settings → Pin to monitor** for a centered 960 × 600 overlay. This applies for the session; the next fresh overlay launch starts pinned again. **Edit** intentionally captures the whole canvas until **Done**. A layer surface has no title bar or normal taskbar entry. Quit from the tray or **Edit → Settings → Quit Lazy Desktop**. Restart without `LAZY_WAYLAND_LAYER` for an ordinary window.

**Recovery:** If the toolbar is unavailable, run the same command a second time to return to the centered Interactive overlay. Tray and global shortcuts are not guaranteed. The current shortcut plugin can depend on XWayland; it is not a native GlobalShortcuts portal implementation. Keep a launch terminal available during testing.

## Build on Windows

Use Node.js 24 with npm, Rust stable MSVC, Visual Studio C++ build tools, the Windows SDK and WebView2. Run these commands from the repository root:

```powershell
npm ci
npm test
npm run test:terminal  # Headless Chrome or set CHROMIUM_PATH; mocked IPC and clipboard
npm run tauri build -- --no-bundle
cargo test --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
.\start.cmd
```

After editing either SVG in `assets/icons/`, run `npm run icons` to regenerate the desktop and tray icons in `src-tauri/icons/`, then rebuild. Normal builds use the checked-in icons.

Use `npm run tauri dev` for live edits. Quit the release copy first. Right-click the tray icon for **Recover** (fit the workspace on the primary monitor), **Interact**, **Hide/show**, **Edit**, **Shortcut settings** or **Quit**. Choose Ctrl+Shift+F9/F10, Ctrl+Alt+F9/F10 or Ctrl+Shift+F7/F8. The first key toggles interaction, the second toggles visibility. If registration fails at startup, use the tray to choose another pair.

## Controls

- To customize global shortcuts, open **Edit → Settings → Global shortcuts**. Type the combinations for **Interact / Release** and **Hide / Show** (for example, `Ctrl+Alt+K` and `Ctrl+Alt+H`) and select **Save**. To restore the defaults, choose the first preset and save. The three original presets also remain available from the tray.
- By default, press **Ctrl+Shift+F9** to interact. Click a note to type. Press **Esc** to release focus or **Ctrl+Shift+F10** to hide/show. Passive mode lets clicks through except on dedicated action buttons. After Release or Hide, activating Interact returns keyboard focus to the last visible editor, live terminal, web address or web page in the current workspace. Showing the overlay alone stays passive.
- Use **Widgets** to show or hide one widget or all of them. **Hide all** leaves the toolbar available. **Live** marks running terminals even when hidden. Use the maximize/restore button beside a widget (including Borderless) or double-click its title. Maximizing a hidden widget reveals it; restore keeps it visible at its original position and stacking order. Drag a widget by its dotted grip. Standard widgets have a lower-right resize grip in Interactive mode. Compact widgets use a shorter header without the resize grip. Borderless widgets show only the content.
- In **Widgets**, save the current visible set as a named **preset** (for example, Mapping or Trading). Applying it hides everything outside that set, including widgets added later. A **group** shows or hides only its members. Use the pencil to rename, change membership or delete either. Both are local to the workspace and leave the camera, layout and running sessions alone.
- Choose **Edit** to reveal all widgets, including hidden and borderless ones. Drag the header to move, use the lower-right grip to resize any frame, and select **Back** to send a widget behind the others. Change titles, frame style, visibility and opacity here. **×** removes a widget after confirmation. Choose **Settings** for the workspace theme and global shortcuts.
- In **Widgets**, use the padlock to lock or unlock a widget's position and size in Interactive or Edit mode. **Edit → Widgets** also lets you duplicate a widget as an unlocked copy or remove it with **×** after confirmation. Copied terminals start idle. Moving and resizing snap to screen edges, aligned edges and 12-unit gaps. Hold **Alt** while dragging to bypass snapping.
- In **Edit**, use **Undo** / **Redo** or **Ctrl+Z** / **Ctrl+Y** (also **Ctrl+Shift+Z**) outside text fields. Each workspace remembers up to 50 layout changes until quit. Undo won't remove a running terminal; stop it first. Restoring a removed terminal restores its frame, not the process or scrollback.
- Drag the grid to pan and scroll on it to zoom around the pointer. **Fit** brings all notes into view. The camera and relative widget positions survive restarting Lazy Desktop or resizing the overlay. Open the workspace menu to switch, create, rename or duplicate a layout. Duplicates start with independent widgets, not copies of running processes. **Done** returns to typing.
- Open the workspace menu and choose **Delete workspace**. Confirm to remove all its widgets and stop its running terminals. This cannot be undone. You must keep at least one workspace.
- Use the tray to quit. Notes, layout, camera and style are saved locally as a versioned document in `workspaces.sqlite3` in the application data directory. Text is not encrypted. Avoid storing secrets. Switching or hiding workspaces does not discard the mounted widgets.

Drag the **⠿ LD** handle to move the toolbar in interactive or edit mode. Double-click it to return to the top center. The position is saved locally across restarts.

## Widgets

In **Edit**, choose **Add widget** and select a widget or action button. Select **Done** to interact. Existing plain notes stay editable as before.

- **Terminal:** Select **Start shell** to open Windows PowerShell in your home folder without loading your PowerShell profile. In the terminal's **Settings**, choose a different shell (Command Prompt, WSL with an installed distribution, or an absolute path to a trusted executable without arguments). Enter an absolute working directory or leave it blank for home. For WSL use a Linux path such as `/mnt/c/projects`. Shell and directory changes apply on the next explicit start. Base font size changes immediately, independently of workspace zoom. These preferences are saved per widget.
- **Launch profiles:** In terminal **Settings**, enter arguments one per line (no surrounding quotes for paths with spaces). **Save as** creates a named snapshot shared across workspaces. Choose a profile and **Apply** to copy its settings into a widget, then review and explicitly **Start shell**. Applying, restoring and duplicating never launch a process. Profiles include appearance and clipboard preferences. Paths and arguments are stored in plain text; keep credentials out of them.
- **Appearance and input:** Change the font, colors, cursor or scrollback limit live. Reducing scrollback drops older lines. Copy on selection and right-click paste are opt-in; review clipboard contents before pasting into a shell. Use **Find** or **Ctrl+Shift+F** to search scrollback, **Enter** / **Shift+Enter** to move between matches, and **Esc** to return to the terminal. Search also works after exit until a new session starts.
- **Activity:** **Widgets** shows starting, live and ended sessions. **Unread** means output arrived while the terminal wasn't displayed. Showing it clears the marker. The workspace menu summarizes these counts for each workspace. Activity is not a task-completion or approval signal.
- **Terminal sessions:** You can run `hermes` in your shell if it is on your PATH. Escape goes to the focused terminal; use the global shortcut or **Release** to return to the other app. Hiding the overlay or changing workspaces leaves the shell running. `exit`, **Stop** followed by confirmation, removing the terminal or quitting the app ends the session. On restart the layout returns, not the running process. Terminal output isn't stored in the layout database. Shells and commands can still keep their own history. Run only commands you trust.
- **Interact / Release button** and **Hide button**: Drag the button face in Edit mode and resize from the bottom right. Select Done to use it. On Windows these buttons remain clickable when the rest of the overlay passes clicks through. Interact switches to Release when active. Hide hides everything, including the buttons; restore from the tray or with the visibility shortcut.
- **Markdown:** In Interactive mode, select **Edit** inside the widget to change its source, then **Preview** to render it. Select **Open file** to import a UTF-8 `.md`, `.markdown` or `.txt` file. Confirm before replacing existing text. Changes autosave to the workspace, not to the original file.
- **Web (Windows):** Open an HTTPS site by domain name or paste a local file URL such as `file:///C:/My%20Docs/index.html` into the address bar. Network shares are not supported. Use ← for Back and ↺ to reload. Release with the toolbar or global shortcut when a page has focus. The last URL, including its query and fragment, is saved in plain text; avoid sensitive links. Web widgets share a separate WebView2 profile without the app’s command bridge. Popups and downloads are disabled. After 10 continuous minutes hidden (including on another workspace or offscreen), a page closes to free memory. Showing it again reloads its last URL at the saved zoom, without Back history, scroll position or unsaved form data. Visible pages stay loaded even without input. Widget opacity does not apply to page content.
- **Clock:** Local time and date, updated by the minute.

## Canvas design

The canvas uses pointer capture and a shared CSS transform rather than React Flow. This workspace needs rectangles, not graph connections. A single coordinate system also makes it possible to pass visible widget bounds to Windows for interactive click routing. Edit mode uses the full monitor, including the strip reserved for the taskbar. No frame loop runs when idle. Compare separate windows if frame-time or input problems appear with the larger surface.

## Repository layout

- `src/` — React canvas, widgets, layout validation and styling.
- `src-tauri/` — Rust application, Windows integration, storage and Tauri configuration.
- `assets/icons/` — SVG artwork shown in this README and kept for future app icons.
- `tests/` — frontend layout tests. Rust tests live alongside the native modules.
- `.specs/` — behavior specifications. Use the [Spec Graph skill](https://github.com/LuizzDutra/skills/tree/main/spec-graph) to explore the [Web widget lifecycle](.specs/browser-idle/spec.yaml) as an interactive graph and see which tests cover the ten-minute timeout for hidden pages.
- `scripts/` — Windows measurement tools. See [testing and performance](docs/testing.md).
- `spikes/` — optional, Git-ignored experiments. The application builds without this directory. Give each runnable experiment its own Tauri identifier so it cannot take over the main instance or change your saved workspace.
