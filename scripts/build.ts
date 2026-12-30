import solidPlugin from "@opentui/solid/bun-plugin";

const result = await Bun.build({
  entrypoints: ["src/launch/main.tsx"],
  outdir: "dist",
  target: "bun",
  plugins: [solidPlugin],
  external: ["@opentui/core", "@opentui/core/*"],
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exitCode = 1;
} else {
  console.log(
    `Built dist/main.js; native OpenTUI remains a pinned runtime dependency.`,
  );
}

if (result.success)
  await Bun.write("dist/worker.py", Bun.file("src/database/worker.py"));
