import { createCliRenderer } from "@opentui/core";
import { render } from "@opentui/solid";
import { Shell } from "../tui/Shell";
import { Explorer } from "../session/explorer";
import { DatabaseJobs } from "../database/jobs";
import { resolve } from "node:path";
import { existsSync, writeSync } from "node:fs";
import { theme } from "../tui/theme";

if (process.argv.includes("--help")) {
  console.log(
    "SQLite explorer\n\nUsage: bun run start [database.sqlite]\n\no open · r refresh · [ ] / F1–F4 views · ←→ panels · / search · e SQL edit · Ctrl+Enter Run · ? help · q / Ctrl+C exit\nRequires Bun and Python 3. Read-only.",
  );
  process.exit(0);
}
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error(
    "The explorer needs an interactive terminal. Run: bun run start",
  );
  process.exit(1);
}

const worker = existsSync(resolve(import.meta.dir, "worker.py"))
  ? resolve(import.meta.dir, "worker.py")
  : resolve(import.meta.dir, "../database/worker.py");
const explorer = new Explorer(new DatabaseJobs(worker));
const file = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
let renderer: Awaited<ReturnType<typeof createCliRenderer>> | undefined;
let stopping = false;
let originalBackground: string | null = null;
const writeBackground = (color: string) => writeSync(1, `]11;${color}`);
const restoreBackground = () => {
  if (originalBackground) {
    writeBackground(originalBackground);
    originalBackground = null;
  }
};
function shutdown(code: number) {
  if (stopping) return;
  stopping = true;
  renderer?.destroy();
  void explorer.close();
  process.exitCode = code;
}
const onTerm = () => shutdown(143);
const onInterrupt = () => shutdown(130);
process.on("SIGTERM", onTerm);
process.on("SIGINT", onInterrupt);
try {
  renderer = await createCliRenderer({
    screenMode: "alternate-screen",
    exitOnCtrlC: false,
    consoleMode: "disabled",
    backgroundColor: theme.background,
    useMouse: true,
    targetFps: 30,
    onDestroy: restoreBackground,
  });
  renderer.on("destroy", () => {
    process.off("SIGTERM", onTerm);
    process.off("SIGINT", onInterrupt);
  });
  // Snapshot before changing the host surface; unknown backgrounds stay untouched.
  // OSC 11 is a best-effort host request, not proof of terminal setter support.
  if (process.env.TERM_PROGRAM === "Apple_Terminal") {
    const colors = await renderer.getPalette({ size: 0, timeout: 150 });
    if (
      !stopping &&
      colors.defaultBackground &&
      /^#[0-9a-f]{6}$/i.test(colors.defaultBackground)
    ) {
      originalBackground = colors.defaultBackground;
      writeBackground(theme.background);
    }
  }
  if (stopping) process.exit(process.exitCode ?? 0);
  if (file) void explorer.open(file);
  render(
    () => <Shell explorer={explorer} onQuit={() => shutdown(0)} />,
    renderer,
  );
} catch (error) {
  shutdown(1);
  console.error("Unable to start the terminal explorer:", error);
}
