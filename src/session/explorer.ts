import { open, unlink } from "node:fs/promises";
import { serializeRecords } from "../content/records";
import type { DataDestination } from "../relationships/records";
import { relationActions } from "../relationships/model";
import { ContentViewer } from "../content/viewer";
import { DatabaseJobs } from "../database/jobs";
import type {
  DBObject,
  SourceRead,
  Page,
  Result,
  Value,
  OpenResult,
  ForeignKey,
  Request,
} from "../database/protocol";
import type { ColumnFilter } from "../database/filters";
export interface Context {
  field?: string;
  filters?: ColumnFilter[];
  table: string;
  offset: number;
  boundaries?: number[];
  columnOffset?: number;
  sort?: string;
  desc?: boolean;
  search: string;
  relation?: { revision?: string; [key: string]: unknown };
  returnKey?: Value[];
  returnRevision?: string;
  selected?: number;
  viewport?: { x: number; y: number };
}
export interface State {
  catalogId?: string;
  path: string;
  sqlite: string;
  objects: DBObject[];
  structureName?: string;
  structureColumn?: string;
  schemaTrail?: { name: string; column: string }[];
  catalogStale?: boolean;
  context: Context;
  page?: Page;
  selected: number;
  query?: Result & { revision: string };
  execution?: {
    sql: string;
    outcome: "running" | "completed" | "failed" | "cancelled";
    previews?: boolean;
  };
  queryWarning?: string;
  presentationFailed?: boolean;
  queryStale: boolean;
  value?: Value;
  status: string;
  busy: boolean;
  history: Context[];
}
function completeKey(key: Value[] | undefined): boolean {
  return (
    !!key?.length &&
    key.every((v) => v.kind !== "null" && !("truncated" in v && v.truncated))
  );
}

async function writeSystemClipboard(text: string) {
  const p = Bun.spawn(["/usr/bin/pbcopy"], {
    stdin: "pipe",
    stderr: "pipe",
  });
  p.stdin.write(text);
  p.stdin.end();
  if (await p.exited) throw new Error("Clipboard command failed");
  const check = Bun.spawn(["/usr/bin/pbpaste", "-Prefer", "txt"], {
    stdout: "pipe",
  });
  const copied = await new Response(check.stdout).arrayBuffer();
  if ((await check.exited) || !Buffer.from(copied).equals(Buffer.from(text)))
    throw new Error("Clipboard could not preserve the complete value");
}

