import { observeViewport, reveal, visibleIndices } from "./viewport";
import { useRenderer } from "@opentui/solid";
import type { TextareaRenderable, ScrollBoxRenderable } from "@opentui/core";
import {
  For,
  ErrorBoundary,
  Index,
  Show,
  createSignal,
  createEffect,
  createMemo,
  onCleanup,
  untrack,
} from "solid-js";
import type { Accessor } from "solid-js";
import type { State, Explorer } from "../session/explorer";
import {
  display,
  terminalText,
  type Value,
  type DBObject,
  type Result,
  type Page,
} from "../database/protocol";
import { theme, scrollbar } from "./theme";
import { describeFilter } from "../database/filters";
import { formatJson } from "../content/json";
import { Structure } from "./Structure";
export function Grid(props: {
  result: Result;
  expanded?: boolean;
  columnOffset?: number;
  totalColumns?: number;
  onRange?: (label: string) => void;
  rowStep?: number;
  onCellSelect?: (row: number, column: number) => void;
  offset?: number;
  sort?: string;
  desc?: boolean;
  selected?: number;
  onSelect?: (i: number) => void;
  onSort?: (column: string) => void;
  field?: number;
  sql?: boolean;
  onInspect?: (value: Value, column: string) => void;
  onActivate?: () => void;
  viewport?: { x: number; y: number };
  bindViewport?: (reader: () => { x: number; y: number }) => () => void;
}) {
  const renderer = useRenderer();
  let grid!: ScrollBoxRenderable;
  let lastClick: { value: Value; row: number; col: number; at: number } | undefined;
  let pan: { x: number; left: number; click?: () => void } | undefined;
  if (props.bindViewport)
    onCleanup(
      props.bindViewport(() => ({
        x: grid?.scrollLeft ?? 0,
        y: grid?.scrollTop ?? 0,
      })),
    );
  const result = createMemo(() => props.result);
  const step = () => props.rowStep ?? 1;
  const gutter = () =>
    Math.max(
      5,
      String((props.offset ?? 0) + props.result.rows.length).length + 2,
    );
  const widths = createMemo(() =>
    props.result.columns.map((c, index) => {
      if (!props.onSort) return 22;
      if (props.expanded) return 40;
      let width = Bun.stringWidth(terminalText(c.slice(0, 80))) + 4;
      for (const row of props.result.rows.slice(0, 12)) {
        const v = row[index];
        if (v)
          width = Math.max(
            width,
            Bun.stringWidth(
              v.kind === "text"
                ? terminalText(v.value.slice(0, 80))
                : display(v),
            ) + 2,
          );
      }
      return Math.min(32, Math.max(8, width));
    }),
  );
  const totalWidth = () => gutter() + widths().reduce((a, b) => a + b, 0);
  const window = observeViewport();
  const lefts = createMemo(() => {
    let x = gutter();
    return widths().map((w) => {
      const left = x;
      x += w;
      return left;
    });
  });
  const scrollX = createMemo(() => window.position().x);
  const rightEdge = createMemo(() => scrollX() + window.position().width);
  const visibleColumns = createMemo(() => {
    const x = scrollX();
    const left = lefts(),
      sizes = widths();
    let first = 0;
    while (first < left.length && left[first] + sizes[first] - 1 <= x) first++;
    let end = first;
    while (end < left.length && left[end] < rightEdge()) end++;
    return { first, end };
  });
  // The mounted window overscans. Never count those spare rows or columns as visible.
  createEffect(() => {
    if (!props.onRange) return;
    const { first, end } = visibleColumns();
    const { y, height } = window.position();
    const start = Math.max(0, Math.ceil(y / step()) - 1); // header uses one step
    const stop = Math.min(result().rows.length, Math.ceil((y + height) / step()) - 1);
    const r = props.offset ?? 0;
    const c = props.columnOffset ?? 0;
    const rows = stop > start ? `${r + start + 1}–${r + stop}` : "—";
    const cols = end > first ? `${c + first + 1}–${c + end}` : "—";
    props.onRange(`Rows ${rows} · Cols ${cols}/${props.totalColumns ?? widths().length}`);
  });
  const columns = createMemo(() => {
    const { first: start, end } = visibleColumns();
    const first = Math.max(0, start - 1);
    return Array.from(
      { length: Math.min(end + 1, widths().length) - first },
      (_, i) => first + i,
    );
  });
  // Clip at the viewport as well as at the intrinsic cell boundary. Otherwise
  // the renderer can expose a plausible but incomplete number or identifier.
  const edgeLabel = (text: string, col: number) => {
    const left = lefts()[col];
    if (left === undefined) return "";
    const skip = Math.max(0, scrollX() - left);
    const limit = Math.min(widths()[col] - 1, rightEdge() - left);
    if (limit <= skip) return "";
    if (!skip) return clip(text, limit);
    // Never let a suffix stand alone, even if the cut crosses a wide glyph.
    const label = clip(text, limit);
    if (Bun.stringWidth(label) <= skip) return "";
    let tail = "";
    let cells = 0;
    for (const { segment } of graphemes.segment(label)) {
      if (cells > skip) tail += segment;
      cells += Bun.stringWidth(segment);
    }
    return " ".repeat(skip) + "…" + tail;
  };
  const rows = createMemo(() => {
    const { y, height } = window.position();
    return visibleIndices(result().rows.length, y - step(), height, step());
  });
  // A narrower terminal can otherwise strand the active cell off screen.
  // Do not react to x/y alone: the user must be able to scroll independently.
  const visibleWidth = createMemo(() => window.position().width);
  const visibleHeight = createMemo(() => window.position().height);
  const selected = createMemo(() => props.selected);
  const field = createMemo(() => props.field);
  createEffect(() => {
    const index = selected(),
      column = field();
    const rowTop = ((index ?? 0) + 1) * step();
    if (props.sql) {
      visibleWidth();
      visibleHeight();
    }
    lefts();
    queueMicrotask(() => {
      if (!grid || grid.isDestroyed) return;
      if (index !== undefined && grid.viewport.height)
        grid.scrollTop =
          index === 0
            ? 0
            : reveal(
                grid.scrollTop,
                grid.viewport.height,
                rowTop,
                rowTop + 1,
              );
      if (
        column !== undefined &&
        lefts()[column] !== undefined &&
        grid.viewport.width
      ) {
        const left = lefts()[column];
        grid.scrollLeft =
          column === 0
            ? 0
            : reveal(
                grid.scrollLeft,
                grid.viewport.width,
                left,
                left + widths()[column],
              );
      }
    });
  });
  createEffect(() => {
    result();
    const viewport = untrack(() => props.viewport);
    const restore = () => {
      if (!grid?.isDestroyed) grid?.scrollTo(viewport ?? { x: 0, y: 0 });
    };
    renderer.once("frame", restore);
    onCleanup(() => renderer.off("frame", restore));
  });
  return (
    <scrollbox
      scrollbarOptions={scrollbar}
      ref={(box: ScrollBoxRenderable) => {
        grid = box;
        window.attach(box);
      }}
      id={props.sql ? "sql-grid" : "data-grid"}
      onMouseDown={() => props.onActivate?.()}
      flexGrow={1}
      minHeight={0}
      scrollX
      scrollY
      contentOptions={{
        flexDirection: "column",
        minWidth: "100%",
        maxWidth: undefined,
      }}
    >
      <box
        onMouseDown={ev => {
          pan = { x: ev.x, left: grid.scrollLeft };
        }}
        onMouseScroll={ev => {
          lastClick = undefined;
          const direction = ev.scroll?.direction;
          if (!direction || (direction !== "left" && direction !== "right" && !ev.modifiers.shift)) return;
          // Some hosts send Shift+vertical; others already translate it to lateral.
          ev.stopPropagation();
          const sign = direction === "left" || direction === "up" ? -1 : 1;
          grid.scrollLeft += sign * 4 * (ev.scroll?.delta ?? 1);
        }}
        onMouseDrag={ev => {
          if (!pan) return;
          lastClick = undefined;
          pan.click = undefined;
          grid.scrollLeft = pan.left + pan.x - ev.x;
        }}
        onMouseDragEnd={() => { pan = undefined; }}
        onMouseUp={() => {
          const click = pan?.click;
          pan = undefined;
          click?.();
        }}
        width={totalWidth()}
        height={Math.max(2, result().rows.length * step() + 1)}
        flexShrink={0}
      >
        <text selectable={false}
          position="absolute"
          top={0}
          left={0}
          width={gutter()}
          height={1}
          fg={theme.muted}
        >
          {" "}
          #
        </text>
        <Index each={columns()}>
          {(col) => (
            <text selectable={false}
              position="absolute"
              top={0}
              left={lefts()[col()]}
              height={1}
              width={widths()[col()]}
              fg={theme.identity}
              wrapMode="none"
              onMouseDown={ev => {
                ev.stopPropagation();
                props.onActivate?.();
                lastClick = undefined;
                const name = result().columns[col()];
                pan = { x: ev.x, left: grid.scrollLeft, click: () => props.onSort?.(name) };
              }}
            >
              {edgeLabel(
                clip(result().columns[col()] ?? "", (widths()[col()] ?? 8) - 3) +
                  (props.sort === result().columns[col()] ? (props.desc ? " ↓" : " ↑") : ""),
                col(),
              )}
            </text>
          )}
        </Index>
        <Index each={rows()}>
          {(row) => (
            <box
              position="absolute"
              top={(row() + 1) * step()}
              left={0}
              width={totalWidth()}
              height={1}
              backgroundColor={
                selected() === row() ? theme.selected : theme.background
              }
              onMouseDown={ev => {
                ev.stopPropagation();
                props.onActivate?.();
                lastClick = undefined;
                const index = row();
                pan = { x: ev.x, left: grid.scrollLeft, click: () => props.onSelect?.(index) };
              }}
            >
              <text selectable={false} width={gutter()} height={1} fg={theme.muted}>
                {scrollX() === 0 ? (props.offset ?? 0) + row() + 1 : ""}
              </text>
              <Index each={columns()}>
                {(col) => {
                  const value = () => result().rows[row()]?.[col()];
                  return (
                    <text selectable={false}
                      position="absolute"
                      top={0}
                      left={lefts()[col()]}
                      width={widths()[col()]}
                      height={1}
                      wrapMode="none"
                      onMouseDown={ev => {
                        ev.stopPropagation();
                        props.onActivate?.();
                        const v = value(), r = row(), c = col();
                        pan = { x: ev.x, left: grid.scrollLeft, click: () => {
                          if (!v || result().rows[r]?.[c] !== v) return;
                          const now = performance.now();
                          const twice = lastClick?.value === v && lastClick.row === r &&
                            lastClick.col === c && now - lastClick.at <= 400;
                          lastClick = twice ? undefined : { value: v, row: r, col: c, at: now };
                          const column = result().columns[c];
                          props.onCellSelect?.(r, c);
                          if (twice && column !== undefined) props.onInspect?.(v, column);
                        }};
                      }}
                      bg={
                        selected() === row() && field() === col()
                          ? theme.border
                          : undefined
                      }
                      fg={
                        value()?.kind === "null"
                          ? theme.muted
                          : value()?.kind === "integer"
                            ? theme.accent
                            : theme.text
                      }
                    >
                      {value()
                        ? edgeLabel(cellLabel(value()), col())
                        : ""}
                    </text>
                  );
                }}
              </Index>
            </box>
          )}
        </Index>
        <Show when={!result().rows.length}>
          <text selectable={false} position="absolute" top={1} fg={theme.muted}>
            No matching rows.
          </text>
        </Show>
      </box>
    </scrollbox>
  );
}
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function clip(input: string, width: number) {
  const text = terminalText(input);
  if (Bun.stringWidth(text) <= width) return text;
  let out = "",
    cells = 0;
  for (const { segment } of graphemes.segment(text)) {
    const n = Bun.stringWidth(segment);
    if (cells + n >= width) break;
    out += segment;
    cells += n;
  }
  return out + "…";
}
function cellLabel(v: Value) {
  return display(v);
}
function canPreview(v: Value) {
  return v.kind === "blob" || (v.kind === "text" && v.value.startsWith("%PDF-"));
}
function valueTitle(v: Value) {
  return "bytes" in v ? `${v.kind} · ${v.bytes} B` : v.kind;
}
function previewOnly(v: Value) {
  return "truncated" in v && v.truncated;
}
function clippedPreview(v: Value) {
  return v.kind === "text" && Bun.stringWidth(display(v)) > 80;
}
function valueInfo(v: Value) {
  if (!("bytes" in v)) return v.kind;
  const status = v.invalidEncoding ? "invalid encoding" : v.truncated ? "partial"
    : v.kind === "blob" ? "binary"
    : clippedPreview(v) ? "clipped" : "loaded";
  return `${valueTitle(v)} · ${status}`;
}
function raw(value: Value) {
  if (value.kind === "text" && value.invalidEncoding) return display(value);
  if (value.kind === "text" && !value.value && !value.truncated) return '"" (empty text)';
  if (value.kind === "null") return "NULL";
  if (value.kind === "blob") {
    const b = Buffer.from(value.value, "base64");
    return (
      Array.from(
        { length: Math.min(256, Math.ceil(b.length / 16)) },
        (_, i) =>
          `${(i * 16).toString(16).padStart(6, "0")}  ${
            b
              .subarray(i * 16, i * 16 + 16)
              .toString("hex")
              .match(/../g)
              ?.join(" ") ?? ""
          }`,
      ).join("\n") +
      (b.length > 4096 ? "\nHex display limited to 4096 bytes." : "")
    );
  }
  return value.kind === "text"
    ? terminalText(value.value, true) +
        (value.truncated ? "\n[Value truncated]" : "")
    : display(value);
}
export function ExplorerContent(props: {
  explorer: Explorer;
  showStatement: Accessor<boolean>;
  toggleStatement: () => void;
  sqlCell: Accessor<{ row: number; col: number }>;
  selectSqlCell: (row: number, col: number) => void;
  state: Accessor<State>;
  view: Accessor<number>;
  editing: Accessor<boolean>;
  setEditing: (v: boolean) => void;
  showInternal: Accessor<boolean>;
  draft: Accessor<string>;
  setDraft: (v: string) => void;
  width: Accessor<number>;
  low: Accessor<boolean>;
  spacious: Accessor<boolean>;
  registerStructure: (fn?: (key: string) => boolean) => void;
  workspaceFocused: Accessor<boolean>;
  gridMode: Accessor<"auto" | "wide" | "field">;
  cycleGrid: () => void;
  openTools: () => void;
  openLinks: () => void;
  field: Accessor<number>;
  inspectorFocused: Accessor<boolean>;
  technical: Accessor<boolean>;
  toggleTechnical: () => void;
  detailsShown: Accessor<boolean>;
  toggleDetails: () => void;
  setField: (index: number) => void;
  onGridFocus: () => void;
  onInspectorFocus: () => void;
}) {
  let editor!: TextareaRenderable;
  let inspectorBox: ScrollBoxRenderable | undefined;
  const renderer = useRenderer();
  createEffect(() => {
    if (!props.inspectorFocused()) return;
    const field = props.field();
    const reveal = () =>
      inspectorBox?.scrollChildIntoView(`inspector-field-${field}`);
    renderer.once("frame", reveal);
    onCleanup(() => renderer.off("frame", reveal));
  });
  const state = props.state;
  const object = () =>
    state().objects.find((o) => o.name === state().context.table);
  const row = () => state().page?.rows[state().selected];
  const gridResult = createMemo(() => {
    const p = state().page;
    if (!p || props.gridMode() !== "field") return p;
    const index = props.field();
    if (index >= p.columns.length) return p;
    return {
      ...p,
      columns: [p.columns[index]!],
      rows: p.rows.map((row) => [row[index]!]),
    };
  });
  const [gridRange, setGridRange] = createSignal("");
  const locator = () => {
    const p = state().page,
      key = p?.identities[state().selected];
    if (
      !key?.length ||
      key.some((v) => v.kind === "null" || ("truncated" in v && v.truncated))
    )
      return "No complete record key";
    return (
      key
        .slice(0, 3)
        .map(
          (v, i) =>
            terminalText(p!.identityColumns[i] ?? "") +
            "=" +
            clip(
              v.kind === "blob"
                ? "0x" + Buffer.from(v.value, "base64").toString("hex")
                : display(v),
              20,
            ),
        )
        .join(" · ") + (key.length > 3 ? " …" : "")
    );
  };
  const [pretty, setPretty] = createSignal(false);
  createEffect(() => {
    if (!state().value) setPretty(false);
  });
  const [filter, setFilter] = createSignal("");

  const [manualWidth, setManualWidth] = createSignal<number>();
  const detailsWidth = () => Math.max(20, Math.min(props.width() - 24, Math.floor(props.width() * 0.6),
    manualWidth() ?? (props.width() >= 136 ? 38 : props.width() >= 120 ? 32 : Math.floor(props.width() / 2))));
  let dragOrigin: number | undefined;
  const recordName = () => {
    const i = state().page?.columns.findIndex(c => /^(name|title|productname|companyname|customername)$/i.test(c));
    const v = i === undefined ? undefined : row()?.[i];
    return v?.kind === "text" && !v.truncated && v.value ? clip(v.value, detailsWidth() - 6) : "";
  };
  const appliedSearch = createMemo(() => state().context.search);
  // The native input gets new text only while it is being edited. Each programmatic text change
  // on an OpenTUI 0.5.x input can leak native arena memory, and table loads and searches change
  // the applied search constantly, so outside editing a plain text line shows it instead.

  const filterLive = () => props.editing() && props.view() === 0;
  createEffect(() => {
    if (filterLive()) setFilter(appliedSearch());
  });
  return (
    <box
      flexGrow={1}
      minWidth={0}
      minHeight={0}
      flexDirection="column"
      padding={props.low() ? 0 : 1}
    >
      {/* Data and SQL stay mounted while hidden: remounting rebuilds their editors, whose native memory OpenTUI 0.5.x never frees. */}
      <box
        visible={props.view() === 0}
        flexGrow={1}
        minWidth={0}
        minHeight={0}
        flexDirection="column"
      >
        <Show
          when={object()}
          fallback={
            <text fg={theme.text}>
              Empty database · no user tables or views
            </text>
          }
        >
          <box height={1} marginBottom={props.spacious() ? 1 : 0} flexShrink={0} flexDirection="row" gap={1}>
            <text fg={theme.accent}>
              {clip(
                state().context.table || '""',
                Math.max(8, Math.min(32, Math.floor(props.width() / 4))),
              )}{" "}
              {state().context.relation
                ? props.width() < 66
                  ? "↗"
                  : "· related records"
                : ""}
            </text>

            <Show when={state().history.length}>
              <box onMouseDown={() => void props.explorer.back()}>
                <text fg={theme.reference}>[Back]{props.width() >= 85 ? " to " + clip(state().history.at(-1)!.table, 18) : ""}</text>
              </box>
            </Show>
            <Show
              when={
                state().context.offset > 0 &&
                !state().context.boundaries?.length
              }
            >
              <text onMouseDown={() => void props.explorer.firstPage()}>
                [First]
              </text>
            </Show>
            <Show when={state().context.boundaries?.length}>
              <box onMouseDown={() => void props.explorer.page(-1)}>
                <text fg={theme.reference}>[Prev]</text>
              </box>
            </Show>
            <Show when={state().page?.hasMore}>
              <box onMouseDown={() => void props.explorer.page(1)}>
                <text fg={theme.reference}>[Next]</text>
              </box>
            </Show>
            <Show when={state().page?.rows.length && props.width() >= 72}>
              <text fg={theme.reference} onMouseDown={props.toggleDetails}>
                {props.detailsShown() ? "[d Hide details]" : "[d Details]"}
              </text>
            </Show>
          </box>
          <Show when={!object()?.diagnostic}>
            <box height={1} flexDirection="row" gap={2} flexShrink={0}>
              <text
                id="field-tools"
                fg={theme.reference}
                onMouseDown={props.openTools}
              >
                {props.width() < 70 ? "[t Filter/Export]" : "[t Filters / Export]"}
              </text>
              <text onMouseDown={props.cycleGrid}>
                {props.width() < 53
                  ? `[w ${props.gridMode()}]`
                  : `[w Width: ${props.gridMode()}]`}
              </text>
              <text onMouseDown={() => props.setEditing(true)}>[g Search]</text>
            </box>
            <Show when={(state().page?.totalColumns ?? 0) > 32}>
              <box height={1} flexDirection="row" gap={1}>
                <text>
                  Columns {(state().page?.columnOffset ?? 0) + 1}–
                  {(state().page?.columnOffset ?? 0) +
                    (state().page?.columns.length ?? 0)}{" "}
                  of {state().page?.totalColumns}
                </text>
                <Show when={state().page?.columnOffset}>
                  <box onMouseDown={() => void props.explorer.columns(-1)}>
                    <text>
                      {props.width() < 68 ? "[, Prev]" : "[, Previous columns]"}
                    </text>
                  </box>
                </Show>
                <Show
                  when={
                    (state().page?.columnOffset ?? 0) + 32 <
                    (state().page?.totalColumns ?? 0)
                  }
                >
                  <box onMouseDown={() => void props.explorer.columns(1)}>
                    <text>
                      {props.width() < 68 ? "[. Next]" : "[. Next columns]"}
                    </text>
                  </box>
                </Show>
              </box>
            </Show>
            <box height={1} marginTop={props.spacious() ? 1 : 0} marginBottom={props.spacious() ? 1 : 0} flexShrink={0} flexDirection="row" gap={1}>
              <box
                flexGrow={1}
                minWidth={0}
                backgroundColor={theme.panel}
                onMouseDown={() => props.setEditing(true)}
              >
                <text
                  id="row-filter-display"
                  visible={!filterLive()}
                  wrapMode="none"
                  truncate
                  fg={appliedSearch() ? theme.text : theme.muted}
                >
                  {appliedSearch()
                    ? `Search: ${terminalText(appliedSearch())}`
                    : "Find rows · Enter applies"}
                </text>
                {/* Placeholders stay ASCII: OpenTUI 0.5.x leaks native arena memory each time a placeholder with non-ASCII text is shown again. */}
                <input
                  id="row-filter"
                  visible={filterLive()}
                  placeholder="ASCII case-insensitive - Enter applies"
                  placeholderColor={theme.muted}
                  value={filter()}
                  onInput={setFilter}
                  focused={filterLive()}
                  onSubmit={() => {
                    if (state().busy) return;
                    const draft = filter();
                    props.setEditing(false);
                    void props.explorer.search(draft);
                  }}
                  textColor={theme.text}
                />
              </box>
              <Show when={state().page?.rows.length && !filterLive()}>
                <text id="data-related" height={1} flexShrink={0} fg={theme.reference} onMouseDown={props.openLinks}>
                  [f Related]
                </text>
              </Show>
            </box>
          </Show>
          <Show when={state().context.filters?.length}>
            <text
              height={1}
              flexShrink={0}
              id="active-filters"
              fg={theme.reference}
              onMouseDown={props.openTools}
            >
              {clip(
                (state().context.filters ?? [])
                  .map(describeFilter)
                  .join(" AND "),
                Math.max(20, props.width() - 4),
              )}
            </text>
          </Show>
          <Show when={state().page?.rows.length}>
            <text
              height={1}
              wrapMode="none"
              truncate
              flexShrink={0}
              marginBottom={props.spacious() ? 1 : 0}
              fg={theme.muted}
            >
              {gridRange()} · {clip(
                locator(),
                Math.max(6, Math.min(40, props.width() - gridRange().length - (props.width() >= 60 ? 14 : 6))),
              )}
              {props.width() >= 60 ? " · s sort" : ""}
            </text>
          </Show>
          <Show when={state().page && !state().page?.rows.length}>
            <text fg={theme.text}>
              {state().page?.diagnostic
                ? "Object unavailable · " +
                  terminalText(state().page!.diagnostic!)
                : state().context.search ||
                    state().context.filters?.length ||
                    state().context.relation
                  ? "No matching records"
                  : "Empty table or view · 0 rows"}
            </text>
            <Show when={state().page?.diagnostic}>
              <text
                fg={theme.reference}
                onMouseDown={() => void props.explorer.refresh()}
              >
                [r Retry metadata]
              </text>
            </Show>
            <Show
              when={state().context.search || state().context.filters?.length}
            >
              <text
                fg={theme.reference}
                onMouseDown={() => void props.explorer.setFilters([], "")}
              >
                [x Clear search and filters]
              </text>
            </Show>
          </Show>
          <box flexGrow={1} minHeight={0} flexDirection="row"
            onMouseDrag={ev => {
              if (dragOrigin !== undefined) setManualWidth(Math.max(20, Math.min(props.width() - 24, Math.floor(props.width() * 0.6), dragOrigin - ev.x)));
            }}
            onMouseDragEnd={() => { dragOrigin = undefined; }}
            onMouseUp={() => { dragOrigin = undefined; }}
          >
            <Show when={state().page?.rows.length && state().page}>
              {(p: Accessor<Page>) => (
                <Grid
                  rowStep={props.spacious() ? 2 : 1}
                  result={gridResult() ?? p()}
                  expanded={props.gridMode() === "wide"}
                  offset={p().offset}
                  onRange={setGridRange}
                  columnOffset={(p().columnOffset ?? 0) + (props.gridMode() === "field" ? props.field() : 0)}
                  totalColumns={p().totalColumns ?? p().columns.length}
                  sort={state().context.sort}
                  desc={state().context.desc}
                  onActivate={props.onGridFocus}
                  onInspect={(_, column) => void props.explorer.inspect(column)}
                  onCellSelect={(row, col) => {
                    props.onGridFocus();
                    if (props.gridMode() !== "field") props.setField(col);
                    props.explorer.select(row);
                  }}
                  selected={state().selected}
                  onSelect={(i) => {
                    props.onGridFocus();
                    props.explorer.select(i);
                  }}
                  field={props.gridMode() === "field" ? 0 : props.field()}
                  viewport={state().context.viewport}
                  bindViewport={(reader) => props.explorer.bindViewport(reader)}
                  onSort={(c) => {
                    props.setField(p().columns.indexOf(c));
                    void props.explorer.sort(c);
                  }}
                />
              )}
            </Show>
            {/* Only while Data is shown: the panel stays mounted behind other views, and record
                navigation there flips row() many times per key, rebuilding this inspector each time. */}
            <Show
              when={
                props.view() === 0 &&
                row() &&
                props.detailsShown()
              }
            >
              <box id="details-divider" width={1} flexShrink={0} flexDirection="column"
                onMouseDown={ev => { dragOrigin = detailsWidth() + ev.x; }}>
                <box flexGrow={1} border={["left"]} borderColor={theme.border} />
                <text height={1} flexShrink={0} fg={theme.reference}>↔</text>
                <box flexGrow={1} border={["left"]} borderColor={theme.border} />
              </box>
              <box width={detailsWidth()-1} flexShrink={0} flexDirection="column" paddingLeft={1}>
                <box height={1} flexShrink={0} flexDirection="row">
                  <text flexGrow={1} fg={props.inspectorFocused() ? theme.accent : theme.identity}>
                    {detailsWidth() < 25 ? "DETAILS" : "RECORD DETAILS"}
                  </text>
                  <text id="close-details" fg={theme.reference} onMouseDown={props.toggleDetails}>[×]</text>
                </box>
                <text id="technical-toggle" height={1} flexShrink={0} fg={theme.reference} onMouseDown={props.toggleTechnical}>
                  {props.technical() ? "[u Hide types]" : "[u Show types]"}
                </text>
              <scrollbox
                id="row-inspector"
                ref={inspectorBox}
                scrollbarOptions={scrollbar}
                onMouseDown={props.onInspectorFocus}
                flexGrow={1} minHeight={0}
                paddingRight={1}
                contentOptions={{ flexDirection: "column" }}
              >
                <Show when={recordName()}><text fg={theme.accent}>{recordName()}</text></Show>
                <text id="record-context" marginTop={props.spacious() ? 1 : 0} marginBottom={1} fg={theme.identity}>
                  Row {(state().page?.offset ?? 0) + state().selected + 1} · {clip(state().page?.columns[props.field()] ?? "", 30)}
                  {locator() !== "No complete record key" ? "\n" + clip(locator(), 64) : ""}
                </text>
                <For each={state().page?.columns}>
                  {(c, i) => (
                    <box
                      id={`inspector-field-${i()}`}
                      backgroundColor={
                        props.inspectorFocused() && props.field() === i()
                          ? theme.selected
                          : theme.background
                      }
                      flexDirection="column"
                      marginBottom={1}
                      onMouseDown={() => void props.explorer.inspect(c)}
                    >
                      <text fg={theme.accent}>
                        {terminalText(c)}
                        {props.technical() ? " · " + terminalText(object()?.columns.find(col => col.name === c)?.type || "undeclared") : ""}
                      </text>
                      <text fg={theme.text}>
                        {row()?.[i()]
                          ? clip(
                              row()![i()]!.kind === "text" &&
                                display(row()![i()]!) === ""
                                ? '"" (empty text)'
                                : display(row()![i()]!),
                              80,
                            )
                          : "No row selected"}
                      </text>
                      <Show when={props.technical() || previewOnly(row()![i()]!) || clippedPreview(row()![i()]!)}>
                        <text fg={theme.muted}>{valueInfo(row()![i()]!)}</text>
                      </Show>
                    </box>
                  )}
                </For>
              </scrollbox>
              </box>
            </Show>
          </box>
        </Show>
      </box>
      <Show when={props.view() === 1}>
        <Show when={state().objects.find(o => o.name === (state().structureName ?? state().context.table))} keyed fallback={<text>Empty database · no schema object selected</text>}>
          {(item: DBObject) => <Structure item={item} explorer={props.explorer} width={props.width}
            spacious={props.spacious} register={props.registerStructure} onFocus={props.onGridFocus} />}
        </Show>
      </Show>
      <box
        visible={props.view() === 3}
        flexGrow={1}
        minWidth={0}
        minHeight={0}
        flexDirection="column"
      >
        <box height={1} flexShrink={0} flexDirection="row" gap={2}>
          <text fg={theme.accent}>
            {props.width() < 72
              ? "SQL · read-only"
              : "SQL · read-only · single statement"}
          </text>
          <box
            id="run-query"
            onMouseDown={() => {
              props.setEditing(false);
              void props.explorer.run(props.draft());
            }}
          >
            <text fg={theme.reference}>
              {props.width() < 53 ? "[Run]" : "[Run Ctrl+Enter]"}
            </text>
          </box>
          <box onMouseDown={() => void props.explorer.cancel()}>
            <text fg={theme.reference}>[Cancel]</text>
          </box>
        </box>
        <box
          height={props.low() ? 3 : props.width() < 80 ? 5 : 7}
          flexShrink={0}
          border
          borderColor={props.editing() ? theme.accent : theme.border}
          onMouseDown={() => props.setEditing(true)}
        >
          <textarea
            id="sql-editor"
            initialValue={props.draft()}
            focused={props.editing() && props.view() === 3}
            ref={editor!}
            onContentChange={() => props.setDraft(editor.plainText)}
            backgroundColor={theme.panel}
            textColor={theme.text}
            placeholder="SELECT * FROM ...;"
          />
        </box>
        <Show when={state().execution}>
          {(execution: Accessor<NonNullable<State["execution"]>>) => (
            <>
              <text
                height={1}
                flexShrink={0}
                wrapMode="none"
                truncate
                fg={theme.reference}
                onMouseDown={props.toggleStatement}
              >
                {execution().outcome}
                {props.draft() !== execution().sql ? " · draft differs" : ""}
                {state().query?.truncated ? " · limit reached" : ""}
                {execution().previews ? " · previews" : ""}
                {" · v SQL: "}
                {clip(execution().sql, Math.max(8, props.width() - 40))}
              </text>
              <Show when={props.showStatement()}>
                <scrollbox
                  height={3}
                  flexShrink={0}
                  scrollbarOptions={scrollbar}
                >
                  <text>{terminalText(execution().sql, true)}</text>
                  <text>
                    Revision: {state().query?.revision ?? "no result"}
                  </text>
                </scrollbox>
              </Show>
            </>
          )}
        </Show>
        <Show when={state().queryStale}>
          <text
            height={1}
            flexShrink={0}
            wrapMode="none"
            truncate
            fg={theme.accent}
          >
            {props.width() < 78
              ? state().queryWarning?.startsWith("Historical")
                ? "Historical result · rerun to update"
                : "Results predate Refresh · rerun"
              : `${state().queryWarning} · Run explicitly to update.`}
          </text>
        </Show>
        <Show when={state().query} keyed>
          {(q: Result) => (
            <ErrorBoundary
              fallback={() => {
                queueMicrotask(() => props.explorer.presentationError(q));
                return (
                  <text fg={theme.accent}>
                    Result display failed · run again
                  </text>
                );
              }}
            >
              <Grid
                sql
                result={q}
                selected={props.sqlCell().row}
                field={props.sqlCell().col}
                onCellSelect={props.selectSqlCell}
                onInspect={(v) => props.explorer.showValue(v)}
              />
            </ErrorBoundary>
          )}
        </Show>
      </box>
      <Show when={state().value}>
        {(v: Accessor<Value>) => (
          <box
            position="absolute"
            top={1}
            left={1}
            width="95%"
            height="90%"
            border
            borderColor={theme.accent}
            backgroundColor={theme.panel}
            padding={1}
            flexDirection="column"
          >
            <box height={1} flexShrink={0} flexDirection="row" gap={1}>
              <text fg={theme.accent} flexGrow={1} truncate wrapMode="none">
                VALUE · {valueTitle(v())}
              </text>
              <text flexShrink={0} fg={theme.reference} onMouseDown={() => props.explorer.select(state().selected)}>[Esc]</text>
            </box>
            <Show when={props.view() === 3 && state().query}>
              <text height={1} flexShrink={0} truncate wrapMode="none" fg={theme.identity}>
                Row {props.sqlCell().row + 1} · Col {props.sqlCell().col + 1} · {terminalText(state().query!.columns[props.sqlCell().col] ?? "")}
              </text>
            </Show>
            <Show when={previewOnly(v())} fallback={
              <box height={1} flexShrink={0} flexDirection="row" gap={1}>
                <text fg={theme.reference} onMouseDown={() => void props.explorer.copyValue()}>
                  {v().kind === "blob" ? "[y Copy base64]" : "[y Copy raw]"}
                </text>
                <Show when={canPreview(v())}>
                  <text fg={theme.reference} onMouseDown={() => void props.explorer.preview()}>[p Open]</text>
                </Show>
                <Show when={v().kind === "text" && !canPreview(v())}>
                  <text fg={theme.reference} onMouseDown={() => setPretty(!pretty())}>
                    {pretty() ? "[Show raw]" : "[Format JSON]"}
                  </text>
                </Show>
              </box>
            }>
              <text height={1} flexShrink={0} fg={theme.accent}>Partial value · copy disabled</text>
            </Show>
            <text height={1} flexShrink={0} fg={theme.muted}>↑↓ ←→ scroll · PgUp/PgDn</text>
            <scrollbox
              id="value-scroll"
              scrollbarOptions={scrollbar}
              flexGrow={1}
              scrollX
              scrollY
            >
              <text fg={theme.text}>
                {pretty() && !previewOnly(v()) && v().kind === "text"
                  ? formatJson(raw(v()))
                  : raw(v())}
              </text>
            </scrollbox>
          </box>
        )}
      </Show>
    </box>
  );
}
