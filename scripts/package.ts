import { mkdirSync, rmSync, cpSync, chmodSync } from "node:fs";
import { resolve } from "node:path";
const build = Bun.spawn(["bun", "run", "build"], {
  stdout: "inherit",
  stderr: "inherit",
});
if (await build.exited) process.exit(1);
const root = resolve("dist/release/sql-explorer");
rmSync(resolve("dist/release"), { recursive: true, force: true });
mkdirSync(`${root}/lib`, { recursive: true });
cpSync("dist/main.js", `${root}/lib/main.js`);
cpSync("dist/worker.py", `${root}/lib/worker.py`);
const source = await Bun.file("package.json").json();
await Bun.write(`${root}/lib/package.json`, JSON.stringify(source, null, 2));
cpSync("bun.lock", `${root}/lib/bun.lock`);
const install = Bun.spawn(
  ["bun", "install", "--production", "--frozen-lockfile"],
  { cwd: `${root}/lib`, stdout: "inherit", stderr: "inherit" },
);
if (await install.exited) process.exit(1);
mkdirSync(`${root}/bin`);
await Bun.write(
  `${root}/bin/sql-explorer`,
  // Keep the launch directory, arguments and PID; do not preload development
  // plugins from the directory in which the user opens a database.
  '#!/usr/bin/env -S BUN_JSC_useDFGJIT=false bun --config=/dev/null\nimport "../lib/main.js";\n',
);
chmodSync(`${root}/bin/sql-explorer`, 0o755);
// Never copy a documentation tree: it can contain owner-only review artifacts.
// The only distribution documentation is this fixed, generated quick start.
await Bun.write(
  `${root}/README.txt`,
  [
    "DB Viewer — local read-only SQLite explorer",
    "Requires Bun 1.3+ and Python 3.10+ with SQLite 3.37+ on PATH.",
    'Run bin/sql-explorer or bin/sql-explorer "/path/to/your.sqlite".',
    "F1 Data · F2 Structure · F3 Relationships · F4 SQL · ? Help · q Quit",
    "Row search ignores ASCII case only. Refresh with r after external changes.",
    "",
  ].join("\n"),
);
const artifact = resolve(
  `dist/sql-explorer-${process.platform}-${process.arch}.tar.gz`,
);
const tar = Bun.spawn(
  ["tar", "-czf", artifact, "-C", resolve("dist/release"), "sql-explorer"],
  { stderr: "inherit", env: { ...process.env, COPYFILE_DISABLE: "1" } },
);
if (await tar.exited) process.exit(1);
console.log(
  `Packaged ${artifact}. Requires Bun 1.3+ and Python 3 with SQLite 3.37+.`,
);
