# Lazy Desktop

Windows-first desktop overlay experiment. Start with the [Phase 0 spike](spikes/001-overlay/README.md).

From PowerShell in this directory, run the local build with `./start.cmd`. For a fresh checkout, build the spike first.

## Measure the overlay

With one copy running, run `./scripts/measure.ps1 -Seconds 60` in PowerShell from this directory. Repeat in passive and hidden modes. Compare machine CPU and combined working set, including WebView2. Shared pages may be counted more than once. This does not measure game FPS.
