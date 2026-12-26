# Testing Lazy Desktop

From the repository root, run `npm test` and `npm run build` for the frontend. Check the native code with:

```powershell
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
cargo clippy --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol -- -D warnings
```

Follow the [build and controls guide](../README.md) before running the desktop checks.

## X11 / XWayland keyboard routing regression

Start the [experimental transparent window](../README.md#experimental-transparent-x11-window) with a disposable workspace. Confirm automatic pinning, add an Interact / Release button and leave a plain note visible. Use actual pointer presses, not accessibility actions: KWin decides whether the window accepts keyboard input on the press, before WebKit sends the click.

1. Click the note and type `a`. Click the action widget to release. Check that the toolbar disappears and the note passes clicks through.
2. Click the same widget to interact. Without clicking another application or using any shortcut, click at the end of the note and type `b`. Repeat Release → Interact and type `c`. Verify the note actually contains `abc`. A caret, a GTK active-window flag or `_NET_WM_STATE_FOCUSED` alone is not evidence of keyboard delivery.
3. Release, focus another application's text editor and use the global interaction shortcut. Check that typing still goes to that editor until a widget is explicitly selected. Remove the action widget and verify Passive has no clickable areas.

## Wayland layer-shell regression

In a disposable profile on a compatible compositor, put a fullscreen application with a text field behind the [native preview](../README.md#experimental-native-wayland-overlay). Confirm the startup message names layer shell. A layer surface is not an X11 window: use actual clicks and keystrokes, not `xprop`.

1. Confirm it starts pinned without taking keyboard focus. Click a gap and type into the fullscreen application. The overlay should remain visible. Click a note and type into it. Verify **Edit** catches gap clicks and **Done** restores click-through.
2. Release while the note is focused. Without clicking elsewhere, verify the next key reaches the underlying application. Click through the note, then repeat the action-button regression above. If shortcuts work, Interact via shortcut should leave keyboard focus outside until you click a widget.
3. Hide, then Show. Check that only passive action buttons receive clicks. Launch a second copy and verify the overlay returns to its centered size and stays there. Toggle **Edit → Settings → Pin to monitor** both ways and confirm **Quit Lazy Desktop** closes the app from Settings. Neither control should appear on the main toolbar.
4. Repeat in an F11 browser and with fullscreen video. Record compositor, output scale, display backend and whether the focused application is native Wayland or XWayland. The initial nested KWin test used a fullscreen native GTK window, not a browser or game.

## Measure the overlay

With one copy running, run `./scripts/measure.ps1 -Seconds 60` in PowerShell from the repository root. Repeat in passive and hidden modes. Compare machine CPU and combined working set, including WebView2. Shared pages may be counted more than once. This does not measure game FPS.

## PoE 2 field test

Use borderless fullscreen. From a safe location, repeat the controls in the guide. Check that Escape returns keyboard control without another click. Compare the same stationary scene with the overlay closed, passive and hidden. Warm up first, keep graphics settings and frame cap fixed, and record frame time and FPS from the game's own display for 60 seconds per run. Repeat in reverse order. Don't infer game performance from overlay CPU alone.

## Runtime regression checks

The highlighted borders indicate keyboard focus, not just permission to interact. Leave the panel interactive, switch from one external window to another, click back into the panel and type. Release with Escape, the interaction shortcut, then hide in separate runs. In each case the last external window should receive focus. If you release while another window already has focus, it must keep it.

Choose **Edit** to move a note without editing text. **Done** returns to interactive mode. Launching a second copy should recover the existing panel on the primary monitor in passive mode, without clearing the note or resetting the saved camera and widget positions.

## Toolbar and widget frames

Use an isolated Windows build with a distinct Tauri identifier and target directory. Check the identifier in the binary before starting it. If your usual app owns the shortcuts, use the test instance’s tray menu.

1. In Edit, open **Add widget**. Use the arrow keys and Enter to add Markdown. Press **Done**. Choose **Edit** inside the widget, type a heading, then choose **Preview**. Verify the heading after a restart.
2. Check that the move grip appears only in Interactive mode, centered on the same row as the icon, title and controls. Drag the header in Edit and confirm that Passive passes clicks through. At 80% zoom, resize a Standard widget in Interactive mode. The corner should follow the pointer. Switch to Compact and verify that the header is shorter and the resize grip disappears. Switch to Borderless and verify that the header disappears too. Edit must expose a working resize handle for every style.
3. Add Hide and Interact / Release. Neither should have a title bar, frame selector or footer. Resize in Edit, drag by the whole face in Interactive, then click without dragging. Verify the exposed parts respond in Passive while covered parts do not.
4. Start a terminal, maximize it, restore it, and hide and reveal it through **Widgets**. Verify the shell and the original position survive. Duplicate the workspace and verify the new terminal is idle.
5. Move the toolbar over a loaded Web page. Check menu clicks, Escape, global shortcut settings and focus return. A menu must close before Escape releases the overlay. Repeat on a narrow screen.

## Earlier Windows playtests

The original Windows spike passed two mode tests. Over a controlled desktop window, a click reached the window underneath, both Escape and the toggle restored foreground focus, and hide/show returned to click-through. Two observed hotkey-to-foreground checks took 30 and 24 ms including polling, not a render benchmark. The controlled window needed an actual foreground click for a reliable focus test.

In a PoE 2 playtest the player saw no noticeable FPS change. The frame-time graph suggested a possible 0.5–1 ms increase and brief spikes of about 2 ms when switching modes or hiding/showing the overlay. These are estimates, not a controlled comparison. Over 60.03 seconds, the overlay and six WebView2 processes used 0.2% of machine CPU and averaged 372.3 MB combined working set (373.5 MB peak).

The player confirmed both the keyboard focus indicator and focus restoration across applications in PoE 2. With 70 notes open on the work-area canvas, the player reported frame times comparable to the original panel while stationary. The only noticeable change was during panning. This was a playtest, not a controlled benchmark. Physical monitor removal, mixed-DPI hardware and other operating systems remain unverified.