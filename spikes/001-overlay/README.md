# 001 · Can a desktop window behave like a game overlay?

One transparent Tauri 2 panel with a React scratchpad. Windows is the test target. No game hooks, capture, process inspection by the overlay, or input automation. No Hermes connection yet.

## Build on Windows

Use Node/npm, Rust stable MSVC, Visual Studio C++ build tools, the Windows SDK and WebView2. From this directory:

```powershell
npm ci
npm run tauri build -- --no-bundle
cargo test --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
..\..\start.cmd
```

Use `npm run tauri dev` for live edits. Quit the release copy first so it releases both global shortcuts.

## Try it

- Start in passive mode. Click through the panel into a window underneath it.
- Press **Ctrl+Shift+F9** to interact. Drag the title, click in the note and type. **Esc** or the same shortcut releases focus. Windows can deny foreground activation; if you switched manually, the overlay shouldn't steal focus back.
- **Ctrl+Shift+F10** hides or shows the same panel. Showing it this way always returns to passive mode. Notes live in memory, not on disk.
- To quit, enter interactive mode and click **×**.

## PoE 2 field test

Use borderless fullscreen. From a safe location, repeat the steps above. Check that Escape returns keyboard control without another click. Compare the same stationary scene with the overlay closed, passive and hidden. Warm up first, keep graphics settings and frame cap fixed, and record frame time and FPS from the game's own display for 60 seconds per run. Repeat in reverse order. Don't infer game performance from overlay CPU alone.

## Verdict: PARTIAL

The Windows release passed two mode tests. Over a controlled desktop window, a click reached the window underneath, both Escape and the toggle restored foreground focus, and hide/show returned to click-through. Two observed hotkey-to-foreground checks took 30 and 24 ms including polling, not a render benchmark. The controlled window needed an actual foreground click for a reliable focus test.

In a PoE 2 playtest the player saw no noticeable FPS change. The frame-time graph suggested a possible 0.5–1 ms increase and brief spikes of about 2 ms when switching modes or hiding/showing the overlay. These are estimates, not a controlled comparison. Over 60.03 seconds, the overlay and six WebView2 processes used 0.2% of machine CPU and averaged 372.3 MB combined working set (373.5 MB peak).

Multi-application focus handling still needs validation before expanding to a full canvas. Other operating systems and fullscreen-sized surfaces remain untested.
