import { mkdtempSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Value } from "../database/protocol";
export function contentBytes(value: Value): {
  bytes: Buffer;
  extension: string;
} {
  if (!("value" in value) || value.kind === "integer" || value.kind === "real")
    throw new Error("This value is not image/document content");
  if (value.invalidEncoding) throw new Error("File preview unavailable: invalid text encoding");
  if (value.truncated)
    throw new Error(
      "Value exceeds 1 MiB; export outside this viewer to retain complete bytes",
    );
  if (value.kind === "text" && value.encoding && value.encoding !== "UTF-8")
    throw new Error(
      "File preview requires binary data or UTF-8 text. This text uses " +
        value.encoding,
    );
  const bytes =
    value.kind === "blob"
      ? Buffer.from(value.value, "base64")
      : Buffer.from(value.value);
  if (bytes.length !== value.bytes || bytes.length > 1048576)
    throw new Error("File preview requires a complete value of at most 1 MiB");
  const extension = bytes
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? "png"
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      ? "jpg"
      : bytes.subarray(0, 5).toString() === "%PDF-"
        ? "pdf"
        : "";
  if (!extension)
    throw new Error(
      "System preview supports PNG, JPEG and PDF signatures. Other values remain inspectable as raw text/hex.",
    );
  return { bytes, extension };
}
async function launchSystemViewer(path: string) {
  const p = Bun.spawn(["/usr/bin/open", path], {
    stdout: "ignore",
    stderr: "pipe",
  });
  const diagnostics = new Response(p.stderr).text();
  if (await p.exited) throw new Error(await diagnostics);
  await diagnostics;
}
export class ContentViewer {
  private dirs: string[] = [];
  constructor(
    private launch: (path: string) => Promise<void> = launchSystemViewer,
  ) {}
  async open(value: Value) {
    // Only the production launcher requires macOS. A caller supplying its
    // own launcher can exercise byte preservation and cleanup on other hosts.
    if (this.launch === launchSystemViewer && process.platform !== "darwin")
      throw new Error("System viewer currently supports macOS");
    if (this.dirs.length >= 32)
      throw new Error(
        "32 preview files open; restart the explorer to release them",
      );
    const { bytes, extension } = contentBytes(value);
    const dir = mkdtempSync(join(tmpdir(), "sql-explorer-preview-"));
    this.dirs.push(dir);
    const path = join(dir, `value.${extension}`);
    try {
      await Bun.write(path, bytes);
      chmodSync(path, 0o600);
      await this.launch(path);
      return path;
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      this.dirs = this.dirs.filter((d) => d !== dir);
      throw error;
    }
  }
  close() {
    for (const dir of this.dirs) rmSync(dir, { recursive: true, force: true });
    this.dirs = [];
  }
}
