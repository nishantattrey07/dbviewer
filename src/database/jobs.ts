import { validResponse } from "./contract";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import type { Request, OpenResult } from "./protocol";
export class DatabaseJobs {
  private child?: ReturnType<typeof Bun.spawn>;
  private retiring?: Promise<unknown>;
  private serial = 0;
  private generation = 0;
  private pending?: {
    op: string;
    id: number;
    resolve: (value: any) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  };
  private path?: string;
  private fileId?: string;
  private closed = false;
  readonly workerPath: string;
  get pid() {
    return this.child?.pid;
  }
  get busy() {
    return !!this.pending;
  }
  constructor(
    workerPath = resolve(import.meta.dir, "worker.py"),
    private readonly deadlineMs = 30000,
  ) {
    this.workerPath = workerPath;
  }
  private spawn() {
    if (this.closed) throw new Error("Executor is closed");
    const child = Bun.spawn(
      [process.env.SQL_EXPLORER_PYTHON ?? "python3", "-u", this.workerPath],
      { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
    );
    this.child = child;
    void this.read(child);
    const diagnostics = (async () => {
      let tail = "";
      for await (const bytes of child.stderr as ReadableStream<Uint8Array>)
        tail = (tail + new TextDecoder().decode(bytes)).slice(-2000);
      return tail;
    })().catch(() => "");
    void child.exited.then(async (code) => {
      const detail = (await diagnostics).trim().slice(-2000);
      if (this.child !== child) return;
      this.child = undefined;
      this.fail(
        new Error(
          `Database executor exited (${code})${detail ? `: ${detail}` : ""}`,
        ),
      );
    });
  }
  private fail(error: Error) {
    const p = this.pending;
    this.pending = undefined;
    if (p) {
      clearTimeout(p.timer);
      p.reject(error);
    }
  }
  private async read(child: ReturnType<typeof Bun.spawn>) {
    let buffered = "";
    const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (chunk.value.some((byte) => byte > 127))
          throw new Error("Invalid non-ASCII executor frame");
        buffered += decoder.decode(chunk.value, { stream: true });
        if (buffered.length > 16 * 1024 * 1024)
          throw new Error("Executor response exceeded limit");
        let end;
        while ((end = buffered.indexOf("\n")) >= 0) {
          const line = buffered.slice(0, end);
          buffered = buffered.slice(end + 1);
          const msg = JSON.parse(line);
          if (
            !msg ||
            !Number.isSafeInteger(msg.id) ||
            !Number.isSafeInteger(msg.generation)
          )
            throw new Error("Invalid executor response envelope");
          const p = this.pending;
          if (
            this.child !== child ||
            msg.generation !== this.generation ||
            !p ||
            msg.id !== p.id
          )
            continue;
          if (
            line.length + 1 > (p.op === "page" ? 2 : 16) * 1024 * 1024 ||
            (typeof msg.error !== "string" && !validResponse(p.op, msg.result))
          )
            throw new Error("Invalid or oversized executor response: " + p.op);
          this.pending = undefined;
          clearTimeout(p.timer);
          typeof msg.error === "string"
            ? p.reject(new Error(msg.error))
            : p.resolve(msg.result);
        }
      }
    } catch (error) {
      if (this.child === child) {
        await this.reset((error as Error).message);
      }
    }
  }
  private send<T>(request: Request): Promise<T> {
    if (this.pending)
      return Promise.reject(new Error("Database is busy; cancel or wait"));
    if (!this.child) this.spawn();
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        void this.cancel("Database operation timed out");
      }, this.deadlineMs);
      this.pending = { op: request.op, id, resolve, reject, timer };
      try {
        const line =
          JSON.stringify({ ...request, id, generation: this.generation }) +
          "\n";
        if (Buffer.byteLength(line) > 16 * 1024 * 1024)
          throw new Error("Request exceeds 16 MiB limit");
        (this.child!.stdin as Bun.FileSink).write(line);
      } catch (error) {
        this.fail(error as Error);
      }
    });
  }
  async open(path: string): Promise<OpenResult> {
    return this.connect(path);
  }
  private async connect(path: string, expectedFileId?: string, replaced = false): Promise<OpenResult> {
    const expected = this.generation + 1;
    await this.reset();
    if (this.generation !== expected) throw new Error("Open cancelled");
    try {
      const result = await this.send<OpenResult>({ op: "open", path, expectedFileId, replaced });
      this.path = result.path;
      this.fileId = result.fileId;
      return result;
    } catch (error) {
      if (this.generation === expected) await this.reset("Open failed");
      throw error;
    }
  }
  async request<T>(request: Request): Promise<T> {
    if (!this.path) throw new Error("No database open");
    // Cancellation rejects the old request immediately, but its process may
    // still own memory or file handles. Never spawn its successor before exit.
    if (this.retiring) {
      const generation = this.generation;
      await this.retiring;
      if (generation !== this.generation || this.closed) throw new Error("Read cancelled");
    }
    if (!this.child) {
      if (this.replaced()) throw new Error("Database file replaced; refresh");
      const generation = this.generation;
      let opened: OpenResult;
      try {
        opened = await this.send<OpenResult>({ op: "open", path: this.path, expectedFileId: this.fileId });
      } catch (error) {
        if (generation === this.generation) await this.reset("Reopen failed");
        throw error;
      }
      if (generation !== this.generation) throw new Error("Read cancelled");
      if (opened.fileId !== this.fileId) {
        await this.reset("File replaced");
        throw new Error("Database file replaced; refresh");
      }
    }
    return this.send<T>(request);
  }
  private async reset(reason = "Cancelled") {
    this.generation++;
    this.fail(new Error(reason));
    const child = this.child;
    this.child = undefined;
    if (child) {
      this.retiring = child.exited;
      child.kill("SIGKILL");
    }
    const retiring = this.retiring;
    if (retiring) {
      await retiring;
      if (this.retiring === retiring) this.retiring = undefined;
    }
  }
  async cancel(reason = "Cancelled") {
    await this.reset(reason);
  }
  private replaced() {
    if (!this.path || !this.fileId) return false;
    const st = statSync(this.path, { bigint: true });
    return this.fileId !== `${st.dev}:${st.ino}`;
  }
  async refresh(): Promise<OpenResult> {
    if (!this.path) throw new Error("No database open");
    const st = statSync(this.path, { bigint: true });
    const expected = `${st.dev}:${st.ino}`;
    const replaced = expected !== this.fileId;
    if (replaced) {
      // A nonempty WAL can belong to the old main file. Do not join them.
      const wal = statSync(this.path + "-wal", { throwIfNoEntry: false });
      if (wal?.size)
        throw new Error(
          "Database file replaced with an active WAL; refresh after the owner checkpoints it",
        );
    }
    return this.connect(this.path, expected, replaced);
  }
  async close() {
    this.closed = true;
    await this.reset("Application closed");
  }
}
