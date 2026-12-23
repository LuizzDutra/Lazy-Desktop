# 001 · Can a desktop window behave like a game overlay?

One transparent Tauri 2 work-area surface with a React canvas. Windows is the test target. No game hooks, capture, process inspection by the overlay, or input automation. No Hermes connection yet.

## Build on Windows

Use Node/npm, Rust stable MSVC, Visual Studio C++ build tools, the Windows SDK and WebView2. From this directory:

```powershell
npm ci
node --test tests/layout.test.mjs
npm run tauri build -- --no-bundle
cargo test --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
..\..\start.cmd
```

Use `npm run tauri dev` for live edits. Quit the release copy first. Right-click the tray icon for **Recover** (fit the workspace on the primary monitor), **Interact**, **Hide/show**, **Edit**, **Shortcut settings** or **Quit**. Choose Ctrl+Shift+F9/F10, Ctrl+Alt+F9/F10 or Ctrl+Shift+F7/F8. The first key toggles interaction, the second toggles visibility. If registration fails at startup, use the tray to choose another pair.

## Try it

- Press **Ctrl+Shift+F9** to interact. Click a note to type. Press **Esc** to release focus or **Ctrl+Shift+F10** to hide/show. Passive mode lets clicks through everywhere.
- Choose **Edit** to arrange your workspace. Drag a note by its dotted grip to bring it forward, pull the lower-right handle to resize, or choose **Back** to send it behind other notes. Change the title, opacity or theme. **×** removes a note after confirmation.
- Drag the grid to pan and scroll on it to zoom around the pointer. **Fit** brings all notes into view. The camera and relative widget positions survive restarting Lazy Desktop or resizing the overlay. Use the workspace selector to switch layouts and **New workspace** to create one. **Done** returns to typing.
- Use the tray to quit. Notes, layout, camera and style are saved locally as a versioned document in `workspaces.sqlite3` in the application data directory. Text is not encrypted. Avoid storing secrets. Switching or hiding workspaces does not discard the mounted widgets.

Drag the **⠿ LD** handle to move the toolbar in interactive or edit mode. Double-click it to return to the top center. The position is saved locally across restarts.

## Widgets

In **Edit**, choose **+ Add widget** and select a widget or action button. Select **Done** to interact. Existing plain notes stay editable as before.

- **Terminal:** Select **Start shell** to open a local PowerShell session on Windows. It starts in your home folder without loading your PowerShell profile. You can run `hermes` there if it is on your PATH. Escape goes to the focused terminal; use the global shortcut or **Release** to return to the other app. Hiding the overlay or changing workspaces leaves the shell running. `exit`, **Stop** followed by confirmation, removing the terminal or quitting the app ends the session. On restart the layout returns, not the running process. Terminal output isn't stored in the layout database. Shells and commands can still keep their own history. Run only commands you trust.
- **Interact / Release button** and **Hide button**: Drag the button face in Edit mode and resize from the bottom right. Select Done to use it. On Windows these buttons remain clickable when the rest of the overlay passes clicks through. Interact switches to Release when active. Hide hides everything, including the buttons; restore from the tray or with the visibility shortcut.
- **Markdown:** Select **Open file** to import a UTF-8 `.md`, `.markdown` or `.txt` file. Confirm before replacing existing text. Changes autosave to the workspace, not to the original file.
- **Clock:** Local time and date, updated by the minute.

## Canvas design

The canvas uses pointer capture and a shared CSS transform rather than React Flow. This workspace needs rectangles, not graph connections. A single coordinate system also makes it possible to pass visible widget bounds to Windows for interactive click routing. Edit mode uses the full monitor, including the strip reserved for the taskbar. No frame loop runs when idle. Compare separate windows if frame-time or input problems appear with the larger surface.

## PoE 2 field test

Use borderless fullscreen. From a safe location, repeat the steps above. Check that Escape returns keyboard control without another click. Compare the same stationary scene with the overlay closed, passive and hidden. Warm up first, keep graphics settings and frame cap fixed, and record frame time and FPS from the game's own display for 60 seconds per run. Repeat in reverse order. Don't infer game performance from overlay CPU alone.

## Runtime regression checks

The highlighted borders indicate keyboard focus, not just permission to interact. Leave the panel interactive, switch from one external window to another, click back into the panel and type. Release with Escape, the interaction shortcut, then hide in separate runs. In each case the last external window should receive focus. If you release while another window already has focus, it must keep it.

Choose **Edit** to move a note without editing text. **Done** returns to interactive mode. Launching a second copy should recover the existing panel on the primary monitor in passive mode, without clearing the note or resetting the saved camera and widget positions.

## Verdict: PARTIAL

The original Windows spike passed two mode tests. Over a controlled desktop window, a click reached the window underneath, both Escape and the toggle restored foreground focus, and hide/show returned to click-through. Two observed hotkey-to-foreground checks took 30 and 24 ms including polling, not a render benchmark. The controlled window needed an actual foreground click for a reliable focus test.

In a PoE 2 playtest the player saw no noticeable FPS change. The frame-time graph suggested a possible 0.5–1 ms increase and brief spikes of about 2 ms when switching modes or hiding/showing the overlay. These are estimates, not a controlled comparison. Over 60.03 seconds, the overlay and six WebView2 processes used 0.2% of machine CPU and averaged 372.3 MB combined working set (373.5 MB peak).

The player confirmed both the keyboard focus indicator and focus restoration across applications in PoE 2. With 70 notes open on the work-area canvas, the player reported frame times comparable to the original panel while stationary. The only noticeable change was during panning. This was a playtest, not a controlled benchmark. Physical monitor removal, mixed-DPI hardware and other operating systems remain unverified.