export class Explorer {
  state: State = {
    path: "",
    sqlite: "",
    objects: [],
    context: { table: "", offset: 0, search: "" },
    selected: 0,
    queryStale: false,
    status: "Ready · no database connected",
    busy: false,
    history: [],
  };
  private viewer = new ContentViewer();
  private version = 0;
  private inspectionIntent = 0;
  private viewportReader?: () => { x: number; y: number };
  private lastViewport = { x: 0, y: 0 };
  bindViewport(reader: () => { x: number; y: number }) {
    this.viewportReader = reader;
    return () => {
      if (this.viewportReader === reader) {
        this.lastViewport = reader();
        this.viewportReader = undefined;
      }
    };
  }
  private listeners = new Set<(state: State) => void>();
  constructor(
    readonly jobs = new DatabaseJobs(),
    private readonly writeClipboard: (
      text: string,
    ) => Promise<void> = writeSystemClipboard,
  ) {}
  subscribe(listener: (state: State) => void) {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private observeRevision(revision?: string): Partial<State> {
    return revision &&
      this.state.query &&
      revision !== this.state.query.revision
      ? {
          queryStale: true,
          queryWarning: "Historical result · database revision changed",
        }
      : {};
  }
  private update(patch: Partial<State>) {
    if (patch.page && patch.queryStale === undefined)
      Object.assign(patch, this.observeRevision(patch.page.revision));
    const execution = this.state.execution;
    if (
      execution?.outcome === "running" &&
      patch.busy === false &&
      !patch.execution
    )
      patch.execution = { sql: execution.sql, outcome: "failed" };
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }
  private async job<T>(
    label: string,
    work: () => Promise<T>,
    apply: (value: T) => void,
    deadlineAt = performance.now() + 30000,
  ) {
    if (this.state.busy) return;
    const v = ++this.version;
    this.update({ busy: true, status: label, value: undefined });
    const deadline = setTimeout(
      () => {
        if (this.version !== v) return;
        this.version++;
        void this.jobs.cancel();
        this.update({
          busy: false,
          status: "Operation timed out; retry or refresh",
        });
      },
      Math.max(0, deadlineAt - performance.now()),
    );
    try {
      const result = await work();
      if (v === this.version) {
        apply(result);
        this.update({ busy: false });
      }
    } catch (error) {
      if (v === this.version)
        this.update({
          busy: false,
          status: (error as Error).message,
          ...(/database (changed|file replaced)/i.test((error as Error).message) ? { catalogStale: true } : {}),
          ...(/database (changed|file replaced)/i.test(
            (error as Error).message,
          ) && this.state.query
            ? {
                queryStale: true,
                queryWarning: "Historical result · refresh required",
              }
            : {}),
        });
    } finally {
      clearTimeout(deadline);
    }
  }
  async open(path: string) {
    const deadlineAt = performance.now() + 30000;
    let opened = false;
    await this.job(
      "Opening database…",
      () => this.jobs.open(path),
      (result) => {
        this.applyOpen(result);
        opened = true;
      },
      deadlineAt,
    );
    if (opened) await this.load(this.state.context, false, false, deadlineAt);
  }
  private applyOpen(result: OpenResult) {
    const table =
      result.objects.find((t) => t.name === this.state.context.table)?.name ??
      result.objects.find((o) => !o.diagnostic)?.name ??
      result.objects[0]?.name ??
      "";
    this.update({
      path: result.path,
      catalogId: result.catalogId,
      sqlite: result.sqlite,
      catalogStale: false,
      structureName: undefined, structureColumn: undefined, schemaTrail: [],
      objects: [...result.objects, ...(result.internalObjects ?? [])],
      context: { table, offset: 0, search: "" },
      page: undefined,
      selected: 0,
      query: undefined,
      execution: undefined,
      queryWarning: undefined,
      presentationFailed: false,
      queryStale: false,
      history: [],
      status: !result.objects.length
        ? "Empty database · no user tables or views"
        : `Opened · SQLite ${result.sqlite} · read-only`,
    });
  }
  async load(
    context = this.state.context,
    remember = false,
    returning = false,
    deadlineAt = performance.now() + 30000,
  ) {
    if (!context.table && !this.state.objects.some((o) => o.name === ""))
      return;
    const staleRelation =
      returning &&
      context.relation &&
      context.relation.revision !== this.state.page?.revision;
    if (staleRelation)
      context = {
        ...context,
        relation: undefined,
        offset: 0,
        selected: 0,
        boundaries: [],
        viewport: undefined,
        returnKey: undefined,
      };
    const previous = {
      ...this.state.context,
      selected: this.state.selected,
      returnKey: this.state.page?.identities[this.state.selected],
      returnRevision: this.state.page?.revision,
      viewport: this.viewportReader?.() ?? this.lastViewport,
    };
    await this.job(
      "Reading rows…",
      () =>
        this.jobs.request<Page>({
          op: "page",
          table: context.table,
          offset: context.offset,
          positionRevision: returning
            ? context.returnRevision
            : this.state.page?.revision,
          columnOffset: context.columnOffset,
          search: context.search,
          filters: context.filters,
          sort: context.sort,
          desc: context.desc,
          relation: context.relation,
          revision: context.relation?.revision,
          catalogId: this.state.catalogId,
        }),
      (page) => {
        const restored =
          returning &&
          context.returnRevision === page.revision &&
          completeKey(context.returnKey)
            ? page.identities.findIndex(
                (k) => JSON.stringify(k) === JSON.stringify(context.returnKey),
              )
            : -1;
        const reset = returning && restored < 0;
        const { returnKey, returnRevision, ...active } = context;
        const lost =
          this.state.page && this.state.page.revision !== page.revision;
        const history = returning
          ? this.state.history.slice(0, -1)
          : remember
            ? [...this.state.history.slice(-63), previous]
            : this.state.history;
        this.update({
          structureName: undefined, structureColumn: undefined, schemaTrail: [],
          context: {
            ...active,
            field:
              !reset &&
              active.field !== undefined &&
              page.columns.includes(active.field)
                ? active.field
                : undefined,
            offset: page.offset,
            columnOffset: page.columnOffset ?? 0,
            viewport: reset || lost ? undefined : active.viewport,
            boundaries:
              page.offset !== context.offset ||
              (returning ? context.returnRevision !== page.revision : lost)
                ? []
                : active.boundaries,
          },
          page,
          selected: returning
            ? Math.max(0, restored)
            : Math.min(
                lost ? 0 : (context.selected ?? 0),
                Math.max(0, page.rows.length - 1),
              ),
          history,
          status: page.diagnostic
            ? `Object unavailable · ${page.diagnostic}`
            : `${context.table} · ${page.rows.length ? `${page.offset + 1}–${page.offset + page.rows.length}` : "0 rows"}${page.hasMore ? " · more rows" : ""}${page.stable ? "" : " · no stable row identity (order may vary)"}${page.truncated ? " · response byte limit" : ""}${reset || lost ? " · selection reset" : ""}${staleRelation ? " · stale relationship filter cleared" : ""}`,
        });
      },
      deadlineAt,
    );
  }
  // F2 has its own catalog cursor. Never relabel a loaded page or run a view here.
  selectStructure(name: string) {
    if (this.state.busy || !this.state.objects.some(o => o.name === name)) return;
    this.update({ structureName: name, structureColumn: undefined, schemaTrail: [], status: `Structure · ${name}` });
  }
  navigateColumn(from: string, target?: {name: string; column: string}) {
    const s = this.state;
    if (s.busy || s.catalogStale) return;
    const trail = s.schemaTrail ?? [];
    const dest = target ?? trail.at(-1);
    if (!dest || !s.objects.find(o => o.name === dest.name)?.columns.some(c => c.name === dest.column)) return;
    this.update({
      structureName: dest.name, structureColumn: dest.column,
      schemaTrail: target ? [...trail.slice(-63), { name: s.structureName ?? s.context.table, column: from }] : trail.slice(0, -1),
      status: `Structure · ${dest.name} · ${dest.column}`,
    });
    return dest;
  }
  async table(name: string) {
    if (this.state.busy) return;
    await this.load({ table: name, offset: 0, search: "" }, true);
  }
  dismissInspection() {
    this.inspectionIntent++;
    if (this.state.value) this.update({ value: undefined });
  }
  selectField(index: number) {
    const field = this.state.page?.columns[index];
    if (field === undefined || field === this.state.context.field) return;
    this.dismissInspection();
    this.update({ context: { ...this.state.context, field } });
  }
  select(index: number) {
    this.inspectionIntent++;
    this.update({
      selected: Math.max(
        0,
        Math.min(index, (this.state.page?.rows.length ?? 1) - 1),
      ),
      value: undefined,
    });
  }
  async firstPage() {
    await this.load({
      ...this.state.context,
      offset: 0,
      boundaries: [],
      selected: 0,
      viewport: undefined,
    });
  }
  async page(delta: number) {
    const { context, page } = this.state;
    if (!page) return;
    const boundaries = [...(context.boundaries ?? [])];
    let offset: number;
    if (delta > 0) {
      if (!page.hasMore || !page.rows.length) return;
      boundaries.push(context.offset);
      if (boundaries.length > 1024) boundaries.shift();
      offset = context.offset + page.rows.length;
    } else {
      const previous = boundaries.pop();
      if (previous === undefined) return;
      offset = previous;
    }
    await this.load({ ...context, offset, boundaries, selected: 0 });
  }
  async columns(delta: number) {
    const { context, page, selected } = this.state;
    if (!page || this.state.busy) return;
    const start = (page.columnOffset ?? 0) + delta * 32;
    if (start < 0 || start >= (page.totalColumns ?? page.columns.length))
      return;
    const original = page.identities[selected];
    await this.job(
      "Reading column window…",
      () =>
        this.jobs.request<Page>({
          op: "page",
          table: context.table,
          offset: context.offset,
          columnOffset: start,
          positionRevision: page.revision,
          sort: context.sort,
          desc: context.desc,
          search: context.search,
          filters: context.filters,
          relation: context.relation,
          catalogId: this.state.catalogId,
          revision: context.relation?.revision,
        }),
      (next) => {
        const same = page.revision === next.revision;
        const index =
          same && completeKey(original)
            ? next.identities.findIndex(
                (key) => JSON.stringify(key) === JSON.stringify(original),
              )
            : -1;
        const row = Math.max(0, index);
        this.update({
          page: next,
          selected: row,
          context: {
            ...context,
            field: undefined,
            columnOffset: next.columnOffset ?? 0,
            offset: next.offset,
            selected: row,
            viewport: undefined,
            boundaries:
              same && context.offset === next.offset ? context.boundaries : [],
          },
          status: next.rows.length
            ? `Rows ${next.offset + 1}–${next.offset + next.rows.length} · ${index >= 0 ? "selected record retained" : "previous identity unavailable or changed; selection reset"}`
            : "0 rows · selection reset",
        });
      },
    );
  }
  async setFilters(
    filters: ColumnFilter[],
    search = this.state.context.search,
  ) {
    await this.load({
      ...this.state.context,
      filters,
      search,
      offset: 0,
      selected: 0,
      viewport: undefined,
      boundaries: [],
    });
  }
  async search(search: string) {
    await this.load({
      ...this.state.context,
      search,
      selected: 0,
      viewport: undefined,
      boundaries: [],
      offset: 0,
    });
  }
  async sort(column: string) {
    await this.load({
      ...this.state.context,
      sort: column,
      selected: 0,
      viewport: undefined,
      boundaries: [],
      desc:
        this.state.context.sort === column ? !this.state.context.desc : false,
      offset: 0,
    });
  }
  async inspect(column: string) {
    const { page: p, selected, context } = this.state;
    if (!p?.rows[selected]) return;
    // The controller also supports explicit reads outside the displayed
    // window. The worker validates those names against the live schema.
    const visible = p.columns.indexOf(column);
    if (visible >= 0) this.selectField(visible);
    const intent = ++this.inspectionIntent;
    if (this.state.busy) return;
    const keys = p.identities[selected];
    if (!completeKey(keys)) {
      const value = p.rows[this.state.selected]?.[p.columns.indexOf(column)];
      this.update({
        value,
        status:
          "Page value · full read unavailable without a complete row identity",
      });
      return;
    }
    await this.job(
      "Reading value…",
      () =>
        this.jobs.request<Value>({
          op: "value",
          revision: p.revision,
          catalogId: p.catalogId,
          table: context.table,
          column,
          identity: p.identityColumns,
          values: keys,
        }),
      (value) => {
        // Page identity binds revision and locator. The epoch also catches
        // away-and-back changes before the reply (including view switches).
        if (
          intent !== this.inspectionIntent ||
          this.state.page !== p ||
          this.state.selected !== selected ||
          (visible >= 0 && this.state.context.field !== column) ||
          this.state.context.table !== context.table
        ) {
          this.update({ status: "Inspection dismissed · selection changed" });
          return;
        }
        this.update({
          value,
          status:
            value.kind === "text" && value.invalidEncoding ? "Invalid text encoding · copy unavailable" :
            "truncated" in value && value.truncated
              ? "Value limited to 1 MiB · original size shown"
              : "Value loaded",
        });
      },
    );
  }
  relationshipViewport() {
    return this.viewportReader?.() ?? this.lastViewport;
  }
  restoreRelationshipViewport(
    context: Context,
    viewport: { x: number; y: number },
  ) {
    if (context !== this.state.context || this.state.busy) return;
    const old = context.viewport ?? { x: 0, y: 0 };
    if (old.x !== viewport.x || old.y !== viewport.y)
      this.update({ context: { ...context, viewport } });
  }
  /** Re-run the exact page on the worker, then match the captured locator, not the old index. */
  async restoreVerifiedData(destination: DataDestination) {
    const { locator, context } = destination;
    if (this.state.busy)
      throw Error("Database is busy; wait before opening Data");
    if (
      locator.catalogId !== this.state.catalogId ||
      locator.table !== context.table ||
      !completeKey(locator.values) ||
      !locator.revision
    )
      throw Error(
        "Source or match is no longer verifiable; refresh and select it again",
      );
    let restored = false;
    await this.job(
      "Verifying record for Data…",
      async () => {
        const page = await this.jobs.request<Page>({
          op: "page",
          table: context.table,
          offset: context.offset,
          columnOffset: context.columnOffset,
          search: context.search,
          filters: context.filters,
          sort: context.sort,
          desc: context.desc,
          relation: context.relation,
          revision: locator.revision,
          positionRevision: locator.revision,
          catalogId: locator.catalogId,
        });
        if (
          page.diagnostic ||
          !page.stable ||
          page.catalogId !== locator.catalogId ||
          page.revision !== locator.revision ||
          page.offset !== context.offset ||
          (page.columnOffset ?? 0) !== (context.columnOffset ?? 0) ||
          JSON.stringify(page.identityColumns) !==
            JSON.stringify(locator.identity)
        )
          throw Error("Record context changed; Data was not switched");
        const wanted = JSON.stringify(locator.values);
        const row = page.identities.findIndex(
          (values) => JSON.stringify(values) === wanted,
        );
        if (row < 0 || !page.rows[row])
          throw Error(
            "Verified identity not found on its page; Data was not switched",
          );
        return { page, row };
      },
      ({ page, row }) => {
        restored = true;
        const field =
          context.field !== undefined && page.columns.includes(context.field)
            ? context.field
            : undefined;
        this.update({
          context: { ...context, field, selected: row },
          page,
          selected: row,
          status: "Verified record in Data · F3 resumes Records",
        });
      },
    );
    if (!restored) throw Error(this.state.status);
  }
  async readRelationshipPage(request: Request) {
    const snapshot = this.state.catalogId;
    if (
      this.state.busy ||
      !snapshot ||
      request.catalogId !== snapshot ||
      request.op !== "page" ||
      !request.relation ||
      typeof request.revision !== "string"
    )
      return;
    let page: Page | undefined;
    await this.job(
      "Reading related records…",
      () => this.jobs.request<Page>(request),
      (result) => {
        page = result;
        this.update({
          status: "Relationship query complete",
          ...this.observeRevision(result.revision),
        });
      },
    );
    if (!page && this.state.catalogId === snapshot)
      throw Error(this.state.status);
    return page;
  }
  relations() {
    return relationActions(this.state.objects, this.state.context.table);
  }
  async follow(fk: ForeignKey, target: string, forward = true) {
    const p = this.state.page;
    if (!fk.resolved || !p?.rows[this.state.selected]) {
      this.update({
        status: fk.reason ?? "No verified relationship or selected row",
      });
      return;
    }
    if (!p.stable || !completeKey(p.identities[this.state.selected])) {
      this.update({
        status: "Reliable row identity unavailable for traversal",
      });
      return;
    }
    await this.load(
      {
        table: target,
        offset: 0,
        search: "",
        relation: {
          revision: p.revision,
          child: fk.child,
          id: fk.id,
          forward,
          source: this.state.context.table,
          identity: p.identityColumns,
          values: p.identities[this.state.selected],
        },
      },
      true,
    );
  }
  async back() {
    if (this.state.busy) return;
    const context = this.state.history.at(-1);
    if (context) await this.load(context, false, true);
  }
  async refresh() {
    if (this.state.busy) await this.cancel();
    const context = this.state.context;
    // A cancelled, timed-out or failed refresh cannot validate the old catalog.
    this.update({ catalogStale: true });
    const identity = this.state.page?.identities[this.state.selected];
    await this.job(
      "Refreshing schema and data…",
      async () => {
        const snapshot = () =>
          this.jobs.request<{
            catalogId: string;
            objects: DBObject[];
            internalObjects?: DBObject[];
            context: Context;
            page?: Page;
            exists: boolean;
            filtersRemoved?: boolean;
          }>({
            op: "snapshot",
            context,
            positionRevision: this.state.page?.revision,
          });
        try {
          return await snapshot();
        } catch (e) {
          if (!(e instanceof Error) || !e.message.includes("file replaced"))
            throw e;
          await this.jobs.refresh();
          return snapshot();
        }
      },
      (r) => {
        const selected =
          r.exists &&
          r.page?.revision === this.state.page?.revision &&
          completeKey(identity) &&
          JSON.stringify(r.page?.identityColumns) ===
            JSON.stringify(this.state.page?.identityColumns)
            ? (r.page?.identities.findIndex(
                (v) => JSON.stringify(v) === JSON.stringify(identity),
              ) ?? -1)
            : -1;
        this.update({
          catalogId: r.catalogId,
          catalogStale: false,
          history:
            this.state.catalogId?.split(":").slice(0, 2).join(":") ===
            r.catalogId.split(":").slice(0, 2).join(":")
              ? this.state.history
              : [],
          schemaTrail: [], structureColumn: undefined,
          structureName: [...r.objects, ...(r.internalObjects ?? [])]
            .find(o => o.name === this.state.structureName)?.name,
          objects: [...r.objects, ...(r.internalObjects ?? [])],
          context: {
            ...r.context,
            field:
              r.exists &&
              context.field !== undefined &&
              r.page?.columns.includes(context.field)
                ? context.field
                : undefined,
            viewport:
              selected >= 0 && !context.relation
                ? r.context.viewport
                : undefined,
            boundaries:
              r.page?.revision === this.state.page?.revision &&
              !context.relation
                ? r.context.boundaries
                : [],
          },
          page: r.page,
          selected: Math.max(0, selected),
          value: undefined,
          queryStale: !!this.state.query,
          queryWarning: this.state.query
            ? "Results predate Refresh"
            : undefined,
          status:
            (!r.page
              ? "Empty database · no user tables or views"
              : r.exists
                ? selected >= 0
                  ? "Refreshed · selected row retained"
                  : !completeKey(identity)
                    ? "Refreshed · previous row identity unavailable; selection reset"
                    : "Refreshed · previous row continuity unavailable; selection reset"
                : "Selected table disappeared · showing available table") +
            (context.relation ? " · relationship filter cleared" : "") +
            (r.filtersRemoved ? " · removed filters on missing columns" : ""),
        });
      },
    );
  }

  async run(sql: string) {
    if (this.state.busy) return;
    this.update({
      query: undefined,
      queryStale: false,
      queryWarning: undefined,
      presentationFailed: false,
      execution: { sql, outcome: "running" },
    });
    await this.job(
      "Running SQL…",
      () =>
        this.jobs.request<Result & { revision: string; catalogId: string }>({ op: "query", sql }),
      (query) =>
        this.update({
          query,
          catalogStale: !!this.state.catalogStale || query.catalogId !== this.state.catalogId,
          busy: false,
          execution: {
            sql,
            outcome: "completed",
            previews: query.rows.some((row) =>
              row.some((v) => "truncated" in v && v.truncated),
            ),
          },
          queryStale: false,
          status: `SQL · ${query.rows.length} rows${query.truncated ? " · result limit reached" : ""}`,
        }),
    );
  }
  presentationError(query: Result) {
    if (this.state.query !== query || this.state.presentationFailed) return;
    this.update({
      presentationFailed: true,
      status: "SQL completed · display failed · run again",
    });
  }
  async cancel() {
    this.dismissInspection();
    this.version++;
    this.update({
      busy: false,
      status: "Cancelled · executor restarting on next read",
      execution:
        this.state.execution?.outcome === "running"
          ? { ...this.state.execution, outcome: "cancelled" }
          : this.state.execution,
    });
    await this.jobs.cancel();
  }
  showValue(value: Value) {
    this.update({
      value,
      status:
        "truncated" in value && value.truncated
          ? "SQL value preview truncated · rerun a bounded value query for more"
          : "SQL result value",
    });
  }
  async viewSources(view: DBObject) {
    const { catalogId, objects, context, structureName } = this.state;
    if (this.state.catalogStale || !catalogId || view.kind !== "view" || !objects.includes(view) || (structureName ?? context.table) !== view.name) return;
    let sources: SourceRead[] | undefined;
    await this.job("Checking view sources…", () => this.jobs.request<SourceRead[]>({
      op: "sources", table: view.name, catalogId,
    }), names => {
      sources = names;
      this.update({ status: "SQLite view sources checked" });
    });
    return sources;
  }
  async copyDefinition(object: DBObject) {
    if (this.state.catalogStale || !object.sql || !this.state.objects.includes(object) || (this.state.structureName ?? this.state.context.table) !== object.name) return;
    await this.copyText(object.sql, "Copied stored SQL definition");
  }
  async copyValue() {
    const value = this.state.value;
    if (!value) return;
    if ("truncated" in value && value.truncated) {
      this.update({ status: value.invalidEncoding ? "Copy refused: invalid text encoding" : "Copy refused: value is truncated" });
      return;
    }
    const text = value.kind === "null" ? "NULL" : String(value.value);
    if (text.includes("\0")) {
      this.update({
        status: "Copy unavailable: this value contains a NUL character",
      });
      return;
    }
    await this.copyText(
      text,
      value.kind === "blob"
        ? "Copied complete blob as base64"
        : "Copied raw value",
    );
  }
  // Verify the exact loaded snapshot; never rerun a volatile view for copy/export.
  private async verifyOutput(page: Page) {
    if (this.state.busy) return false;
    if (this.state.catalogStale || !page.revision || !page.catalogId ||
        page.catalogId !== this.state.catalogId)
      throw new Error("Database changed; refresh before copying or exporting");
    let verified = false;
    await this.job(
      "Checking page revision…",
      () => this.jobs.request<string>({
        op: "verifyPage", catalogId: page.catalogId, revision: page.revision,
      }),
      (revision) => {
        if (revision !== page.revision) throw new Error("Database changed; refresh before copying or exporting");
        verified = true;
      },
    );
    return verified && this.state.page === page && !this.state.busy && !this.state.catalogStale;
  }
  async copyRecord() {
    const { page, selected, busy } = this.state;
    if (busy) return;
    if (!page?.rows[selected]) {
      this.update({ status: "No record selected" });
      return;
    }
    try {
      const data = serializeRecords(page, "json", selected);
      if (!(await this.verifyOutput(page))) return;
      if (this.state.selected !== selected) {
        this.update({ status: "Selection changed; copy again" });
        return;
      }
      await this.copyText(data, "Copied complete row as JSON");
    } catch (error) {
      this.update({ status: (error as Error).message });
    }
  }
  async exportPage(path: string, format: "json" | "csv") {
    const page = this.state.page;
    if (!page || this.state.busy) return;
    try {
      const data = serializeRecords(page, format);
      if (!(await this.verifyOutput(page))) return;
      const file = await open(path, "wx", 0o600);
      try {
        await file.writeFile(data, "utf8");
      } catch (error) {
        await unlink(path);
        throw error;
      } finally {
        await file.close();
      }
      this.update({ status: "Saved " + page.rows.length + " rows to " + path });
    } catch (error) {
      this.update({ status: (error as Error).message });
    }
  }
  private async copyText(text: string, success: string) {
    try {
      await this.writeClipboard(text);
      this.update({
        status: success,
      });
    } catch (error) {
      this.update({ status: (error as Error).message });
    }
  }
  async preview() {
    if (!this.state.value) return;
    try {
      await this.viewer.open(this.state.value);
      this.update({
        status:
          "Opened temporary content in system viewer · removed on explorer exit",
      });
    } catch (error) {
      this.update({ status: (error as Error).message });
    }
  }
  async close() {
    this.version++;
    this.viewer.close();
    await this.jobs.close();
  }
}
