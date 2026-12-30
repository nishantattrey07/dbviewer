import { For, Show, createSignal } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import type { Explorer, State } from "../session/explorer";
import {
  operators,
  describeFilter,
  type OperandType,
} from "../database/filters";
import { terminalText } from "../database/protocol";
import { theme, scrollbar } from "./theme";
export function DataTools(props: {
  explorer: Explorer;
  state: State;
  field: number;
  close: () => void;
}) {
  const [column, setColumn] = createSignal(props.field);
  const [op, setOp] = createSignal(0),
    [type, setType] = createSignal<OperandType>("text");
  const [input, setInput] = createSignal(""),
    [file, setFile] = createSignal(""),
    [format, setFormat] = createSignal<"json" | "csv">("json");
  const [saving, setSaving] = createSignal(false),
    [error, setError] = createSignal("");
  const fields = () =>
    props.state.objects
      .find((o) => o.name === props.state.context.table)
      ?.columns.filter((c) => c.hidden !== 1) ?? [];
  setColumn((props.state.page?.columnOffset ?? 0) + props.field);
  const current = () => fields()[column()];
  const filters = () => props.state.context.filters ?? [];
  const cycleColumn = (d: number) => {
    const n = fields().length;
    if (n) setColumn((column() + d + n) % n);
  };
  const nextKey = () => {
    const keys = fields()
      .map((c, i) => ({ c, i }))
      .filter((k) => k.c.pk)
      .sort((a, b) => a.c.pk - b.c.pk);
    if (!keys.length) {
      setError("No declared primary key");
      return;
    }
    const next =
      keys[(keys.findIndex((k) => k.i === column()) + 1) % keys.length]!;
    setColumn(next.i);
    setType(next.c.type.toUpperCase().includes("INT") ? "integer" : "text");
    setOp(0);
    setError("");
  };
  const cycleOp = () => setOp((op() + 1) % operators.length);
  const cycleType = () =>
    setType(
      type() === "text" ? "integer" : type() === "integer" ? "real" : "text",
    );
  const change = async (list: ReturnType<typeof filters>) => {
    await props.explorer.setFilters(list);
    if (props.explorer.state.context.filters === list) props.close();
    else setError(props.explorer.state.status);
  };
  const submit = async () => {
    if (saving()) {
      await props.explorer.exportPage(file(), format());
      if (props.explorer.state.status.startsWith("Saved ")) props.close();
      else setError(props.explorer.state.status);
    } else if (current())
      await change([
        ...filters(),
        {
          column: current()!.name,
          op: operators[op()]!,
          type: operators[op()] === "contains" ? "text" : type(),
          input: operators[op()].startsWith("is ") ? "" : input(),
        },
      ]);
  };
  const exportAs = (f: "json" | "csv") => {
    const page = props.state.page;
    if (!page?.rows.length) {
      setError("No records to export");
      return;
    }
    if ((page.totalColumns ?? page.columns.length) !== page.columns.length) {
      setError("Page export requires all record columns in one window");
      return;
    }
    if (
      page.rows.some((row) => row.some((v) => "truncated" in v && v.truncated))
    ) {
      setError(
        "Page contains shortened values. Export requires complete records.",
      );
      return;
    }
    setFormat(f);
    setSaving(true);
    setError("");
  };
  useKeyboard((k) => {
    if (k.name === "escape") {
      k.preventDefault();
      if (props.state.busy) void props.explorer.cancel();
      props.close();
      return;
    }
    if (props.state.busy) return;
    if (k.name === "f4" || k.name === "f5") {
      k.preventDefault();
      exportAs(k.name === "f4" ? "json" : "csv");
      return;
    }
    if (saving()) return;
    if (["up", "down", "tab", "f2", "f3", "f6", "f7", "f8"].includes(k.name)) {
      k.preventDefault();
      if (k.name === "up" || k.name === "down")
        cycleColumn(k.name === "up" ? -1 : 1);
      if (k.name === "f3") nextKey();
      if (k.name === "tab") cycleOp();
      if (k.name === "f2") cycleType();
      if (k.name === "f6" && filters().length)
        void change(filters().slice(0, -1));
      if (k.name === "f7") void change([]);
      if (k.name === "f8") {
        void props.explorer
          .copyRecord()
          .then(() => setError(props.explorer.state.status));
      }
    }
  });
  return (
    <box
      position="absolute"
      left={1}
      top={1}
      right={1}
      bottom={1}
      border
      borderColor={theme.accent}
      backgroundColor={theme.panel}
      paddingX={1}
      flexDirection="column"
    >
      <box
        height={1}
        flexShrink={0}
        flexDirection="row"
        justifyContent="space-between"
      >
        <text fg={theme.accent}>
          {saving() ? "EXPORT LOADED PAGE" : "FIELD FILTERS"} ·{" "}
          {terminalText(props.state.context.table)}
        </text>
        <text onMouseDown={props.close}>[Esc Close]</text>
      </box>
      <Show
        when={!saving()}
        fallback={
          <>
            <text>
              Save {props.state.page?.rows.length ?? 0} complete rows as{" "}
              {format() === "csv" ? "spreadsheet CSV" : "JSON (interchange)"} · 1 MiB max
            </text>
            <text fg={theme.reference}>Loaded page only. Refresh first for external changes.</text>
            <Show when={format() === "csv"}>
              <text>Risky text is labeled. Use JSON for unchanged text.</text>
            </Show>
            <input
              flexShrink={0}
              focused
              placeholder="New file path - Enter saves"
              value={file()}
              onInput={setFile}
              onSubmit={() => void submit()}
            />
          </>
        }
      >
        <box height={1} flexShrink={0} flexDirection="row" gap={1}>
          <text onMouseDown={() => cycleColumn(-1)}>[↑]</text>
          <text onMouseDown={() => cycleColumn(1)}>[↓ Field]</text>
          <text onMouseDown={nextKey}>[F3 PK]</text>
          <text fg={theme.identity}>
            {terminalText(current()?.name ?? "")} ·{" "}
            {terminalText(current()?.type || "no declared type")}
            {current()?.pk ? " · PK " + current()?.pk : ""}
          </text>
        </box>
        <box height={1} flexShrink={0} flexDirection="row" gap={2}>
          <text onMouseDown={cycleOp}>[Tab Compare] {operators[op()]}</text>
          <text onMouseDown={cycleType}>
            [F2 Bind] {operators[op()] === "contains" ? "text" : type()}
          </text>
        </box>
        <input
          flexShrink={0}
          id="operand"
          focused
          value={input()}
          onInput={setInput}
          placeholder="Value - Enter applies"
          onSubmit={() => void submit()}
        />
        <box height={1} flexShrink={0} flexDirection="row" gap={2}>
          <text fg={theme.reference} onMouseDown={() => void submit()}>
            [Apply]
          </text>
          <text onMouseDown={() => void change(filters().slice(0, -1))}>
            [F6 Undo filter]
          </text>
          <text onMouseDown={() => void change([])}>[F7 Clear fields]</text>
        </box>
        <Show when={filters().length} fallback={<box flexGrow={1} />}>
          <scrollbox flexGrow={1} minHeight={1} scrollbarOptions={scrollbar}>
            <For each={filters()}>
              {(f, i) => (
                <text
                  onMouseDown={() =>
                    void change(filters().filter((_, j) => j !== i()))
                  }
                >
                  [×] {terminalText(describeFilter(f))}
                </text>
              )}
            </For>
          </scrollbox>
        </Show>
        <text fg={theme.muted}>
          Combine field filters with AND. Add two bounds for a range.
        </text>
        <box height={1} flexShrink={0} flexDirection="row" gap={2}>
          <text onMouseDown={() => exportAs("json")}>[F4 JSON]</text>
          <text onMouseDown={() => exportAs("csv")}>[F5 Spreadsheet CSV]</text>
          <text
            onMouseDown={() =>
              void props.explorer
                .copyRecord()
                .then(() => setError(props.explorer.state.status))
            }
          >
            [F8 Copy row]
          </text>
        </box>
      </Show>
      <Show when={error()}>
        <text fg={theme.accent}>{terminalText(error())}</text>
      </Show>
    </box>
  );
}
