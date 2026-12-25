import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(import.meta.resolve("@tauri-apps/cli/tauri.js"));
const temp = mkdtempSync(join(tmpdir(), "lazy-desktop-icons-"));

function generate(source, output, ...args) {
  execFileSync(process.execPath, [cli, "icon", source, "-o", output, ...args], {
    stdio: "inherit",
  });
}

try {
  const app = join(temp, "app");
  const tray = join(temp, "tray");
  generate("assets/icons/lazy-lua.svg", app);
  generate("assets/icons/lazy-lua-tray.svg", tray, "--png", "32");

  // Skip Tauri's Android and iOS subdirectories.
  for (const entry of readdirSync(app, { withFileTypes: true })) {
    if (entry.isFile()) {
      copyFileSync(join(app, entry.name), join("src-tauri/icons", entry.name));
    }
  }
  copyFileSync(join(tray, "32x32.png"), "src-tauri/icons/tray.png");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
